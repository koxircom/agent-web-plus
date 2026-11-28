"""Read existing WSL histories without acquiring their execution ownership."""
import threading
import time
import uuid
from pathlib import Path

from bridge.clients.codex.native_metadata import PINNED_SECTION_ID
from bridge.clients.codex.title_naming import read_status, project_status
from bridge.features.sessions.model import normalize_state
from bridge.features.sessions.store import SessionStore, StoreUnavailable
from bridge.features.sessions.compressed_rollout import resolve_rollout_path
from bridge.features.sessions.timeline import Timeline
from bridge.features.workspace.project_scopes import resolve_managed_worktree


class WslHistory(SessionStore):
    def __init__(self, home, workspaces, managed_worktree_root=None, database_view=None):
        super().__init__(home, database_view=database_view)
        self.workspaces = [{**item, 'path': Path(item['path']).resolve(strict=True)}
                           for item in workspaces]
        self.managed_worktree_root = (Path(managed_worktree_root).resolve(strict=True)
                                      if managed_worktree_root else None)
        self.sessions = {}
        self.lock = threading.RLock()

    def user_message_count(self, identifier):
        path = self.rollout_path(self.get(identifier))
        if path is None:
            raise ValueError('会话记录不在 Codex 数据目录中')
        return self._count_user_messages(Path(path))

    def navigation_index(self, identifier):
        path = self.rollout_path(self.get(identifier))
        if path is None:
            raise ValueError('会话记录不在 Codex 数据目录中')
        snapshot = self._user_navigation(Path(path))
        return {'available': True, 'totalTurns': snapshot['count'],
                'turns': list(snapshot['previews'])}

    def workspace(self, cwd):
        try:
            path = Path(cwd).resolve()
        except (TypeError, ValueError, OSError, RuntimeError):
            return None
        matches = [item for item in self.workspaces if path.is_relative_to(item['path'])]
        if not matches:
            if self.managed_worktree_root and path.is_relative_to(self.managed_worktree_root):
                try:
                    return resolve_managed_worktree(str(path), str(self.managed_worktree_root), self.workspaces)['workspace']
                except (PermissionError, ValueError, OSError):
                    pass
            return None
        return max(matches, key=lambda item: len(item['path'].parts))

    def rollout_path(self, meta):
        """Return a rollout path only when it resolves inside this Codex home."""
        value = meta.get('rollout_path') if isinstance(meta, dict) else None
        if not isinstance(value, str) or not value:
            return None
        try:
            path = resolve_rollout_path(value).resolve(strict=True)
            if not path.is_file():
                return None
            for folder in ('sessions', 'archived_sessions'):
                try:
                    root = (self.home / folder).resolve(strict=True)
                except OSError:
                    continue
                if path.is_relative_to(root):
                    return str(path)
        except (OSError, RuntimeError, ValueError):
            pass
        return None

    def managed_identity(self, cwd):
        """Bind a managed session to the directory seen during authorization."""
        path = Path(cwd)
        if not self.managed_worktree_root or not path.is_relative_to(self.managed_worktree_root):
            return None
        before = path.stat()
        if path.resolve(strict=True) != path or not self.workspace(path):
            raise PermissionError('工作树目录已变化，请刷新会话')
        after = path.stat()
        if (before.st_dev, before.st_ino) != (after.st_dev, after.st_ino):
            raise PermissionError('工作树目录已变化，请刷新会话')
        return (after.st_dev, after.st_ino)

    def _rows(self, query='', limit=100, offset=0, archived=False, identifier=None, identifiers=None):
        scopes, params = [], []
        for item in self.workspaces:
            root, prefix = str(item['path']), str(item['path']) + '/'
            scopes.append('(t.cwd = ? OR substr(t.cwd, 1, ?) = ?)')
            params.extend([root, len(prefix), prefix])
        if self.managed_worktree_root:
            root = str(self.managed_worktree_root)
            prefix = root + '/'
            scopes.append('(t.cwd = ? OR substr(t.cwd, 1, ?) = ?)')
            params.extend([root, len(prefix), prefix])
        where = ['(' + ' OR '.join(scopes) + ')', 't.archived = ?',
                 "COALESCE(t.source, '') NOT LIKE '%\"subagent\"%'",
                 "COALESCE(t.thread_source, '') != 'subagent'"]
        params.append(int(archived))
        if identifier is not None:
            uuid.UUID(identifier)
            # A deep link may refer to either an active or archived thread.
            where[1] = '1 = 1'
            params.pop()
            where.append('t.id = ?')
            params.append(identifier)
        if identifiers is not None:
            if not identifiers or len(identifiers) > 500:
                return []
            for value in identifiers:
                uuid.UUID(value)
            where[1] = '1 = 1'
            params.pop()
            where.append('t.id IN (' + ','.join('?' for _ in identifiers) + ')')
            params.extend(identifiers)
        if query:
            where.append('(t.name LIKE ? OR t.title LIKE ? OR t.cwd LIKE ?)')
            params.extend(['%' + query + '%'] * 3)
        scopes_by_cwd = {}
        def scope_for(cwd):
            if cwd not in scopes_by_cwd:
                scopes_by_cwd[cwd] = self.workspace(cwd)
            return scopes_by_cwd[cwd]
        with self._connect() as conn:
            if self.managed_worktree_root:
                # Filter before LIMIT/OFFSET: rejected worktrees must not hide
                # authorized sessions later in the same page.
                conn.create_function('bridge_managed_scope', 1, lambda cwd: int(bool(scope_for(cwd))))
                where.append('bridge_managed_scope(t.cwd) = 1')
            has_receipts = bool(conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_read_receipts'"
            ).fetchone())
            select_sql = (
                'SELECT t.*, rr.first_unread_turn AS read_first_unread_turn, '
                'rr.revision AS read_revision, rr.last_published_turn AS read_last_published_turn '
                'FROM threads t LEFT JOIN thread_read_receipts rr ON rr.thread_id = t.id'
                if has_receipts else
                'SELECT t.*, NULL AS read_first_unread_turn, NULL AS read_revision, NULL AS read_last_published_turn '
                'FROM threads t'
            )
            rows = conn.execute(select_sql + ' WHERE ' + ' AND '.join(where) +
                ' ORDER BY COALESCE(t.recency_at_ms, t.recency_at * 1000, t.updated_at * 1000) DESC, t.id DESC LIMIT ? OFFSET ?',
                params + [limit, offset]).fetchall()
        # Resolve each distinct cwd once per snapshot, retaining symlink checks.
        result = []
        for row in rows:
            cwd = row['cwd']
            if scope_for(cwd):
                result.append(dict(row))
        return result

    def get_many(self, identifiers):
        return {row['id']: row for row in self._rows(identifiers=identifiers, limit=len(identifiers))}

    def get(self, identifier):
        rows = self._rows(identifier=identifier, limit=1)
        if not rows:
            raise KeyError('找不到指定 WSL 工作区内的会话')
        return rows[0]

    def read_receipts_many(self, identifiers):
        if not identifiers or len(identifiers) > 500:
            return {}
        for value in identifiers:
            uuid.UUID(value)
        with self._connect() as conn:
            has_receipts = bool(conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_read_receipts'"
            ).fetchone())
            if not has_receipts:
                return {}
            placeholders = ','.join('?' for _ in identifiers)
            rows = conn.execute(
                f'SELECT thread_id, first_unread_turn, revision, last_published_turn FROM thread_read_receipts WHERE thread_id IN ({placeholders})',
                list(identifiers),
            ).fetchall()
            return {row['thread_id']: dict(row) for row in rows}

    def list(self, query='', limit=100, offset=0, archived=False):
        result, projects = [], {}
        naming_status = read_status(self.home)
        for r in self._rows(query, limit, offset, archived):
            if r['cwd'] not in projects:
                projects[r['cwd']] = self.workspace(r['cwd'])
            project = projects[r['cwd']]
            path = self.rollout_path(r)
            has_section = 'thread_section_id' in r
            pinned = bool(has_section and r.get('thread_section_id') == PINNED_SECTION_ID)
            title = r.get('name') or r['title'] or '未命名聊天'
            unread = bool(r.get('read_first_unread_turn'))
            result.append({'id': r['id'], 'title': title, 'name': title,
                 'cwd': r['cwd'], 'host': 'local', 'hostLabel': 'WSL Codex',
                 'projectName': project['name'], 'projectKey': project['key'],
                 'recency': r.get('recency_at_ms') or (r.get('recency_at') or r['updated_at']) * 1000,
                 'updatedAt': r['updated_at'], 'path': path, 'archived': bool(r['archived']),
                 'pinned': pinned,
                 'unread': unread,
                 'readState': {
                     'unread': unread,
                     'firstUnreadTurn': r.get('read_first_unread_turn'),
                     'revision': r.get('read_revision'),
                 },
                 'nativeMetadata': {
                     'desktopShared': True,
                     'pinningSupported': bool(has_section),
                 },
                 'titleNaming': project_status(r, naming_status),
                 'connected': False, 'historyOnly': False, 'resumableHistory': True})
        return result

    def session(self, identifier, full=False, turn_limit=None):
        meta = self.get(identifier)
        with self.lock:
            session = self.sessions.get(identifier)
            if session is None:
                if len(self.sessions) >= 32:
                    old = next((key for key, value in self.sessions.items() if not value.viewers), None)
                    if old:
                        del self.sessions[old]
                session = self.sessions[identifier] = HistorySession(self, identifier)
        # HistorySession owns its refresh lock. Parsing one rollout must not
        # retain the registry lock needed to open every other conversation.
        session.refresh(meta, full, turn_limit)
        return session


class HistorySession:
    def __init__(self, store, identifier):
        self.store, self.id = store, identifier
        self.condition = threading.Condition(threading.RLock())
        self.timeline = Timeline()
        self.sequence, self.viewers = 0, 0
        self.touched = time.monotonic()
        self.submissions = {}
        self.limit, self.fingerprint = 1, None
        # This flag describes a healthy history transport, never an app owner.
        self.connected = True

    def refresh(self, meta, full=False, turn_limit=None):
        with self.condition:
            if full:
                self.limit = None
            elif turn_limit and self.limit is not None:
                self.limit = max(self.limit, turn_limit)
            path = resolve_rollout_path(meta['rollout_path'])
            try:
                stat = path.stat()
            except FileNotFoundError as exc:
                raise StoreUnavailable('找不到会话历史文件，请检查原始记录或备份') from exc
            fingerprint = (stat.st_ino, stat.st_size, stat.st_mtime_ns,
                           meta.get('name'), meta.get('title'), self.limit)
            if fingerprint != self.fingerprint:
                self.state = self.store._history(self.id, meta, self.limit)
                self.fingerprint = fingerprint
                self.sequence += 1
                self.condition.notify_all()

    def view(self, *, include_turns=True):
        result = normalize_state(self.state, True, include_turns=include_turns)
        return {**result, 'sequence': self.sequence, 'historyOnly': False, 'resumableHistory': True,
                'status': 'idle',
                'requests': [], 'submissions': [], 'connecting': False, 'activating': False,
                'connectionError': None, 'loadingHistory': False, 'savedHistoryMore': False,
                'host': 'local', 'hostLabel': 'WSL Codex', 'files': [], 'forkedFrom': None,
                'goalRuntimeAvailable': False, 'goalTransport': 'history', 'goalActivationIds': []}
