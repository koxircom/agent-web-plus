"""A server-owned Codex runtime. Browsers only observe durable web threads.

The optional history socket joins the configured WSL app-server only; no
Desktop IPC, host discovery, or SSH store is used.
The registry is the authority for which threads this entrypoint may operate.
"""
import copy
import hashlib
import errno
import json
import logging
import os
import re
import shutil
import stat
import subprocess
import sys
import threading
import time
import uuid
from weakref import WeakValueDictionary
from contextlib import contextmanager, nullcontext
from pathlib import Path
from bridge.features.sessions.model import async_requests, merge_turn_items, question_replies
from bridge.features.sessions.attachment_prompt import format_attachment_prompt
from bridge.features.workspace.project_scopes import (
    browse_scoped_directories,
    create_scoped_worktree,
    get_scoped_worktree_info,
    resolve_managed_worktree,
    remove_scoped_worktree,
    resolve_scoped_cwd,
)

from bridge.app.service import Bridge
from bridge.clients.codex.catalog import Catalog
from bridge.clients.codex.native_activity import snapshot_native_activity
from bridge.clients.codex.runtime_control_client import RuntimeControlClient
from bridge.clients.codex.native_metadata import (
    execute_archive_action,
    execute_pin_action,
    execute_read_state_action,
    execute_rename,
)
from bridge.clients.codex.native_queue import (NativeQueue, QueueChangedDuringRead, merge as merge_native_queue,
    native_submission_id as checked_native_submission_id)
from bridge.clients.codex.errors import ActiveWriterConflict, is_active_writer_error
from bridge.clients.codex.wsl_history import HistorySession, WslHistory
from bridge.clients.codex.ipc import IPCError
from bridge.clients.codex.shared_runtime import SharedRuntime
from bridge.clients.codex.title_naming import PLACEHOLDERS, set_initial_title
from bridge.clients.codex.runtime_update import RuntimeUpdate
from bridge.features.sessions.side_chat import SideChat, SideRuntime, SideChatError, SideChats
from bridge.features.sessions.store import SessionStore
from bridge.features.sessions.delete_scope import preflight_descendants
from bridge.features.sessions.timeline import Timeline
from bridge.features.sessions.goal import (goal_identity, goal_state_confirms_command,
    normalize_goal, plan_goal_command)
from bridge.clients.codex.standalone_composer import (
    composer_mode, composer_state, goal_rpc_unsupported, native_goal, submission_work_mode,
)
from bridge.features.workspace.uploads import Uploads
from bridge.features.workspace.workspace import operate as workspace_operation
from bridge.features.terminals.manager import TerminalManager

logger = logging.getLogger(__name__)


class StaleSharedChatError(PermissionError):
    """A shared Chat was replaced before its result could be published."""


class _SharedOwnerState:
    def __init__(self):
        self.gate = threading.RLock()
        self.session = threading.RLock()


def _open_pinned_dir(path):
    requested = Path(path)
    if not requested.is_absolute():
        raise PermissionError('工作区路径必须为绝对路径')
    if os.name != 'posix':
        try:
            resolved = requested.resolve(strict=True)
            info = os.stat(requested, follow_symlinks=False)
        except (OSError, RuntimeError, ValueError, TypeError) as error:
            raise PermissionError('工作区目录身份无法确认') from error
        if resolved != requested or not stat.S_ISDIR(info.st_mode):
            raise PermissionError('工作区目录身份已变化，请重新验证')
        return None, {'path': str(requested), 'device': int(info.st_dev), 'inode': int(info.st_ino)}
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        fd = os.open('/', flags)
    except OSError as error:
        raise PermissionError('工作区目录身份无法确认') from error
    try:
        for part in requested.parts[1:]:
            if part in ('', '.'):
                continue
            if part == '..':
                raise PermissionError('工作区路径包含非法父目录跳转')
            next_fd = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        info = os.fstat(fd)
        if not stat.S_ISDIR(info.st_mode) or requested.resolve(strict=True) != requested:
            raise PermissionError('工作区目录身份已变化，请重新验证')
        return fd, {'path': str(requested), 'device': int(info.st_dev), 'inode': int(info.st_ino)}
    except PermissionError:
        os.close(fd)
        raise
    except (OSError, RuntimeError, ValueError, TypeError) as error:
        os.close(fd)
        if getattr(error, 'errno', None) in (errno.ELOOP, errno.ENOTDIR, errno.ENOENT):
            raise PermissionError('工作区目录身份已变化，请重新验证') from error
        raise PermissionError('工作区目录身份无法确认') from error


def _directory_identity(path):
    fd, identity = _open_pinned_dir(path)
    if fd is not None:
        try:
            current = os.fstat(fd)
            if (int(current.st_dev), int(current.st_ino)) != (identity['device'], identity['inode']):
                raise PermissionError('工作区目录身份已变化，请重新验证')
        finally:
            os.close(fd)
    return identity


def _require_directory_identity(expected, pinned_fd=None):
    if pinned_fd is not None:
        try:
            pinned = os.fstat(pinned_fd)
        except OSError as error:
            raise PermissionError('工作区目录身份已变化，请重新验证') from error
        if ((int(pinned.st_dev), int(pinned.st_ino)) != (expected['device'], expected['inode'])
                or not stat.S_ISDIR(pinned.st_mode)):
            raise PermissionError('工作区目录身份已变化，请重新验证')
    current = _directory_identity(expected['path'])
    if current != expected:
        raise PermissionError('工作区目录身份已变化，请重新验证')



def private_json(path, value):
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as stream:
            json.dump(value, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def pending_submissions(submissions):
    """The main composer expects pending rows only, with attachment names."""
    result = []
    for key, row in submissions.items():
        if row['status'] not in ('unknown', 'queued', 'failed') or (row.get('queueOwner') == 'native'
                and row.get('nativePromotion', {}).get('stage') in (None, 'done')):
            continue
        projected = {'id': row.get('nativeQueueId', key) if row.get('nativePromotion') else key,
                     'text': row['text'], 'status': row['status'], 'mode': row.get('mode', 'send'),
                     'workMode': row.get('workMode', 'default'),
                     'attachments': [a['name'] for a in row.get('attachments', [])]}
        native_id = checked_native_submission_id(key)
        if native_id:
            projected['nativeSubmissionId'] = native_id
        if row.get('clientRequestId'):
            projected['clientRequestId'] = row['clientRequestId']
        if row.get('error'):
            projected['error'] = row['error']
        result.append(projected)
    return result


def async_submission_id(thread_id, request_id):
    """Keep one durable user-message identity for each native question request."""
    return str(uuid.uuid5(uuid.UUID(str(thread_id)), 'async-question:' + str(request_id)))


def terminal_turn_result(turn, items, authoritative=False):
    """Return whether a completed snapshot contains its visible terminal result."""
    if turn.get('error') or turn.get('status') in ('failed', 'interrupted', 'cancelled'):
        return True
    if authoritative:
        return any(item.get('type') in ('error', 'planImplementation') or
                   (item.get('type') in ('agentMessage', 'assistantMessage') and
                    item.get('phase') != 'commentary') for item in items)
    return any((item.get('type') in ('error', 'planImplementation') and item.get('_completed')) or
               (item.get('type') in ('agentMessage', 'assistantMessage') and
                item.get('phase') != 'commentary' and item.get('_completed')) for item in items)


def async_reply_text(questions, response):
    if not isinstance(response, dict) or set(response) != {'answers'}:
        raise ValueError('请回答所有问题')
    answers = response['answers']
    if not isinstance(answers, dict):
        raise ValueError('请回答所有问题')
    identifiers = [question.get('id') for question in questions]
    if (not identifiers or any(not isinstance(identifier, str) or not identifier for identifier in identifiers)
            or len(set(identifiers)) != len(identifiers) or set(answers) != set(identifiers)
            or any(not isinstance(value, list) or len(value) != 1 or not isinstance(value[0], str)
                   or not value[0].strip() or len(value[0]) > 20000 for value in answers.values())):
        raise ValueError('请回答所有问题')
    replies = [{'questionItemId': question['id'], 'question': question['question'],
                'answer': answers[question['id']][0]} for question in questions]
    return ('<send_user_message_question_reply>\n'
            + json.dumps(replies, ensure_ascii=False, separators=(',', ':'))
            + '\n</send_user_message_question_reply>')


def prior_async_questions(row):
    replies = question_replies(row.get('text', '')) if isinstance(row, dict) else []
    if not replies or any(not isinstance(reply.get('questionItemId'), str)
                          or not isinstance(reply.get('question'), str)
                          for reply in replies):
        return []
    return [{'id': reply['questionItemId'], 'question': reply['question']} for reply in replies]


def visible_async_requests(state, dismissed):
    requests = async_requests(state)
    for request in requests:
        hidden = set(dismissed.get(request['id'], []))
        request['params']['questions'] = [q for q in request['params']['questions'] if q['id'] not in hidden]
    return [request for request in requests if request['params']['questions']]


class Runtime(SideRuntime):
    def __init__(self, executable, home, cwd, event):
        # Keep project browsing and catalog reads from acquiring the Codex
        # runtime. Session operations explicitly start this server-owned owner.
        self.executable, self.home, self.cwd, self.event = executable, home, cwd, event
        self._runtime = None
        self._start_lock = threading.RLock()

    @property
    def process(self):
        return self._runtime.process if self._runtime is not None else None

    @property
    def running(self):
        return self.process is not None and self.process.poll() is None

    @property
    def connection_generation(self):
        runtime = self._runtime
        return runtime.connection_generation if runtime is not None else None

    def start(self):
        with self._start_lock:
            if self._runtime is not None:
                return
            runtime = SideRuntime(self.executable, self.home, self.cwd, self.event)
            self._runtime = runtime
            try:
                runtime.start()
            except Exception:
                self._runtime = None
                raise

    def request(self, method, params, timeout=30):
        self.start()
        try:
            return self._runtime.request(method, params, timeout)
        except SideChatError as original:
            if is_active_writer_error(original):
                raise ActiveWriterConflict() from original
            error = SideChatError('运行时操作结果未确认，请刷新状态；不要重复发送。')
            if hasattr(original, 'rpc_error'):
                error.rpc_error = original.rpc_error
                error.args = ('Codex 未完成操作：' + str(original.rpc_error.get('message', '运行时拒绝请求'))[:500],)
            raise error from original

    def write(self, value):
        if self._runtime is None:
            raise SideChatError('Codex 运行时尚未启动')
        return self._runtime.write(value)

    def close(self):
        with self._start_lock:
            runtime, self._runtime = self._runtime, None
        if runtime is not None:
            runtime.close()


class Clients:
    """The entrypoint offers exactly one enabled runtime; no process scanning."""
    def __init__(self, bridge):
        self.bridge = bridge

    def clients(self):
        running = self.bridge.runtime.running
        return {'gatewayRunning': True, 'computer': 'WSL Codex', 'clients': [
            {'id': 'codex', 'name': 'Codex', 'enabled': True, 'installed': True, 'configured': True,
             'selectable': False, 'setupStatus': 'ready', 'reason': 'WSL 独立后台服务',
             'running': running, 'connected': running, 'state': 'connected' if running else 'unavailable'}]}

    def require_enabled(self, provider):
        if provider != 'codex':
            raise ValueError('此入口仅管理 WSL Codex')

    def toggle_client(self, value):
        raise ValueError('此入口由后台服务管理，无需开关桌面应用')


class Projects:
    def __init__(self, workspaces):
        self.workspaces = workspaces

    def projects(self):
        return [{'key': item['key'], 'host': 'local', 'hostLabel': 'WSL Codex',
                 'name': item['name'], 'label': item['name'], 'cwd': str(item['path'])}
                for item in self.workspaces]

    def hosts(self):
        return {}


def discard_unconfirmed_turn_bindings(threads):
    """Remove speculative turn identities from uncertain durable rows."""
    for entry in threads.values():
        for row in (entry.get('submissions') or {}).values():
            if row.get('mode') != 'steer' and row.get('status') in ('unknown', 'failed'):
                row.pop('turnId', None)
                row.pop('handoffTurn', None)
                row.pop('ackConnectionGeneration', None)


class SharedReceiptRuntime(SharedRuntime):
    """Expose a non-reusable identity for each shared runtime instance."""

    def __init__(self, socket_path, event, home=None):
        super().__init__(socket_path, event, home=home)
        self._receipt_namespace = uuid.uuid4().hex

    @property
    def connection_generation(self):
        with self._lock:
            connection = self._active
            if connection is not None and connection.alive:
                return f'{self._receipt_namespace}:{connection.generation}'
            return None


class Chat(SideChat):
    """Reuse native event parsing/send/approvals, with a persistent main thread."""
    supports_goal_mode = True

    def __init__(self, bridge, identifier, result, backend, entry=None):
        self.bridge, self.backend = bridge, backend
        self.id, self.parent = identifier, None
        owner_state = getattr(bridge, '_shared_owner_state', None)
        self.owner_state = owner_state(identifier) if callable(owner_state) else _SharedOwnerState()
        self.refresh_lock = threading.Lock()
        self.lock = threading.RLock()
        self.condition = threading.Condition(self.lock)
        self.actions = threading.RLock()
        self.closed, self.ready, self.error = False, True, None
        self.viewers, self.sequence, self.touched = 0, 0, time.monotonic()
        self.timeline = Timeline()
        self.file_directory = None
        self.uploads = bridge.uploads
        self.queue_event = threading.Event()
        self.queue_worker = None
        self.completed_reads = set()
        self.pending_completions = {}
        entry = entry if entry is not None else bridge.records['threads'][identifier]
        self.cwd_identity = copy.deepcopy(entry.get('cwdIdentity'))
        self.submissions = copy.deepcopy(entry.get('submissions', {}))
        self.dismissed_async_questions = copy.deepcopy(entry.get('dismissedAsyncQuestions', {}))
        self.goal_known = bool(entry.get('goalKnown', False))
        self.goal_supported = entry.get('goalSupported') is not False
        self.goal_support_checked = bool(entry.get('goalSupportChecked', entry.get('goalSupported') is not None))
        for row in self.submissions.values():
            row['catalog'] = bridge.catalog_reader
        thread = result['thread']
        turns = copy.deepcopy(thread.get('turns', []))
        for turn in turns:
            turn['turnId'] = turn.get('turnId') or turn['id']
        sandbox = result.get('sandbox') or {'type': entry.get('sandboxType', 'workspaceWrite'), 'writableRoots': [entry['cwd']]}
        if isinstance(sandbox, str):
            sandbox = {'type': bridge._sandbox_type(sandbox)}
        self.turn_permissions = {'approvalPolicy': result.get('approvalPolicy') or entry.get('approvalPolicy', 'on-request'),
                                 'sandboxPolicy': copy.deepcopy(sandbox)}
        for key in ('approvalsReviewer', 'runtimeWorkspaceRoots'):
            if key in result:
                self.turn_permissions[key] = copy.deepcopy(result[key])
        self.shared = bool(getattr(backend, 'shared', False))
        self.shared_requests = {}
        collab = result.get('collaborationMode')
        collab_settings = (collab.get('settings') or {}) if isinstance(collab, dict) else {}
        if self.shared:
            model = collab_settings.get('model') or result.get('model') or entry.get('model')
            effort = collab_settings.get('reasoning_effort') or result.get('reasoningEffort') or entry.get('effort')
        else:
            model = collab_settings.get('model') or entry.get('model') or result.get('model')
            effort = collab_settings.get('reasoning_effort') or entry.get('effort') or result.get('reasoningEffort')
        self.state = {'id': identifier, 'title': entry['title'], 'cwd': entry['cwd'],
                      'latestModel': model,
                      'modelProvider': result.get('modelProvider', 'openai'),
                      'latestReasoningEffort': effort,
                      'latestCollaborationMode': copy.deepcopy(collab),
                      'latestThreadSettings': copy.deepcopy(self.turn_permissions),
                      'currentPermissions': copy.deepcopy(self.turn_permissions),
                      'threadGoal': copy.deepcopy(entry.get('threadGoal')) if self.goal_known else None,
                      'turns': turns, 'turnsPagination': copy.deepcopy(thread.get('turnsPagination') or {'hasLoadedOldest': True}),
                      'requests': [], 'threadRuntimeStatus': copy.deepcopy(thread.get('status') or {'type': 'idle'})}
        self.history_limit = 1
        class Journal:
            @property
            def process(inner):
                return backend.process

            @property
            def connection_generation(inner):
                missing = object()
                generation = getattr(backend, 'connection_generation', missing)
                if generation is not missing:
                    return generation
                process = getattr(backend, 'process', None)
                if process is not None and process.poll() is not None:
                    return None
                if not hasattr(inner, '_fallback_connection_generation'):
                    inner._fallback_connection_generation = uuid.uuid4().hex
                return inner._fallback_connection_generation

            def request(inner, method, params, timeout=30):
                if method in ('turn/start', 'turn/steer'):
                    self.require_current_shared_owner()
                    self.persist()
                if self.shared and method == 'turn/start':
                    # A shared thread keeps the original owner's current policy.
                    params = {k: v for k, v in params.items() if k not in (
                        'approvalPolicy', 'sandboxPolicy', 'approvalsReviewer', 'runtimeWorkspaceRoots', 'permissions')}
                if method in ('turn/start', 'turn/steer'):
                    self._require_cwd_identity()
                return backend.request(method, params, timeout)

            def write(inner, value):
                return backend.write(value)
        self.runtime = Journal()
        self._publish_activity()

    @property
    def connected(self):
        process = getattr(self.backend, 'process', None)
        return bool(self.ready and not self.closed and process is not None and process.poll() is None)

    def changed(self):
        self._publish_activity()
        self.sequence += 1
        self.touched = time.monotonic()
        self.condition.notify_all()

    def _pending_async_requests(self):
        pending = []
        for request in visible_async_requests(self.state, self.dismissed_async_questions):
            submission = self.submissions.get(async_submission_id(self.id, request['id']))
            if not submission or submission.get('status') not in ('queued', 'unknown', 'accepted'):
                pending.append(request)
        return pending

    def _publish_activity(self):
        # Called by the native state owner, before publishing its change. Keep
        # status reads independent of locks used to project large transcripts.
        # Replace the whole immutable-by-convention value, never update it in place.
        self._activity_snapshot = {
            'status': self.state.get('threadRuntimeStatus', {}).get('type', 'idle'),
            'hasPendingRequests': any(request.get('method') != 'bridge/requestUserInputAsync'
                                      for request in self.state.get('requests', []))
                                  or bool(self._pending_async_requests()),
        }

    def activity_view(self):
        return {**self._activity_snapshot, 'connected': self.connected}

    def _owner_state(self):
        state = getattr(self, 'owner_state', None)
        if state is None:
            bridge = getattr(self, 'bridge', None)
            owner_state = getattr(bridge, '_shared_owner_state', None)
            state = owner_state(self.id) if callable(owner_state) else _SharedOwnerState()
            self.owner_state = state
        return state

    def is_current_shared_owner(self):
        if not getattr(self, 'shared', False):
            return True
        bridge = getattr(self, 'bridge', None)
        live = getattr(bridge, 'live', None)
        if not isinstance(live, dict):
            return True  # Partial Chat fixtures created with __new__ have no owner registry.
        state = self._owner_state()
        with state.gate:
            with getattr(bridge, 'lock', nullcontext()):
                return live.get(self.id) is self and not self.closed

    def require_current_shared_owner(self):
        if getattr(self, 'shared', False) and not self.is_current_shared_owner():
            raise StaleSharedChatError('共享 Chat 所有者已更换，请刷新会话状态')
        self._require_cwd_identity()

    def _require_cwd_identity(self):
        identity = getattr(self, 'cwd_identity', None)
        if isinstance(identity, dict):
            for key in ('cwd', 'workspace', 'managedRoot'):
                expected = identity.get(key)
                if expected is not None:
                    _require_directory_identity(expected)
            if identity.get('kind') == 'managed' and identity.get('cwd') and identity.get('managedRoot'):
                if not Path(identity['cwd']['path']).is_relative_to(Path(identity['managedRoot']['path'])):
                    raise PermissionError('托管工作树目录超出授权范围')
            return
        bridge = getattr(self, 'bridge', None)
        workspaces = getattr(bridge, 'workspaces', None)
        if not isinstance(workspaces, list) or not workspaces:
            return
        state = getattr(self, 'state', None)
        cwd = state.get('cwd') if isinstance(state, dict) else None
        if not cwd:
            records = getattr(bridge, 'records', None)
            if isinstance(records, dict):
                entry = (records.get('threads') or {}).get(getattr(self, 'id', None))
                if isinstance(entry, dict):
                    cwd = entry.get('cwd')
        if not isinstance(cwd, str) or not cwd.strip():
            return
        try:
            _, resolved = resolve_scoped_cwd(cwd, workspaces, must_exist=True)
        except PermissionError:
            managed_root = getattr(getattr(bridge, 'history', None), 'managed_worktree_root', None)
            if not managed_root:
                raise
            managed = resolve_managed_worktree(cwd, str(managed_root), workspaces)
            resolved = managed['cwd']
        _directory_identity(resolved)

    def refresh_shared_state(self):
        if not self.shared:
            return
        refresh_lock = getattr(self, 'refresh_lock', None)
        if refresh_lock is None:
            refresh_lock = threading.Lock()
            self.refresh_lock = refresh_lock
        with refresh_lock:
            self.require_current_shared_owner()
            if self.id in self.bridge.__dict__.get('shared_worktree_uncertain', {}):
                raise PermissionError('共享会话工作区登记结果未确认，请重载后重新验证')
            # The native read is deliberately outside the owner gate. A newer
            # Chat may replace this observer while resume is in flight.
            result = self.backend.request('thread/resume', {'threadId': self.id, 'excludeTurns': True})
            validator = getattr(self.bridge, '_validate_resumed_identity', None)
            if callable(validator):
                validator(result, self.id)
            elif not isinstance(result.get('thread'), dict) or result['thread'].get('id') != self.id:
                raise PermissionError('运行时返回的会话标识与请求不一致')
            with self._owner_state().gate:
                self.require_current_shared_owner()
                if self.id in self.bridge.__dict__.get('shared_worktree_uncertain', {}):
                    raise PermissionError('共享会话工作区登记结果未确认，请重载后重新验证')
                if Path(result['thread']['cwd']).resolve() != Path(self.state['cwd']).resolve():
                    self.bridge._reconcile_shared_worktree(
                        self.id, result, self.state['cwd'], chat=self)
                with self.condition:
                    native_status = copy.deepcopy(result['thread'].get('status') or {'type': 'notLoaded'})
                    has_pending = bool(self.pending_completions)
                    if has_pending and native_status.get('type') == 'idle':
                        current_type = self.state.get('threadRuntimeStatus', {}).get('type')
                        native_status = copy.deepcopy(self.state['threadRuntimeStatus']) if current_type != 'idle' else {'type': 'active'}
                    self.state['threadRuntimeStatus'] = native_status
                    collab = result.get('collaborationMode')
                    if collab and isinstance(collab, dict):
                        self.state['latestCollaborationMode'] = copy.deepcopy(collab)
                        collab_settings = collab.get('settings') or {}
                        if collab_settings.get('model'):
                            self.state['latestModel'] = collab_settings['model']
                        elif result.get('model'):
                            self.state['latestModel'] = result['model']
                        if 'reasoning_effort' in collab_settings and collab_settings['reasoning_effort'] is not None:
                            self.state['latestReasoningEffort'] = collab_settings['reasoning_effort']
                        elif 'reasoningEffort' in result:
                            self.state['latestReasoningEffort'] = result['reasoningEffort']
                    else:
                        if result.get('model'):
                            self.state['latestModel'] = result['model']
                        if 'reasoningEffort' in result:
                            self.state['latestReasoningEffort'] = result['reasoningEffort']
                    self.changed()

    def _sync_shared_requests(self):
        owned = {r.get('turnId') for r in self.submissions.values()
                 if r.get('status') in ('accepted', 'unknown') and r.get('turnId') and r.get('mode') != 'steer'}
        self.state['requests'] = [copy.deepcopy(r) for r in self.shared_requests.values()
                                  if r.get('params', {}).get('turnId') in owned]

    def _commit_completion(self, turn_id, source):
        super()._event({'method': 'turn/completed', 'params': {'threadId': self.id, 'turn': source}})
        self.pending_completions.pop(turn_id, None)
        self.completed_reads.discard(turn_id)
        if self.shared:
            self.shared_requests = {k: r for k, r in self.shared_requests.items()
                                    if r.get('params', {}).get('turnId') != turn_id}
        if self.pending_completions or any(t.get('status') == 'inProgress' for t in self.state.get('turns', [])):
            self.state['threadRuntimeStatus']['type'] = 'active'
        else:
            self.state['threadRuntimeStatus']['type'] = 'idle'
        self.persist()

    def settings(self, model, effort, catalog, timeout=10.0):
        if not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,199}", model):
            raise ValueError("模型 ID 格式不正确")
        if effort not in ("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"):
            raise ValueError("请选择有效的推理强度")
        known = next((m for m in catalog.get('models', []) if m['id'] == model), None)
        if known and known.get('efforts') and effort not in known['efforts']:
            raise ValueError("这个模型不支持所选推理强度")
        with self.actions:
            self.require_current_shared_owner()
            if not self.connected:
                raise SideChatError('侧边聊天已失效，请关闭后新建')
            params = {
                'threadId': self.id,
                'model': model,
                'effort': effort,
            }
            collab = copy.deepcopy(self.state.get('latestCollaborationMode'))
            if collab and isinstance(collab, dict) and 'mode' in collab:
                old_settings = copy.deepcopy(collab.get('settings') or {})
                collab_mode = collab.get('mode') or 'default'
                dev_instructions = old_settings.get('developer_instructions')
            else:
                collab_mode = 'default'
                dev_instructions = None
            params['collaborationMode'] = {
                'mode': collab_mode,
                'settings': {
                    'model': model,
                    'reasoning_effort': effort,
                    'developer_instructions': dev_instructions,
                }
            }
            deadline = time.monotonic() + min(timeout, 10.0)
            self.backend.request('thread/settings/update', params, timeout=min(5.0, timeout))
            confirmed = False
            last_observed_model = None

            while time.monotonic() < deadline:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                read_timeout = min(5.0, remaining)
                try:
                    read_result = self.backend.request('thread/resume', {'threadId': self.id, 'excludeTurns': True}, timeout=read_timeout)
                except Exception:
                    with self.condition:
                        self.condition.wait(min(0.25, max(0.01, deadline - time.monotonic())))
                    continue

                c_mode = read_result.get('collaborationMode')
                c_settings = (c_mode.get('settings') or {}) if isinstance(c_mode, dict) else {}
                r_model = c_settings.get('model') or read_result.get('model') or (read_result.get('thread') or {}).get('model')
                r_effort = c_settings.get('reasoning_effort') or read_result.get('reasoningEffort') or (read_result.get('thread') or {}).get('reasoningEffort')
                last_observed_model = r_model

                model_match = (r_model == model)
                effort_match = (r_effort == effort)
                collab_match = True
                expected_cm = params['collaborationMode']
                if c_mode and isinstance(c_mode, dict):
                    if c_mode.get('mode') != expected_cm.get('mode'):
                        collab_match = False
                    if c_settings.get('model') and c_settings.get('model') != model:
                        collab_match = False
                    if c_settings.get('reasoning_effort') and c_settings.get('reasoning_effort') != effort:
                        collab_match = False

                if model_match and effort_match and collab_match:
                    confirmed = True
                    break

                with self.condition:
                    rem_wait = min(0.25, max(0.01, deadline - time.monotonic()))
                    self.condition.wait(rem_wait)

            if not confirmed:
                raise SideChatError(f'模型设置未能在时限内确认生效（当前模型仍为 {last_observed_model or "未知"}），已取消确认')

            with self.lock:
                self.state['latestModel'] = model
                self.state['latestReasoningEffort'] = effort
                self.state['latestCollaborationMode'] = copy.deepcopy(params['collaborationMode'])
                self.persist()
            with self.condition:
                self.changed()
            return self.view()

    def _event(self, message):
        with self.condition:
            method, params = message.get('method'), message.get('params') or {}
            if params.get('threadId') and params.get('threadId') != self.id:
                return
            if method == 'thread/queue/changed':
                if not self.closed:
                    self.changed()
                return
            if self.closed or not self.ready:
                if method != 'bridge/disconnected':
                    return
            if self.shared and message.get('method') == 'bridge/disconnected':
                self.shared_requests.clear()
                self.state['requests'] = []
                self.changed()
                self.persist()
                return
            if self.shared and 'id' in message:
                turn_id = params.get('turnId')
                # Supplementing another client's turn does not transfer its
                # tool/approval request ownership to the web connector.
                owned = any(r.get('turnId') == turn_id and turn_id and r.get('mode') != 'steer' for r in self.submissions.values())
                in_flight = any(r.get('status') == 'unknown' and r.get('mode') != 'steer' for r in self.submissions.values())
                if turn_id and (owned or in_flight):
                    self.shared_requests[str(message['id'])] = copy.deepcopy(message)
                    self._sync_shared_requests()
                    self.changed()
                # Other clients' requests are neither answered nor exposed.
                return
            if self.shared and message.get('method') == 'serverRequest/resolved':
                self.shared_requests.pop(str((message.get('params') or {}).get('requestId')), None)
            if params.get('threadId') == self.id and method in ('item/started', 'item/completed'):
                item = copy.deepcopy(params.get('item') or {})
                message = {**message, 'params': {**params, 'item': item}}
                if method == 'item/completed':
                    item['_completed'] = True
                else:
                    item.pop('_completed', None)
                client_id = item.get('clientId') or item.get('clientUserMessageId') or item.get('client_id')
                row = self.submissions.get(client_id)
                if item.get('type') == 'userMessage' and row and row.get('queueOwner') == 'native':
                    row.update(status='accepted', turnId=params['turnId'], nativeQueueStage='delivered', nativeQueueConfirmed=True)
                    self._sync_shared_requests()
                    self.persist()
            if params.get('threadId') == self.id and method == 'thread/goal/updated':
                self.state['threadGoal'] = normalize_goal(params.get('goal'))
                self.goal_known = self.state['threadGoal'] is not None
                self.goal_supported = self.goal_support_checked = True
                self.persist()
            elif params.get('threadId') == self.id and method == 'thread/goal/cleared':
                self.state['threadGoal'] = None
                self.goal_known = True
                self.goal_supported = self.goal_support_checked = True
                self.persist()
            if params.get('threadId') == self.id and method == 'thread/settings/updated':
                # The shared owner broadcasts the effective settings to every
                # subscribed client, including changes made outside this bridge.
                settings = params.get('threadSettings')
                if self.shared and isinstance(settings, dict):
                    collab = settings.get('collaborationMode')
                    if isinstance(collab, dict):
                        self.state['latestCollaborationMode'] = copy.deepcopy(collab)
                    collab_settings = (collab.get('settings') or {}) if isinstance(collab, dict) else {}
                    if not isinstance(collab_settings, dict):
                        collab_settings = {}
                    model = collab_settings.get('model') or settings.get('model')
                    if isinstance(model, str) and model:
                        self.state['latestModel'] = model
                    provider = settings.get('modelProvider')
                    if isinstance(provider, str) and provider:
                        self.state['modelProvider'] = provider
                    collab_effort = collab_settings.get('reasoning_effort')
                    if isinstance(collab_effort, str) and collab_effort:
                        self.state['latestReasoningEffort'] = collab_effort
                    elif 'effort' in settings and (settings['effort'] is None or isinstance(settings['effort'], str)):
                        self.state['latestReasoningEffort'] = settings['effort']
                self.condition.notify_all()
            if method == 'error':
                if params.get('threadId') and params.get('threadId') != self.id:
                    return
                # A failed model turn does not mean the backend connection died.
                if not params.get('willRetry'):
                    self.state['threadRuntimeStatus']['type'] = 'idle'
                    turn = next((t for t in reversed(self.state['turns']) if t.get('status') == 'inProgress'), None)
                    if turn:
                        turn['status'] = 'failed'
                        turn['error'] = (params.get('error') or {}).get('message', 'Codex 执行失败')
                        turn_id = turn.get('turnId') or turn.get('id')
                        self.pending_completions.pop(turn_id, None)
                        self.completed_reads.discard(turn_id)
                self.changed()
                return

            if method == 'turn/completed':
                if params.get('threadId') != self.id or not self.ready or self.closed:
                    return
                turn_source = params.get('turn') or {}
                turn_id = turn_source.get('id')
                if not turn_id:
                    return
                if self.shared and self.shared_requests:
                    self.shared_requests = {k: r for k, r in self.shared_requests.items()
                                            if r.get('params', {}).get('turnId') != turn_id}
                turn = self._turn(turn_id)
                items = turn.get('items', [])
                if turn_source.get('items'):
                    items = merge_turn_items(turn_source['items'], items)
                    turn['items'] = items
                if not self.shared:
                    self._commit_completion(turn_id, turn_source)
                    self.completed_reads.add(turn_id)
                    self.queue_event.set()
                elif (terminal_turn_result(turn_source, turn_source.get('items', []), authoritative=True)
                      or terminal_turn_result(turn_source, items, authoritative=False)):
                    self._commit_completion(turn_id, turn_source)
                    self.queue_event.set()
                else:
                    self.pending_completions[turn_id] = copy.deepcopy(turn_source)
                    self.state['threadRuntimeStatus']['type'] = 'active'
                    self.completed_reads.add(turn_id)
                    self.queue_event.set()
                self._release_handoff_turns()
                self.changed()
                return

            super()._event(message)
            self._release_handoff_turns()

            if self.pending_completions:
                turn_id = params.get('turnId')
                if turn_id and turn_id in self.pending_completions:
                    turn = self._turn(turn_id)
                    if terminal_turn_result(self.pending_completions[turn_id], turn.get('items', []), authoritative=False):
                        self._commit_completion(turn_id, self.pending_completions[turn_id])

            if message.get('method') == 'thread/status/changed':
                params = message.get('params') or {}
                if params.get('threadId') == self.id:
                    status = params.get('status') or {}
                    if status.get('type') == 'active':
                        self.state['threadRuntimeStatus']['type'] = 'active'
                    else:
                        if not self.pending_completions and not any(
                                turn.get('status') == 'inProgress' for turn in self.state['turns']):
                            self.state['threadRuntimeStatus']['type'] = 'idle'
                        self.queue_event.set()
            self.changed()
            if message.get('method') == 'bridge/disconnected':
                self.persist()

    def _refresh_completed(self):
        # Completion notifications can omit tools or the final message. The
        # runtime owns completed turns; the rollout file can still lag here.
        # Do not consume pending reads until a terminal native snapshot arrives.
        with self.lock:
            identifiers = set(self.completed_reads)
        if not identifiers:
            return
        if self.shared:
            authoritative, cursor = {}, None
            while True:
                page = self.backend.request('thread/turns/list', {
                    'threadId': self.id, 'limit': min(100, len(identifiers) + 1),
                    'sortDirection': 'desc', **({'cursor': cursor} if cursor else {})})
                authoritative.update((turn['id'], turn) for turn in page['data']
                                     if turn['id'] in identifiers)
                next_cursor = page.get('nextCursor')
                if identifiers <= authoritative.keys() or not next_cursor or next_cursor == cursor:
                    break
                cursor = next_cursor
        else:
            completed = self.backend.request('thread/read', {'threadId': self.id, 'includeTurns': True})['thread']['turns']
            authoritative = {turn['id']: turn for turn in completed if turn['id'] in identifiers}
        with self.condition:
            resolved, changed = set(), False
            for turn in self.state['turns']:
                turn_id = turn.get('turnId') or turn.get('id')
                source = authoritative.get(turn_id)
                if not source:
                    continue
                pending_meta = self.pending_completions.get(turn_id)
                if source.get('status') == 'inProgress':
                    continue
                if turn.get('status') == 'inProgress' and not pending_meta and source.get('status') not in ('completed', 'failed', 'interrupted', 'cancelled'):
                    continue
                # A sparse backfill must never delete items already observed
                # through the native event stream. Native IDs define identity.
                items = merge_turn_items(source.get('items', []), turn['items'])
                if items != turn['items']:
                    turn['items'] = items
                    changed = True
                # thread/turns/list can expose status=completed before its
                # final assistant item becomes readable. Keep this turn in the
                # existing bounded completion queue until the visible result
                # (or a terminal error) arrives; otherwise the browser settles
                # and closes SSE with only the last tool card on screen.
                if not self.shared or terminal_turn_result(source, items, authoritative=True):
                    resolved.add(turn_id)
                    terminal_source = source if source.get('status') in ('completed', 'failed', 'interrupted', 'cancelled') else (pending_meta or source)
                    self._commit_completion(turn_id, terminal_source)
                    changed = True
            self.completed_reads.difference_update(resolved)
            if changed:
                self.changed()

    def _queue_loop(self):
        while True:
            with self.lock:
                native_pending = any(row.get('queueOwner') == 'native' and (not row.get('nativeQueueConfirmed') or row.get('nativePromotion', {}).get('stage') not in (None, 'done'))
                                     and row['status'] in ('queued', 'unknown') for row in self.submissions.values())
                completion_pending = bool(self.completed_reads)
            self.queue_event.wait(timeout=5 if native_pending or completion_pending else None)
            self.queue_event.clear()
            with self.actions:
                with self.lock:
                    if self.closed:
                        return
                try:
                    self.require_current_shared_owner()
                except StaleSharedChatError:
                    return
                for row in self.submissions.values():
                    if row['status'] == 'queued' and row.get('mode') == 'queue' and row.get('workMode', 'default') == 'default' and not row.get('queueOwner'):
                        row.update(queueOwner='native', nativeQueueStage='prepared')
                        self.persist()
                from bridge.clients.codex.native_queue import reconcile_handoffs
                reconcile_handoffs(self)
                from bridge.clients.codex.native_promotion import reconcile as reconcile_promotions
                reconcile_promotions(self)
                try:
                    self._refresh_completed()
                except Exception:
                    logging.getLogger(__name__).exception('Completed Codex turn read failed')
                with self.lock:
                    if not self.view()['connected'] or self.state['threadRuntimeStatus']['type'] == 'active' or self.state['requests']:
                        continue
                    queued = next(((key, row) for key, row in self.submissions.items() if row['status'] == 'queued' and row.get('queueOwner') != 'native'), None)
                if queued:
                    try:
                        self._dispatch(*queued)
                    except Exception as error:
                        with self.lock:
                            if queued[1]['status'] == 'queued':
                                queued[1]['status'] = 'failed'
                                queued[1]['error'] = str(error)
                            self.persist()
                            self.changed()

    def persist(self, *, touch=True):
        # Snapshot and disk publication share the mutators' Chat lock. Releasing
        # it between them lets an older metadata save erase a newer queue row.
        with self.lock:
            model, effort = self.state.get('latestModel'), self.state.get('latestReasoningEffort')
            goal = copy.deepcopy(self.state.get('threadGoal'))
            goal_known, goal_supported = self.goal_known, self.goal_supported
            goal_support_checked = self.goal_support_checked
            submissions = {key: {k: v for k, v in row.items() if k != 'catalog'}
                           for key, row in self.submissions.items()}
            with self.bridge.registry_lock:
                entry = self.bridge.records['threads'].get(self.id)
                if entry is None:
                    return  # A read-only shared observer has no durable web record.
                update = dict(model=model, effort=effort, submissions=submissions,
                              dismissedAsyncQuestions=copy.deepcopy(self.dismissed_async_questions),
                              goalKnown=goal_known, goalSupported=goal_supported,
                              goalSupportChecked=goal_support_checked)
                if goal_known:
                    update['threadGoal'] = goal
                if touch:
                    update['updatedAt'] = time.time()
                # Mode and native goal share one revision across GET, polling and
                # events. A stale pre-goal response must not clear a newer goal.
                goal_keys = ('threadGoal', 'goalKnown', 'goalSupported', 'goalSupportChecked')
                if any(key in update and entry.get(key) != update[key] for key in goal_keys):
                    entry['composerRevision'] = entry.get('composerRevision', 0) + 1
                if any(entry.get(key) != value for key, value in update.items()):
                    entry.update(update)
                    self.bridge.save()

    def refresh_native_goal(self):
        self.require_current_shared_owner()
        with self.condition:
            revision = self.composer_state()['revision']
        try:
            goal = native_goal(self.backend.request('thread/goal/get', {'threadId': self.id}, timeout=15))
        except Exception as error:
            # A transport/read failure says nothing about the confirmed goal.
            # Keep its durable snapshot through reconnects and observer reloads.
            if goal_rpc_unsupported(error):
                with self._owner_state().gate:
                    self.require_current_shared_owner()
                    with self.condition:
                        if self.composer_state()['revision'] != revision:
                            return
                        self.goal_supported = False
                        self.goal_support_checked = True
                        self.persist(touch=False)
                        self.changed()
            return
        with self._owner_state().gate:
            self.require_current_shared_owner()
            with self.condition:
                if self.composer_state()['revision'] != revision:
                    return  # A goal event or user command overtook this read.
                self.goal_supported = True
                self.goal_support_checked = True
                self.goal_known = True
                self.state['threadGoal'] = goal
                self.persist(touch=False)
                self.changed()

    def composer_state(self):
        with self.bridge.registry_lock:
            entry = copy.deepcopy(self.bridge.records.get('threads', {}).get(self.id, {}))
        return composer_state(composer_mode(entry.get('composerMode', 'normal')),
                              self.state.get('threadGoal'), goal_known=self.goal_known,
                              goal_capable=self.goal_supported, revision=entry.get('composerRevision', 0))

    def _prepare_goal_submission(self, submission, row):
        objective = row.get('text', '').strip()
        if not objective or len(objective) > 4000:
            raise ValueError('目标内容需为 1 至 4000 字')
        marker = row.get('goalMutation')
        if marker:
            row['status'] = 'failed' if marker.get('state') == 'failed' else 'unknown'
            row['error'] = ('原生目标操作已失败，消息不会自动重试' if marker.get('state') == 'failed'
                            else '原生目标操作结果尚未确认，不会自动重试')
            self.persist()
            return False
        row['status'] = 'unknown'
        row['goalMutation'] = {'state': 'pending', 'objective': objective, 'at': time.time()}
        self.persist()
        try:
            current = native_goal(self.backend.request(
                'thread/goal/get', {'threadId': self.id}, timeout=15))
        except Exception as error:
            if goal_rpc_unsupported(error):
                self.goal_supported = False
                self.goal_support_checked = True
                row['status'] = 'failed'
                row['error'] = '当前 Codex 运行时不支持原生目标'
                row['goalMutation']['state'] = 'failed'
            else:
                row['error'] = '原生目标读取结果未确认；消息已保留且不会自动重试'
                row['goalMutation']['state'] = 'unknown'
            self.persist()
            return False
        self.goal_supported = True
        self.goal_support_checked = True
        with self.condition:
            self.state['threadGoal'] = current
            self.goal_known = True
            self.persist()
            self.changed()
        decision, error_message, _ = plan_goal_command('create', objective, current)
        if decision == 'invalid':
            row['status'] = 'failed'
            row['error'] = error_message
            row['goalMutation'].update(state='failed', before=current)
            self.persist()
            return False
        if decision == 'execute':
            row['goalMutation'].update(state='sent', before=current, sentAt=time.time())
            self.persist()
            try:
                self.backend.request('thread/goal/set', {
                    'threadId': self.id, 'objective': objective, 'status': 'active', 'origin': 'user'}, timeout=15)
            except Exception as error:
                if goal_rpc_unsupported(error):
                    self.goal_supported = False
                    row['status'] = 'failed'
                    row['error'] = '当前 Codex 运行时不支持原生目标'
                    row['goalMutation']['state'] = 'failed'
                elif getattr(error, 'rpc_error', None):
                    row['status'] = 'failed'
                    row['error'] = 'Codex 拒绝设置原生目标，消息已保留'
                    row['goalMutation']['state'] = 'failed'
                else:
                    row['error'] = '原生目标设置结果未确认；消息已保留且不会自动重试'
                    row['goalMutation']['state'] = 'unknown'
                self.persist()
                return False
            try:
                current = native_goal(self.backend.request(
                    'thread/goal/get', {'threadId': self.id}, timeout=15))
            except Exception as error:
                if goal_rpc_unsupported(error):
                    self.goal_supported = False
                row['error'] = '目标设置已发送，但原生状态未确认；消息已保留且不会自动重试'
                row['goalMutation']['state'] = 'unknown'
                self.persist()
                return False
            if not current or current['objective'] != objective or current['status'] != 'active':
                row['error'] = '目标设置已发送，但原生状态与请求不一致；消息已保留且不会自动重试'
                row['goalMutation']['state'] = 'unknown'
                self.persist()
                return False
        self.state['threadGoal'] = current
        self.goal_known = True
        self.goal_supported = True
        row['goalMutation'].update(state='confirmed', identity=goal_identity(current), confirmedAt=time.time())
        row.pop('error', None)
        self.persist()
        return True

    def _submission_input(self, row):
        if 'nativeQueueInput' in row:
            return copy.deepcopy(row['nativeQueueInput'])
        return super()._submission_input(row)

    def _dispatch(self, submission, row):
        # The per-Chat action lock prevents replacement until the durable
        # unknown receipt and native acknowledgement have been reconciled.
        with self.actions:
            self.require_current_shared_owner()
            return self._dispatch_current(submission, row)

    def _dispatch_current(self, submission, row):
        # The base implementation sets unknown before issuing its RPC. Persist
        # that state before transport: a crash can never cause automatic resend.
        try:
            if self.shared:
                self.refresh_shared_state()
                if row['mode'] != 'steer' and self.state['threadRuntimeStatus']['type'] == 'active':
                    if row['mode'] == 'queue':
                        return {'id': submission, 'status': 'queued'}
                    raise ValueError('原会话正在运行任务，请选择完成后发送或补充当前任务')
            if row['mode'] != 'steer' and row.get('workMode') == 'goal':
                # Capture the input selection, independently of goal snapshot revisions.
                # A newer selection on either client must survive this request.
                with self.bridge.registry_lock:
                    entry = self.bridge.records['threads'][self.id]
                    row.setdefault('composerModeRevision', entry.get('composerModeRevision', 0))
                if not self._prepare_goal_submission(submission, row):
                    return {'id': submission, 'status': row['status'], 'error': row.get('error')}
                try:
                    result = super()._dispatch(submission, row)
                except Exception as error:
                    row['error'] = '原生目标已确认，但目标消息发送失败：' + str(error)
                    self.persist()
                    raise
                if result.get('status') == 'unknown':
                    row['error'] = '原生目标已确认，但目标消息发送结果未确认；消息已保留且不会自动重试'
                elif result.get('status') == 'failed':
                    row['error'] = '原生目标已确认，但目标消息发送失败；消息已保留'
                self.persist()
                return result
            return super()._dispatch(submission, row)
        finally:
            if self.shared:
                with self.condition:
                    self._sync_shared_requests()
            self.persist()
            with self.condition:
                self.changed()

    def send(self, *args, **kwargs):
        # HTTP retries reuse this ledger; the native queue is the only executor.
        from bridge.clients.codex.native_queue import handoff
        with self.actions:
            self.require_current_shared_owner()
            if kwargs.get('mode') == 'queue' and kwargs.get('work_mode', 'default') != 'default':
                raise ValueError('计划或目标模式请等待当前任务结束后发送；原文和附件将退回输入框')
            if kwargs.get('mode') == 'queue' and (self.state.get('latestCollaborationMode') or {}).get('mode', 'default') != 'default':
                raise ValueError('原生会话当前处于计划模式，请空闲后发送；原文和附件将退回输入框')
            try:
                result = super().send(*args, **kwargs)
                submission = str(args[1])
                row = self.submissions.get(submission)
                if row and row['mode'] == 'queue' and row['status'] == 'queued' and row.get('queueOwner') != 'native':
                    row.update(queueOwner='native', nativeQueueStage='prepared')
                    self.persist()
                    result = handoff(self, submission, row)
                elif row and row.get('nativeQueueConfirmed'):
                    result = {**result, 'nativeQueueConfirmed': True, 'nativeQueueId': row.get('nativeQueueId')}
                return result
            finally:
                self.persist()
                with self.condition:
                    self.changed()

    def view(self, *, include_turns=True):
        # Use native parsing, including attachments overlaid from the ledger.
        with self.lock:
            result = super().view(include_turns=include_turns)
            result['requests'] = [request for request in result.get('requests', [])
                                  if request.get('method') != 'bridge/requestUserInputAsync'] + self._pending_async_requests()
        result = {**result, 'connected': self.connected, 'sequence': self.sequence,
                  'submissions': pending_submissions(self.submissions),
                  'connectionError': None if self.connected else ('原 WSL 服务连接已断开，请重连；待确认消息不会自动重发' if self.shared else 'WSL 运行时已停止，后台服务正在恢复'),
                  'connecting': False, 'activating': False, 'loadingHistory': False,
                  'host': 'local', 'hostLabel': 'WSL Codex', 'files': [],
                  'goalRuntimeAvailable': self.goal_supported, 'goalTransport': 'standalone', 'goalActivationIds': [],
                  'composerState': self.composer_state(),
                  'savedHistoryMore': False, 'forkedFrom': None}
        if not self.goal_known:
            result.pop('goal', None)
        return result


class StandaloneBridge(Bridge):
    standalone = True
    compatibility = json.loads((Path(__file__).resolve().parents[3] / "protocol.json").read_text())
    # These existing methods operate on the selected local store and native
    # workspace/upload modules. They do not connect to a Desktop owner.
    upload = Bridge.upload
    upload_thumb = Bridge.upload_thumb
    upload_preview = Bridge.upload_preview
    workspace = Bridge.workspace
    terminal = Bridge.terminal
    artifact = Bridge.artifact
    desktop_image_preview = Bridge.desktop_image_preview
    inline_image_preview = Bridge.inline_image_preview
    catalog = Bridge.catalog
    _annotate_upload_attachments = Bridge._annotate_upload_attachments

    def __init__(self, home, directory, root, executable, history_home=None, workspaces=None, history_socket=None, runtime_updates=None, managed_worktree_root=None, shared_uploads_directory=None, shared_uploads_max_bytes=None, runtime_control_socket=None):
        # Do not call Bridge.__init__: that starts Desktop IPC/discovery workers.
        self.host, self.codex_home, self.data_dir = 'local', Path(home), Path(directory)
        self.root = Path(root).resolve(strict=True)
        configured = workspaces or [{'key': 'local|wsl', 'name': self.root.name, 'path': str(self.root)}]
        self.workspaces = [{'key': item['key'], 'name': item['name'],
                            'path': Path(item['path']).resolve(strict=True)} for item in configured]
        if len({item['key'] for item in self.workspaces}) != len(self.workspaces):
            raise ValueError('WSL 项目标识不能重复')
        self.workspace_by_key = {item['key']: item for item in self.workspaces}
        self.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = self.data_dir / 'web-threads.json'
        self.records = json.loads(self.path.read_text()) if self.path.exists() else {'threads': {}, 'creations': {}}
        self.records.setdefault('threads', {})
        discard_unconfirmed_turn_bindings(self.records['threads'])
        self.records.setdefault('creations', {})
        self.records.setdefault('titleOverrides', {})
        self.registry_lock = threading.RLock()
        self.goal_lock = threading.RLock()
        self.lock = threading.RLock()
        self.history_observation_locks = WeakValueDictionary()
        self.history_observation_failures = {}
        self.live = {}
        self.closed = threading.Event()
        self.host_errors = []
        self.hosts = Projects(self.workspaces)
        self.store = SessionStore(home)
        self.history_home = Path(history_home).resolve(strict=True) if history_home else None
        if history_socket and (not self.history_home or not Path(history_socket).is_absolute()):
            raise ValueError('共享历史运行时需要 historyHome 与本机绝对 socket 路径')
        self.history_socket = str(history_socket) if history_socket else None
        if shared_uploads_directory is not None and not self.history_socket:
            raise ValueError('共享附件目录需要已配置的共享历史运行时')
        # Only the same-user shared PID deployment uses the owner's database
        # view. Other installations retain their existing history source.
        database_view = (lambda: self._history_backend().database_view(self.history_home)) if (
            self.history_socket and self.history_socket.startswith('/proc/1/root/') and sys.platform.startswith('linux')
        ) else None
        self.history = (WslHistory(self.history_home, self.workspaces, managed_worktree_root, database_view=database_view)
                        if database_view else WslHistory(self.history_home, self.workspaces, managed_worktree_root)) if self.history_home else None
        # Offline web chats belong to this backend's Codex home. Read their
        # rollout metadata without resuming the runtime or consulting the
        # separately configured desktop-history home.
        self.web_history = WslHistory(self.store.home, self.workspaces, managed_worktree_root)
        self.catalog_reader = Catalog(home, executable)
        protected_homes = [home] + ([self.history_home] if self.history_home else [])
        self.uploads = Uploads(directory, shared_root=shared_uploads_directory,
                               protected_roots=protected_homes if shared_uploads_directory is not None else (),
                               shared_max_bytes=shared_uploads_max_bytes)
        self.terminals = TerminalManager()
        self.accounts = None
        self.clients = Clients(self)
        self.side_chats = SideChats(executable, home, directory, 'local')
        self.runtime = Runtime(executable, home, str(self.root), lambda m: self._runtime_event(m, 'web'))
        self.executable = executable
        self.cli_version_lock = threading.Lock()
        self.cli_version_cache = None
        self.runtime_updates = RuntimeUpdate(executable, self.history_home, self.history_socket, runtime_updates)
        self.runtime_control = RuntimeControlClient(runtime_control_socket) if runtime_control_socket else None
        self._local_upgrade_lock = threading.Lock()
        self.history_runtime = None
        self.native_queue = None
        self.web_native_queue = None

    def cli_version(self, bypass_cache=False):
        """Installed and running versions have separate authorities."""
        with self.cli_version_lock:
            now = time.monotonic()
            control = getattr(self, 'runtime_control', None)
            if control is not None:
                cached = self.cli_version_cache
                if not bypass_cache and cached and cached[0] == ('control',) and cached[1] > now:
                    return dict(cached[2])
                remote = control.status()
                if isinstance(remote, dict) and remote.get('ok'):
                    value = {k: v for k, v in remote.items() if k.startswith('codexCli')}
                    if not value.get('codexCliVersion'):
                        value['codexCliVersionError'] = 'Codex CLI 版本暂不可用'
                    in_progress = value.get('codexCliUpgradeState') in ('checking', 'downloading', 'checking_idle', 'restarting')
                    ttl = 1 if in_progress else 5
                    self.cli_version_cache = (('control',), now + ttl, dict(value))
                    return dict(value)
            controller = getattr(self, 'runtime_updates', None) or RuntimeUpdate(self.executable)
            try:
                executable = Path(shutil.which(self.executable) or self.executable).resolve(strict=True)
                key = (str(executable), executable.stat().st_mtime_ns)
            except OSError:
                key = None
            cached = self.cli_version_cache
            if not bypass_cache and cached and cached[0] == key and cached[1] > now:
                value = dict(cached[2])
            else:
                value = controller.status()
                if not value['codexCliVersion']:
                    value['codexCliVersionError'] = 'Codex CLI 版本暂不可用'
                value['codexCliCanUpgrade'] = False
                self.cli_version_cache = (key, now + 5, dict(value))
            # An externally mounted socket is separate from this container's
            # CLI. Only reuse a currently connected, identity-matched runtime;
            # version reads never initiate an additional native connection.
            socket_path = getattr(self, 'history_socket', None)
            runtime = getattr(self, 'history_runtime', None)
            if (socket_path and socket_path.startswith('/proc/1/root/') and
                    isinstance(runtime, SharedRuntime) and runtime.socket_path == socket_path and
                    runtime.home == self.history_home):
                reported = runtime.reported_server_version()
                if reported:
                    value.update(codexCliRunningVersion=reported, codexCliRuntimeStatus='running',
                                 codexCliRunningVersionSource='server-initialize')
            return value

    def trigger_runtime_upgrade(self):
        with self.cli_version_lock:
            self.cli_version_cache = None
        control = getattr(self, 'runtime_control', None)
        if control is not None:
            result = control.upgrade()
            value = {k: v for k, v in result.items() if k.startswith('codexCli')}
            value['ok'] = True
            value['accepted'] = bool(result.get('accepted', True))
            return value
        if getattr(self.runtime_updates, 'enabled', False):
            def run_step():
                try:
                    self.runtime_updates.step()
                except Exception:
                    logging.exception('CLI 在线切换执行失败')
            with self._local_upgrade_lock:
                threading.Thread(target=run_step, name='codex-local-upgrade', daemon=True).start()
            value = self.cli_version(bypass_cache=True)
            value['codexCliCanUpgrade'] = True
            value['codexCliUpgradeState'] = 'checking_idle'
            value['codexCliUpgradeMessage'] = '正在确认原生任务空闲并尝试切换已安装版本'
            value['ok'] = True
            value['accepted'] = True
            return value
        raise PermissionError('当前 Codex 连接未启用在线升级控制器')

    def save(self):
        private_json(self.path, self.records)

    def _record(self, identifier):
        uuid.UUID(identifier)
        with self.registry_lock:
            if identifier in self.__dict__.get('shared_worktree_uncertain', {}):
                raise PermissionError('共享会话工作区登记结果未确认，请重载后重新验证')
            entry = self.records['threads'].get(identifier)
            if entry is None:
                if self.history:
                    self.history.get(identifier)
                    raise PermissionError('此 WSL 会话尚未恢复')
                raise KeyError(identifier)
            cwd = Path(entry['cwd']).resolve(strict=True)
            scope = getattr(self, 'history' if entry.get('runtime') == 'history' else 'web_history', None)
            managed_scope = getattr(scope, 'workspace', None)
            if not any(cwd.is_relative_to(item['path']) for item in self.workspaces) and not (
                    callable(managed_scope) and managed_scope(cwd)):
                raise PermissionError('会话目录不在此入口的项目范围内')
            return copy.deepcopy(entry)

    def _scoped_record(self, identifier):
        """Authorize local file operations from registry/history metadata only."""
        uuid.UUID(identifier)
        with self.registry_lock:
            registered = identifier in self.records['threads']
        if registered:
            return self._record(identifier)
        if not self.history:
            raise KeyError('找不到这个会话')
        meta = self.history.get(identifier)
        cwd = Path(meta['cwd']).resolve(strict=True)
        if not self.history.workspace(cwd):
            raise PermissionError('会话目录不在此入口的项目范围内')
        return {'title': meta.get('name') or meta.get('title') or '未命名聊天',
                'cwd': str(cwd), 'runtime': 'history', 'path': self.history.rollout_path(meta)}

    def _validated_rollout_path(self, value, home=None):
        if not isinstance(value, str) or not value:
            return None
        try:
            path = Path(value).resolve(strict=True)
            if not path.is_file():
                return None
            homes = [Path(home)] if home else [self.codex_home]
            if home is None and self.history_home:
                homes.append(self.history_home)
            for home in homes:
                for folder in ('sessions', 'archived_sessions'):
                    root = home / folder
                    try:
                        root = root.resolve(strict=True)
                    except OSError:
                        continue
                    if path.is_relative_to(root):
                        return str(path)
        except (OSError, RuntimeError, ValueError):
            pass
        return None

    def _thread_path(self, identifier, entry=None):
        entry = entry or {}
        runtime = entry.get('runtime')
        home = (self.history_home if runtime == 'history' else
                self.store.home if runtime == 'web' else None)
        path = self._validated_rollout_path(entry.get('path'), home)
        if path:
            return path
        history = (self.history if runtime == 'history' else
                   self.web_history if runtime == 'web' else self.history)
        if history:
            try:
                return history.rollout_path(history.get(identifier))
            except (KeyError, OSError, ValueError):
                pass
        return None

    def _title_override(self, identifier):
        with self.registry_lock:
            value = self.records.get('titleOverrides', {}).get(identifier)
        return value if isinstance(value, str) and value else None

    def _with_title_override(self, identifier, result):
        # Keep legacy saved overrides recoverable, but never let them obscure
        # a current native name (including a rename performed in Desktop).
        return result

    def _history_backend(self):
        if not self.history_home:
            raise PermissionError('未配置 WSL 历史运行时')
        with self.lock:
            if self.history_runtime is None:
                event = lambda message: self._runtime_event(message, 'history')
                self.history_runtime = (SharedReceiptRuntime(self.history_socket, event, home=self.history_home)
                                        if self.history_socket else
                                        Runtime(self.executable, self.history_home, str(self.root), event))
            backend = self.history_runtime
        backend.start()
        return backend

    def _notify_queue_change(self, thread_id=None):
        with getattr(self, 'lock', nullcontext()):
            live_map = getattr(self, 'live', {})
            chats = [live_map.get(thread_id)] if thread_id else list(live_map.values())
        for chat in chats:
            if chat is None:
                continue
            with chat.condition:
                if not chat.closed:
                    chat.changed()
        for store in (getattr(self, 'history', None), getattr(self, 'web_history', None)):
            sessions_map = getattr(store, 'sessions', None)
            store_lock = getattr(store, 'lock', None)
            if not isinstance(sessions_map, dict):
                continue
            with (store_lock if store_lock is not None else nullcontext()):
                targets = [sessions_map.get(thread_id)] if thread_id else list(sessions_map.values())
            for session in targets:
                if session is None:
                    continue
                with session.condition:
                    session.condition.notify_all()

    def queue_observation_token(self, thread_id):
        try:
            entry = self._scoped_record(thread_id)
        except (KeyError, PermissionError):
            return None
        native = self.web_native_queue if entry.get('runtime') == 'web' else getattr(self, 'native_queue', None)
        if native is None:
            return None
        return native, native.observation(thread_id)

    def _native_queue(self, thread_id):
        entry = self._scoped_record(thread_id)
        if entry.get('runtime') == 'web':
            with self.lock:
                if self.web_native_queue is None:
                    self.web_native_queue = NativeQueue(self.runtime, on_invalidate=self._notify_queue_change)
                return self.web_native_queue
        if not getattr(self, 'history_socket', None):
            return None
        # Only the configured original shared owner, never a new side runtime.
        with self.lock:
            if self.native_queue is None:
                self.native_queue = NativeQueue(self._history_backend(), on_invalidate=self._notify_queue_change)
            return self.native_queue

    def _native_queue_items(self, thread_id):
        native = self._native_queue(thread_id)
        return native.read(thread_id) if native else []

    @staticmethod
    def _validate_resumed_identity(result, identifier):
        thread = result.get('thread') if isinstance(result, dict) else None
        if not isinstance(thread, dict) or thread.get('id') != identifier:
            raise PermissionError('运行时返回的会话标识与请求不一致')

    @staticmethod
    def _canonical_shared_cwd(value):
        if not isinstance(value, str) or not value:
            raise PermissionError('共享运行时未返回有效的工作区路径')
        raw = Path(value)
        if not raw.is_absolute():
            raise PermissionError('共享运行时返回了非绝对工作区路径')
        try:
            resolved = raw.resolve(strict=True)
        except (OSError, RuntimeError, ValueError):
            raise PermissionError('共享运行时返回的工作区路径已失效') from None
        if raw != resolved or not resolved.is_dir():
            raise PermissionError('共享运行时返回的工作区路径不是稳定目录')
        return resolved

    def _shared_worktree_source(self, value, workspace):
        """Snapshot an already-authorized cwd and its Git project identity."""
        history = self.history
        path = self._canonical_shared_cwd(value)
        try:
            stat = path.stat()
            scope = history.workspace(path)
        except (OSError, RuntimeError, ValueError):
            raise PermissionError('共享会话原工作区已变化') from None
        if (not scope or scope.get('key') != workspace.get('key')
                or Path(scope['path']).resolve(strict=True) != Path(workspace['path']).resolve(strict=True)):
            raise PermissionError('共享会话原工作区不属于同一授权项目')
        managed_root = history.managed_worktree_root
        managed = None
        if managed_root and path.is_relative_to(managed_root):
            managed = resolve_managed_worktree(str(path), str(managed_root), self.workspaces)
            identity = history.managed_identity(path)
            project_root = Path(managed['projectRoot']).resolve(strict=True)
        else:
            identity = (stat.st_dev, stat.st_ino)
            info = get_scoped_worktree_info(path, scope, managed_root)
            project_root = Path(info['projectRoot']).resolve(strict=True) if info.get('isGit') else None
        return {'path': path, 'identity': identity, 'workspace': scope,
                'projectRoot': project_root, 'managed': managed}

    def _shared_worktree_target(self, value, workspace):
        history = self.history
        managed_root = getattr(history, 'managed_worktree_root', None)
        if not managed_root:
            raise PermissionError('未配置 Codex 托管工作树授权根')
        path = self._canonical_shared_cwd(value)
        managed = resolve_managed_worktree(str(path), str(managed_root), self.workspaces)
        if (managed['workspace'].get('key') != workspace.get('key')
                or Path(managed['workspace']['path']).resolve(strict=True)
                != Path(workspace['path']).resolve(strict=True)):
            raise PermissionError('共享运行时工作树超出原授权项目')
        identity = history.managed_identity(path)
        if identity is None:
            raise PermissionError('无法确认共享运行时工作树身份')
        return {'path': path, 'identity': identity, 'workspace': managed['workspace'],
                'projectRoot': Path(managed['projectRoot']).resolve(strict=True),
                'worktree': Path(managed['worktree']).resolve(strict=True)}

    def _reconcile_shared_worktree(self, identifier, result, cached_cwd, *, chat=None):
        """Move an existing shared-history record only after revalidating both identities."""
        self._validate_resumed_identity(result, identifier)
        thread = result['thread']
        native_value = thread.get('cwd')
        native_path = self._canonical_shared_cwd(native_value)
        history = self.history
        if not history or not callable(getattr(history, 'managed_identity', None)):
            raise PermissionError('无法复核共享历史工作区身份')

        with self.registry_lock:
            entry = self.records['threads'].get(identifier)
            snapshot = copy.deepcopy(entry) if entry is not None else None
        if not snapshot or snapshot.get('runtime') != 'history':
            raise PermissionError('共享会话没有可更新的历史登记')
        cached = self._canonical_shared_cwd(cached_cwd)
        registered = self._canonical_shared_cwd(snapshot.get('cwd'))
        if cached != registered:
            raise PermissionError('共享会话登记与当前 Chat 工作区不一致')

        metadata = history.get(identifier)
        metadata_cwd = metadata.get('cwd') if isinstance(metadata, dict) else None
        metadata_path = self._canonical_shared_cwd(metadata_cwd)
        workspace = history.workspace(metadata_path)
        if not workspace:
            raise PermissionError('共享会话历史工作区已失去授权')
        historical = self._shared_worktree_source(metadata_cwd, workspace)
        previous = self._shared_worktree_source(snapshot.get('cwd'), workspace)
        target = self._shared_worktree_target(native_value, workspace)

        def check_project_boundary(source):
            project_root = source['projectRoot']
            if project_root is not None:
                if project_root != target['projectRoot']:
                    raise PermissionError('共享运行时切换到了不同 Git 项目')
            elif not target['projectRoot'].is_relative_to(source['path']):
                # An old cwd may be a broad authorized root such as ~/Work.
                # In that case the exact native thread id and this containment
                # check bind the managed worktree to that original boundary.
                raise PermissionError('共享运行时工作树不属于原工作区项目边界')

        check_project_boundary(historical)
        check_project_boundary(previous)
        if chat is not None and self._canonical_shared_cwd(chat.state.get('cwd')) != cached:
            raise PermissionError('共享 Chat 工作区在刷新期间已改变')

        # Re-read mutable registry state briefly, then do Git identity checks
        # without the bridge-wide registry lock.
        with self.registry_lock:
            current = self.records['threads'].get(identifier)
            if (not current or current.get('runtime') != 'history'
                    or current.get('cwd') != snapshot.get('cwd')):
                raise PermissionError('共享会话登记在刷新期间已改变')
            current_metadata = history.get(identifier)
            if current_metadata.get('cwd') != metadata_cwd:
                raise PermissionError('共享会话历史身份在刷新期间已改变')
            if chat is not None and self._canonical_shared_cwd(chat.state.get('cwd')) != cached:
                raise PermissionError('共享 Chat 工作区在刷新期间已改变')
            previous_cwd = current['cwd']

        historical_now = self._shared_worktree_source(current_metadata['cwd'], workspace)
        previous_now = self._shared_worktree_source(previous_cwd, workspace)
        target_now = self._shared_worktree_target(native_value, workspace)
        if (historical_now['identity'] != historical['identity']
                or previous_now['identity'] != previous['identity']
                or target_now['identity'] != target['identity']
                or historical_now['projectRoot'] != historical['projectRoot']
                or previous_now['projectRoot'] != previous['projectRoot']
                or target_now['projectRoot'] != target['projectRoot']
                or target_now['worktree'] != target['worktree']):
            raise PermissionError('共享工作树身份在刷新期间已变化')

        # Commit only if the record still matches the snapshot. Directory inode
        # checks close the final path-swap window without running Git under the
        # global registry lock.
        with self.registry_lock:
            current = self.records['threads'].get(identifier)
            current_metadata = history.get(identifier)
            if (not current or current.get('runtime') != 'history'
                    or current.get('cwd') != previous_cwd
                    or current_metadata.get('cwd') != metadata_cwd):
                raise PermissionError('共享会话登记在提交期间已改变')
            if chat is not None and self._canonical_shared_cwd(chat.state.get('cwd')) != cached:
                raise PermissionError('共享 Chat 工作区在提交期间已改变')
            for source in (historical_now, previous_now, target_now):
                try:
                    path = self._canonical_shared_cwd(str(source['path']))
                    stat = path.stat()
                except (OSError, RuntimeError, ValueError):
                    raise PermissionError('共享工作树目录在提交期间已变化') from None
                if (path != source['path'] or (stat.st_dev, stat.st_ino) != source['identity']):
                    raise PermissionError('共享工作树身份在提交期间已变化')
            before_records = copy.deepcopy(self.records)
            had_updated_at = 'updatedAt' in current
            previous_updated_at = current.get('updatedAt')
            current['cwd'] = str(target['path'])
            current['updatedAt'] = time.time()
            expected_records = copy.deepcopy(self.records)
            try:
                self.save()
            except Exception as error:
                persisted = None
                try:
                    persisted = json.loads(self.path.read_text(encoding='utf-8'))
                except (AttributeError, OSError, ValueError, TypeError):
                    pass
                if persisted == expected_records:
                    # The atomic replacement may have completed before the
                    # reported storage error. Keep memory aligned with the
                    # visible file, but block this thread until a fresh load
                    # revalidates the durable registry.
                    if chat is not None:
                        chat.state['cwd'] = str(target['path'])
                    self.__dict__.setdefault('shared_worktree_uncertain', {})[identifier] = True
                    raise PermissionError('共享会话工作区登记已写入但持久化确认失败，请重载后重新验证') from error
                current['cwd'] = previous_cwd
                if had_updated_at:
                    current['updatedAt'] = previous_updated_at
                else:
                    current.pop('updatedAt', None)
                if persisted != before_records:
                    self.__dict__.setdefault('shared_worktree_uncertain', {})[identifier] = True
                    raise PermissionError('共享会话工作区登记结果不确定，已禁止继续使用，请重载后重新验证') from error
                raise
            if chat is not None:
                chat.state['cwd'] = str(target['path'])
        return str(target['path'])

    def _resume_history(self, backend, identifier):
        params = {'threadId': identifier}
        if getattr(backend, 'shared', False):
            # Join metadata only; the scoped local store owns long histories.
            params['excludeTurns'] = True
        result = backend.request('thread/resume', params)
        self._validate_resumed_identity(result, identifier)
        if getattr(backend, 'shared', False):
            saved = self.history.session(identifier, full=False)
            with saved.condition:
                result = {**result, 'thread': {**result['thread'], 'turns': copy.deepcopy(saved.state['turns']),
                          'turnsPagination': copy.deepcopy(saved.state.get('turnsPagination', {'hasLoadedOldest': True}))}}
        return result

    def _observe_history(self, identifier):
        owner_state = self._shared_owner_state(identifier)
        with owner_state.session:
            return self._observe_history_session_locked(identifier)

    def _observe_history_session_locked(self, identifier):
        # Selecting an original session subscribes to its existing owner, so
        # native active/idle state and live items reach the same Pi front end.
        # No registry write or model turn is needed for observation.
        meta = self.history.get(identifier)
        expected = Path(meta['cwd']).resolve(strict=True)
        identity_reader = getattr(self.history, 'managed_identity', None)
        identity = identity_reader(expected) if callable(identity_reader) else None
        with self.registry_lock:
            observation_lock = self.history_observation_locks.get(identifier)
            if observation_lock is None:
                observation_lock = threading.RLock()
                self.history_observation_locks[identifier] = observation_lock
        # Native RPC and saved-history parsing can be slow. Only callers for
        # this thread wait; the bridge-wide lock protects publication only.
        with observation_lock:
            with self.lock:
                existing = self.live.get(identifier)
                if existing:
                    return existing
                failures = self.__dict__.setdefault('history_observation_failures', {})
                failed_at = failures.get(identifier)
                if failed_at is not None and time.monotonic() - failed_at < 10:
                    raise SideChatError('原生连接暂不可用，保留原始历史，稍后重试')
            started = time.monotonic()
            try:
                backend = self._history_backend()
                result = self._resume_history(backend, identifier)
                self._validate_resumed_identity(result, identifier)
            except (SideChatError, OSError) as error:
                # Share a failed read outcome as well as successful observers.
                # Waiting readers must not each repeat a slow native resume.
                failures[identifier] = time.monotonic()
                while len(failures) > 64:
                    failures.pop(next(iter(failures), None), None)
                rpc = getattr(error, 'rpc_error', {}) or {}
                code = rpc.get('code') if isinstance(rpc, dict) else None
                logger.warning('codex_connection %s', json.dumps({
                    'version': 1, 'route': '/api/sessions/:id', 'operation': 'history_observe',
                    'reason': 'native_observer_unavailable', 'errorName': type(error).__name__,
                    'rpcCode': code if isinstance(code, int) and not isinstance(code, bool) else None,
                    'durationMs': round((time.monotonic() - started) * 1000),
                }, separators=(',', ':')))
                raise
            if Path(result['thread']['cwd']).resolve() != expected:
                raise PermissionError('共享运行时返回的工作区与历史记录不一致')
            owner_state = self._shared_owner_state(identifier)
            with owner_state.gate:
                with self.lock:
                    existing = self.live.get(identifier)
                    if existing:
                        return existing
                # Deletion or workspace changes during the slow read must not
                # publish a stale observer after the native owner removed it.
                current = self.history.get(identifier)
                if Path(current['cwd']).resolve(strict=True) != expected:
                    raise PermissionError('读取期间会话工作区已改变，请重新打开会话')
                if identity is not None and identity_reader(expected) != identity:
                    raise PermissionError('读取期间工作树目录已变化，请重新打开会话')
                entry = {**copy.deepcopy(self.records['threads'].get(identifier, {})),
                         'title': self._title_override(identifier) or current.get('name') or current.get('title') or '未命名聊天',
                         'cwd': str(expected), 'model': result.get('model'), 'effort': result.get('reasoningEffort')}
                chat = Chat(self, identifier, result, backend, entry=entry)
                failures.pop(identifier, None)
                with self.lock:
                    existing = self.live.get(identifier)
                    if existing:
                        return existing
                    self.live[identifier] = chat
            self._start_queue(chat)
            return chat

    @staticmethod
    def _sandbox_type(value):
        if isinstance(value, str) and value.startswith('{'):
            try:
                value = json.loads(value)
            except ValueError:
                pass
        if isinstance(value, dict):
            value = value.get('type')
        aliases = {'danger-full-access': 'dangerFullAccess', 'workspace-write': 'workspaceWrite',
                   'read-only': 'readOnly'}
        return aliases.get(value, value or 'dangerFullAccess')

    def _adopt_record(self, identifier):
        try:
            return self._record(identifier)
        except PermissionError:
            pass
        owner_state = self._shared_owner_state(identifier)
        with owner_state.session:
            with self.registry_lock:
                existing = self.records['threads'].get(identifier)
            if existing:
                return self._record(identifier)
            meta = self.history.get(identifier)
            expected = Path(meta['cwd']).resolve(strict=True)
            project = self.history.workspace(expected)
            if not project:
                raise PermissionError('会话目录不在此入口的项目范围内')
            identity_reader = getattr(self.history, 'managed_identity', None)
            identity = identity_reader(expected) if callable(identity_reader) else None
            backend = self._history_backend()
            # Resume with the thread id alone so Codex restores its original
            # model, approval and sandbox settings instead of broadening them.
            result = self._resume_history(backend, identifier)
            self._validate_resumed_identity(result, identifier)
            actual = Path(result.get('cwd') or result['thread'].get('cwd') or '').resolve(strict=True)
            if actual != expected:
                raise PermissionError('运行时返回的项目目录与历史记录不一致')
            entry = {
                'title': self._title_override(identifier) or meta.get('name') or meta.get('title') or '未命名聊天',
                'cwd': str(expected), 'createdAt': meta.get('created_at') or time.time(),
                'updatedAt': time.time(), 'runtime': 'history',
                'model': result.get('model') or meta.get('model'),
                'effort': result.get('reasoningEffort') or meta.get('reasoning_effort'),
                'approvalPolicy': result.get('approvalPolicy') or meta.get('approval_mode') or 'on-request',
                'sandboxType': self._sandbox_type(result.get('sandbox') or meta.get('sandbox_policy')),
            }
            path = self.history.rollout_path(meta)
            if path:
                entry['path'] = path
            with self.lock:
                chat = self.live.get(identifier)
            with (chat.actions if chat else nullcontext()), owner_state.gate:
                with self.lock:
                    current = self.live.get(identifier)
                    if current is not chat:
                        if current is not None:
                            raise StaleSharedChatError('共享 Chat 所有者已更换，请重试')
                        chat = None
                current_meta = self.history.get(identifier)
                if (Path(current_meta['cwd']).resolve(strict=True) != expected
                        or (identity is not None and identity_reader(expected) != identity)):
                    raise PermissionError('恢复期间工作树目录已变化，请重新打开会话')
                with self.registry_lock:
                    existing = self.records['threads'].get(identifier)
                    if existing:
                        return copy.deepcopy(existing)
                    self.records['threads'][identifier] = entry
                    self.save()
                if chat and chat.connected:
                    chat.persist()
                else:
                    if chat:
                        with chat.condition:
                            chat.closed = True
                            chat.queue_event.set()
                    chat = Chat(self, identifier, result, backend)
                    with self.lock:
                        if self.live.get(identifier) is not None:
                            raise StaleSharedChatError('共享 Chat 所有者已更换，请重试')
                        self.live[identifier] = chat
            if chat and not chat.queue_worker:
                self._start_queue(chat)
            return copy.deepcopy(entry)

    def upload(self, thread_id, *args):
        self._scoped_record(thread_id)
        return self.uploads.put(thread_id, *args)

    def upload_thumb(self, thread_id, *args):
        self._scoped_record(thread_id)
        return self.uploads.set_thumb(thread_id, *args)

    def upload_preview(self, thread_id, *args):
        self._scoped_record(thread_id)
        return self.uploads.preview(thread_id, *args)

    def workspace(self, thread_id, *args):
        entry = self._scoped_record(thread_id)
        scope = getattr(self, 'history' if entry.get('runtime') == 'history' else 'web_history', None)
        managed = getattr(scope, 'managed_worktree_root', None)
        cwd = Path(entry['cwd'])
        if not managed or not cwd.is_relative_to(managed):
            return workspace_operation(entry['cwd'], *args)

        @contextmanager
        def bound_operation():
            if os.name != 'posix' or not Path('/proc/self/fd').is_dir():
                raise PermissionError('当前系统无法安全打开此工作树')
            fd, identity = _open_pinned_dir(cwd)
            try:
                if not scope.workspace(cwd):
                    raise PermissionError('工作树目录已变化，请刷新会话')
                _require_directory_identity(identity, pinned_fd=fd)
                result = workspace_operation(str(cwd), *args, root_fd=fd)
                if args[0] in ('download-stream', 'archive-stream'):
                    with result as stream:
                        yield stream
                else:
                    yield result
            finally:
                os.close(fd)

        if args[0] in ('download-stream', 'archive-stream'):
            return bound_operation()
        with bound_operation() as result:
            return result

    def terminal(self, thread_id, *args):
        self._adopt_record(thread_id)
        return Bridge.terminal(self, thread_id, *args)

    def for_host(self, host):
        if host != 'local':
            raise PermissionError('此入口只连接指定的 WSL Codex')
        return self

    def _runtime_event(self, message, source='web'):
        method, params = message.get('method'), message.get('params') or {}
        failures = self.__dict__.get('history_observation_failures')
        if failures:
            # Native events invalidate this advisory cooldown without waiting
            # on a chat/history lock or changing the original execution owner.
            if method == 'bridge/disconnected':
                failures.clear()
            elif params.get('threadId'):
                failures.pop(params['threadId'], None)
        backend = self.history_runtime if source == 'history' else self.runtime
        native = getattr(self, 'native_queue' if source == 'history' else 'web_native_queue', None)
        if method in ('thread/queue/changed', 'bridge/disconnected'):
            if native:
                native.invalidate(params.get('threadId'))
            elif method == 'thread/queue/changed':
                self._notify_queue_change(params.get('threadId'))
        if method == 'bridge/disconnected':
            with getattr(self, 'lock', nullcontext()):
                owners = list(self.live.items())
            for identifier, chat in owners:
                if chat.backend is not backend:
                    continue
                with chat.condition:
                    if chat.closed or self.live.get(identifier) is not chat:
                        continue
                    if getattr(backend, 'shared', False):
                        chat.ready = False
                        chat.error = '原 WSL 服务连接已断开，请重连；待确认消息不会自动重发'
                    chat._event(message)
            if not getattr(backend, 'shared', False):
                # Only an owned process failure restarts this gateway.
                self.closed.set()
            return
        thread_id = params.get('threadId')
        with getattr(self, 'lock', nullcontext()):
            chat = self.live.get(thread_id)
        if chat and chat.backend is backend:
            with chat.condition:
                if chat.closed or self.live.get(thread_id) is not chat:
                    return
                if method == 'thread/name/updated' and isinstance(params.get('threadName'), str):
                    chat.state['name'] = params['threadName']
                    chat.state['title'] = params['threadName']
                    chat.changed()
                chat._event(message)
        elif 'id' in message and not getattr(backend, 'shared', False):
            backend.write({'id': message['id'], 'error': {'code': -32601, 'message': '此请求不属于网页管理的会话'}})

    def _capture_create_cwd_identity(self, project_key, target_cwd, managed_info=None):
        project = self.workspace_by_key.get(project_key)
        if project is None:
            raise PermissionError('创建会话时项目授权已变化')
        snapshot = {
            'kind': 'managed' if managed_info is not None else 'scoped',
            'workspaceKey': project_key,
            'cwd': _directory_identity(target_cwd),
            'workspace': _directory_identity(project['path']),
        }
        if managed_info is not None:
            history = getattr(self, 'history', None)
            managed_root = getattr(history, 'managed_worktree_root', None)
            if not managed_root:
                raise PermissionError('未配置 Codex 托管工作树授权根')
            snapshot.update(
                managedRoot=_directory_identity(managed_root),
                worktree=str(Path(managed_info['worktree'])),
                projectRoot=str(Path(managed_info['projectRoot'])),
            )
        self._validate_create_cwd_identity(snapshot)
        return snapshot

    def _validate_create_cwd_identity(self, snapshot, pinned_fd=None):
        cwd_identity = snapshot['cwd']
        workspace_identity = snapshot['workspace']
        _require_directory_identity(cwd_identity, pinned_fd=pinned_fd)
        _require_directory_identity(workspace_identity)
        project = self.workspace_by_key.get(snapshot['workspaceKey'])
        if project is None or _directory_identity(project['path']) != workspace_identity:
            raise PermissionError('会话创建期间授权项目目录身份已变化')

        cwd = Path(cwd_identity['path'])
        if snapshot['kind'] == 'managed':
            managed_root = snapshot.get('managedRoot')
            if not isinstance(managed_root, dict):
                raise PermissionError('未配置 Codex 托管工作树授权根')
            _require_directory_identity(managed_root)
            current = resolve_managed_worktree(cwd_identity['path'], managed_root['path'], self.workspaces)
            if (current['cwd'] != cwd
                    or str(current['worktree']) != snapshot['worktree']
                    or str(current['projectRoot']) != snapshot['projectRoot']
                    or current['workspace'].get('key', snapshot['workspaceKey']) != snapshot['workspaceKey']
                    or _directory_identity(current['workspace']['path']) != workspace_identity):
                raise PermissionError('托管工作树在会话创建期间已变化，请重新验证')
            identity_reader = getattr(getattr(self, 'history', None), 'managed_identity', None)
            if callable(identity_reader):
                identity = identity_reader(cwd)
                if identity != (cwd_identity['device'], cwd_identity['inode']):
                    raise PermissionError('托管工作树目录身份在会话创建期间已变化')
        else:
            workspace, resolved = resolve_scoped_cwd(cwd_identity['path'], self.workspaces, must_exist=True)
            if (resolved != cwd or workspace.get('key', snapshot['workspaceKey']) != snapshot['workspaceKey']
                    or _directory_identity(workspace['path']) != workspace_identity):
                raise PermissionError('工作区在会话创建期间已变化，请重新验证')

        # The Git lookup above can take time. Recheck every pathname identity
        # after it so replacement during authorization cannot pass unnoticed.
        _require_directory_identity(cwd_identity, pinned_fd=pinned_fd)
        _require_directory_identity(workspace_identity)
        if snapshot['kind'] == 'managed':
            _require_directory_identity(snapshot['managedRoot'])

    def create_chat(self, project_key, title, request_id, cwd=None):
        uuid.UUID(str(request_id))
        project = self.workspace_by_key.get(project_key)
        if not project:
            raise ValueError('请选择 WSL 中的指定项目')
        if not isinstance(title, str) or not title.strip() or len(title) > 120:
            raise ValueError('请输入 1–120 字的聊天名称')
        title = title.strip()
        target_cwd = project['path']
        managed_info = None
        if cwd is not None:
            try:
                cwd_project, resolved_cwd = resolve_scoped_cwd(cwd, self.workspaces, must_exist=True)
            except PermissionError:
                managed_root = getattr(getattr(self, 'history', None), 'managed_worktree_root', None)
                if not managed_root:
                    raise
                managed_info = resolve_managed_worktree(cwd, str(managed_root), self.workspaces)
                cwd_project, resolved_cwd = managed_info['workspace'], managed_info['cwd']
            if (cwd_project.get('key') != project_key
                    or (managed_info is None
                        and not (resolved_cwd == project['path'] or resolved_cwd.is_relative_to(project['path'])))):
                raise PermissionError('指定工作区超出所选项目授权范围')
            target_cwd = resolved_cwd
        cwd_identity = self._capture_create_cwd_identity(project_key, target_cwd, managed_info)
        with self.registry_lock:
            prior = copy.deepcopy(self.records['creations'].get(request_id))
            if prior:
                if prior['title'] != title:
                    raise ValueError('同一创建请求不能用于不同内容')
                prior_cwd = prior.get('cwd')
                if prior_cwd is None and prior.get('id'):
                    prior_cwd = self.records['threads'].get(prior['id'], {}).get('cwd')
                if prior_cwd is not None and str(target_cwd) != str(prior_cwd):
                    raise ValueError('同一创建请求不能用于不同工作区')
                prior_identity = prior.get('cwdIdentity') or self.records['threads'].get(prior.get('id'), {}).get('cwdIdentity')
                if prior_identity is not None and prior_identity != cwd_identity:
                    raise PermissionError('创建请求对应的工作区身份已变化')
                if prior.get('deleted'):
                    raise ValueError('此创建请求对应的会话已删除，请重新新建聊天')
                if not prior.get('id'):
                    raise ValueError('上次创建结果未确认，请检查后台记录，避免重复创建')
                return {'id': prior['id'], 'host': 'local', 'opened': True}
            # Durable reservation prevents a retry from issuing a second
            # thread/start if transport or persistence has an uncertain result.
            self.records['creations'][request_id] = {'title': title, 'cwd': str(target_cwd),
                                                     'cwdIdentity': cwd_identity}
            self.save()

        backend = self._history_backend() if self.history_socket else self.runtime
        backend.start()
        pinned_fd, pinned_id = _open_pinned_dir(cwd_identity['cwd']['path'])
        try:
            if pinned_id != cwd_identity['cwd']:
                raise PermissionError('工作区目录身份已变化，请重新验证')
            self._validate_create_cwd_identity(cwd_identity, pinned_fd=pinned_fd)
            result = backend.request('thread/start', {'cwd': str(target_cwd), 'persistExtendedHistory': True})
            thread = result.get('thread') if isinstance(result, dict) else None
            identifier = thread.get('id') if isinstance(thread, dict) else None
            try:
                uuid.UUID(str(identifier))
            except (ValueError, AttributeError) as error:
                raise PermissionError('运行时未返回有效的新会话标识') from error

            def _cleanup_orphan_thread():
                try:
                    backend.request('thread/archive', {'threadId': identifier})
                except Exception:
                    pass

            try:
                self._validate_resumed_identity(result, identifier)
                actual_cwd = self._canonical_shared_cwd(thread.get('cwd'))
                self._validate_create_cwd_identity(cwd_identity, pinned_fd=pinned_fd)
                if actual_cwd != Path(cwd_identity['cwd']['path']):
                    raise PermissionError('运行时返回的新会话工作区与请求不一致')
            except Exception:
                _cleanup_orphan_thread()
                raise
            thread_path = self._validated_rollout_path(thread.get('path'),
                                                       self.history_home if self.history_socket else self.store.home)
            entry = {'title': title, 'cwd': cwd_identity['cwd']['path'], 'cwdIdentity': cwd_identity,
                     'creationRequestId': request_id,
                     'runtime': 'history' if self.history_socket else 'web', 'createdAt': time.time(), 'updatedAt': time.time()}
            if self.history_socket and title.casefold() in PLACEHOLDERS:
                entry['initialTitlePending'] = True
            if thread_path:
                entry['path'] = thread_path
            owner_state = self._shared_owner_state(identifier)
            with owner_state.session:
                try:
                    self._validate_create_cwd_identity(cwd_identity, pinned_fd=pinned_fd)
                except Exception:
                    _cleanup_orphan_thread()
                    raise
                with self.lock:
                    if identifier in self.live:
                        raise ValueError('新会话标识已被占用')
                with self.registry_lock:
                    if identifier in self.records['threads']:
                        raise ValueError('新会话标识已登记给其他会话')
                    reservation = self.records['creations'].get(request_id)
                    if not reservation or reservation.get('id'):
                        raise ValueError('会话创建登记已变化，请检查后台记录')
                    self.records['threads'][identifier] = entry
                    reservation['id'] = identifier
                    self.save()
                chat = Chat(self, identifier, result, backend)
                chat._require_cwd_identity()
                with owner_state.gate:
                    with self.lock:
                        if identifier in self.live:
                            raise ValueError('新会话标识已被占用')
                        self.live[identifier] = chat
                try:
                    chat.require_current_shared_owner()
                except PermissionError:
                    self._withdraw_created_chat(identifier, request_id, chat, cwd_identity)
                    raise
                backend.request('thread/name/set', {'threadId': identifier, 'name': title})
                try:
                    chat.require_current_shared_owner()
                except PermissionError:
                    self._withdraw_created_chat(identifier, request_id, chat, cwd_identity)
                    raise
                self._start_queue(chat)
        finally:
            if pinned_fd is not None:
                os.close(pinned_fd)
        return {'id': identifier, 'host': 'local', 'opened': True, 'cwd': str(target_cwd), 'message': 'WSL 聊天已创建'}

    def _withdraw_created_chat(self, identifier, request_id, chat, cwd_identity):
        owner_state = self._shared_owner_state(identifier)
        with owner_state.gate:
            with self.lock:
                current = self.live.get(identifier)
                if current is chat:
                    with chat.condition:
                        chat.closed = True
                        chat.queue_event.set()
                    del self.live[identifier]
                elif current is not None:
                    return
        with self.registry_lock:
            entry = self.records['threads'].get(identifier)
            reservation = self.records['creations'].get(request_id)
            if (entry and entry.get('creationRequestId') == request_id
                    and entry.get('cwdIdentity') == cwd_identity):
                self.records['threads'].pop(identifier, None)
            if reservation and reservation.get('id') == identifier:
                reservation.pop('id', None)
            self.save()

    def worktree_info(self, cwd):
        managed_root = getattr(getattr(self, 'history', None), 'managed_worktree_root', None)
        try:
            ws, resolved = resolve_scoped_cwd(cwd, self.workspaces, must_exist=True)
        except PermissionError:
            if not managed_root:
                raise
            managed = resolve_managed_worktree(cwd, str(managed_root), self.workspaces)
            ws, resolved = managed['workspace'], managed['cwd']
        return get_scoped_worktree_info(resolved, ws, managed_root)

    def create_worktree(self, cwd, branch):
        ws, resolved = resolve_scoped_cwd(cwd, self.workspaces, must_exist=True)
        return create_scoped_worktree(resolved, branch, ws)

    def remove_worktree(self, cwd, path, force=False):
        return remove_scoped_worktree(cwd, path, force=force)

    def browse_directories(self, path=None):
        if not path or path == '/':
            return {
                'path': '',
                'parentPath': None,
                'directories': [{'name': ws['name'], 'path': str(ws['path'])} for ws in self.workspaces]
            }
        ws, resolved = resolve_scoped_cwd(path, self.workspaces, must_exist=True)
        return browse_scoped_directories(resolved, ws)

    def validate_cwd(self, cwd):
        managed_root = getattr(getattr(self, 'history', None), 'managed_worktree_root', None)
        try:
            ws, resolved = resolve_scoped_cwd(cwd, self.workspaces, must_exist=True)
        except PermissionError:
            if not managed_root:
                raise
            managed = resolve_managed_worktree(cwd, str(managed_root), self.workspaces)
            ws, resolved = managed['workspace'], managed['cwd']
        info = get_scoped_worktree_info(resolved, ws, managed_root)
        project_root = info.get('projectRoot') if info.get('isGit') else str(ws['path'])
        return {
            'success': True,
            'cwd': str(resolved),
            'projectRoot': project_root,
            'projectKey': ws['key'],
            'isGit': info.get('isGit', False)
        }

    @staticmethod
    def _start_queue(chat):
        chat.queue_worker = threading.Thread(target=chat._queue_loop, daemon=True)
        chat.queue_worker.start()
        chat.queue_event.set()

    def _shared_owner_state(self, identifier):
        with self.registry_lock:
            states = self.__dict__.setdefault('shared_owner_states', WeakValueDictionary())
            state = states.get(identifier)
            if state is None:
                state = _SharedOwnerState()
                states[identifier] = state
            return state

    def _require_session_source_current(self, identifier, chat):
        state = self._shared_owner_state(identifier)
        with state.gate:
            with getattr(self, 'lock', nullcontext()):
                self._require_session_source_current_locked(identifier, chat)

    def _require_session_source_current_locked(self, identifier, chat):
        # Caller holds chat.condition (or the owner gate). Replacement marks
        # the old Chat closed under that condition before changing live[].
        if isinstance(chat, Chat) and chat.shared:
            if chat.closed or self.live.get(identifier) is not chat:
                raise StaleSharedChatError('共享 Chat 所有者已更换，请刷新会话状态')
        elif isinstance(chat, HistorySession) and getattr(self, 'history_socket', None):
            current = self.live.get(identifier)
            if isinstance(current, Chat) and current.shared:
                raise StaleSharedChatError('共享 Chat 所有者已更换，请刷新会话状态')

    @staticmethod
    def _require_chat_owner(chat):
        check = getattr(chat, 'require_current_shared_owner', None)
        if callable(check):
            check()

    def session(self, thread_id, attach=True, background=False, force=False):
        if force:
            self.__dict__.get('history_observation_failures', {}).pop(thread_id, None)
        with self.registry_lock:
            owned = thread_id in self.records['threads']
        if not owned and self.history:
            if self.history_socket:
                try:
                    return self._observe_history(thread_id)
                except (SideChatError, OSError):
                    # History remains readable while the original owner is unavailable.
                    pass
            return self.history.session(thread_id, full=False)
        entry = self._record(thread_id)
        if not attach:
            with self.lock:
                chat = self.live.get(thread_id)
            if chat:
                return chat
            if entry.get('runtime') == 'history' and self.history_socket:
                try:
                    return self._observe_history(thread_id)
                except (SideChatError, OSError):
                    pass
            history = (self.history if entry.get('runtime') == 'history' else
                       self.web_history if entry.get('runtime') == 'web' else None)
            if history:
                return history.session(thread_id, full=False)
            raise KeyError('此会话当前没有可读取的只读历史')
        owner_state = self._shared_owner_state(thread_id)
        with owner_state.session:
            entry = self._record(thread_id)
            with self.lock:
                chat = self.live.get(thread_id)
            if chat and not (chat.shared and not chat.connected):
                return chat
            if chat:
                # Same-thread actions finish before the old owner is closed.
                # The order is actions -> owner gate -> bridge lock.
                with chat.actions:
                    with owner_state.gate:
                        with self.lock:
                            if self.live.get(thread_id) is not chat:
                                current = self.live.get(thread_id)
                                if current is not None:
                                    return current
                            else:
                                with chat.condition:
                                    chat.closed = True
                                    chat.queue_event.set()
                                del self.live[thread_id]
            # Native resume may wait on the shared app-server. Keep it outside
            # the bridge lock and owner gate so unrelated sessions can proceed.
            backend = self._history_backend() if entry.get('runtime') == 'history' else self.runtime
            backend.start()
            params = {'threadId': thread_id} if entry.get('runtime') == 'history' else {
                'threadId': thread_id, 'cwd': entry['cwd'],
                'persistExtendedHistory': True}
            result = (self._resume_history(backend, thread_id) if entry.get('runtime') == 'history'
                      else backend.request('thread/resume', params))
            self._validate_resumed_identity(result, thread_id)
            with owner_state.gate:
                with self.lock:
                    current = self.live.get(thread_id)
                    if current is not None:
                        return current
                if Path(result['thread']['cwd']).resolve() != Path(entry['cwd']).resolve():
                    if entry.get('runtime') != 'history' or not getattr(backend, 'shared', False):
                        raise PermissionError('运行时返回的项目目录与网页登记不一致')
                    self._reconcile_shared_worktree(thread_id, result, entry['cwd'])
                    entry = self._record(thread_id)
                chat = Chat(self, thread_id, result, backend)
                with self.lock:
                    current = self.live.get(thread_id)
                    if current is not None:
                        return current
                    self.live[thread_id] = chat
            with chat.actions:
                chat.refresh_native_goal()
            self._start_queue(chat)
            return chat

    def _read_session_source(self, thread_id, include_queue=True):
        with self.registry_lock:
            entry = self.records['threads'].get(thread_id)
            owned_web = bool(entry and entry.get('runtime') == 'web')
        history_get = getattr(self.history, 'get', None)
        if not owned_web and callable(history_get):
            try:
                archived = bool(history_get(thread_id).get('archived'))
            except KeyError:
                archived = False  # A separately owned web thread may have no shared row.
            if archived:
                # Archived native threads cannot be resumed or queried for a
                # live queue; their saved history needs neither operation.
                return self.history.session(thread_id, full=False), [], None
        native = self._native_queue(thread_id) if include_queue else None
        observation = native.observation(thread_id) if native else None
        native_items = self._native_queue_items(thread_id) if include_queue else []
        guard = (native, observation) if native else None
        return self.session(thread_id, attach=False), native_items, guard

    @staticmethod
    def _require_current_queue_observation(guard):
        if guard and not guard[0].observation_is_current(guard[1]):
            raise QueueChangedDuringRead('原生队列发生变化，请重新读取')

    @staticmethod
    def _queue_revision(guard):
        if not guard:
            return None
        return {'epoch': guard[0].epoch, 'sequence': guard[1][1]}

    def view(self, thread_id, **options):
        for attempt in range(3):
            try:
                return self._view_snapshot(thread_id, **options)
            except QueueChangedDuringRead:
                if attempt == 2:
                    raise

    def _view_snapshot(self, thread_id, **options):
        chat, native_items, guard = self._read_session_source(thread_id)
        with chat.condition:
            self._require_current_queue_observation(guard)
            result = self._with_title_override(thread_id, chat.view(include_turns=not options.get('metadata', False)))
            if not isinstance(chat, Chat):
                with self.registry_lock:
                    entry = copy.deepcopy(self.records['threads'].get(thread_id))
                if entry is not None:
                    result['composerState'] = composer_state(
                        composer_mode(entry.get('composerMode', 'normal')),
                        entry.get('threadGoal'), goal_known=bool(entry.get('goalKnown')),
                        goal_capable=entry.get('goalSupported') is not False, revision=entry.get('composerRevision', 0))
            result['submissions'] = merge_native_queue(result.get('submissions', []), native_items, getattr(chat, 'submissions', {}))
            if guard:
                result['queueRevision'] = self._queue_revision(guard)
        self._require_session_source_current(thread_id, chat)
        return result

    def set_composer_mode(self, thread_id, mode):
        uuid.UUID(str(thread_id))
        mode = composer_mode(mode)
        with self.registry_lock:
            registered = thread_id in self.records['threads']
        if not registered:
            self._adopt_record(thread_id)
        with self.registry_lock:
            entry = self.records['threads'].get(thread_id)
            if entry is None:
                raise KeyError(thread_id)
            cwd = Path(entry['cwd']).resolve(strict=True)
            scope = getattr(self, 'history' if entry.get('runtime') == 'history' else 'web_history', None)
            managed_scope = getattr(scope, 'workspace', None)
            if not any(cwd.is_relative_to(item['path']) for item in self.workspaces) and not (
                    callable(managed_scope) and managed_scope(cwd)):
                raise PermissionError('会话目录不在此入口的项目范围内')
            if mode == 'goal' and entry.get('goalSupported') is False:
                raise ValueError('当前 Codex 运行时不支持原生目标')
            support_checked = bool(entry.get('goalSupportChecked', entry.get('goalSupported') is not None))
        if mode == 'goal' and not support_checked:
            with self.lock:
                existing_chat = self.live.get(thread_id)
            chat = self.session(thread_id)
            if existing_chat is chat and not chat.goal_support_checked:
                chat.refresh_native_goal()
            if not chat.goal_support_checked:
                raise ValueError('无法确认当前 Codex 运行时的原生目标能力，请稍后重试')
            if not chat.goal_supported:
                raise ValueError('当前 Codex 运行时不支持原生目标')
        with self.registry_lock:
            entry = self.records['threads'].get(thread_id)
            if entry is None:
                raise KeyError(thread_id)
            if mode == 'goal' and entry.get('goalSupported') is False:
                raise ValueError('当前 Codex 运行时不支持原生目标')
            if entry.get('composerMode', 'normal') != mode:
                entry['composerMode'] = mode
                entry['composerModeRevision'] = entry.get('composerModeRevision', 0) + 1
                entry['composerRevision'] = entry.get('composerRevision', 0) + 1
                self.save()
        return self.view(thread_id)

    def _goal_native(self, chat, method, params):
        try:
            result = chat.backend.request(method, params, timeout=15)
        except Exception as error:
            if goal_rpc_unsupported(error):
                chat.goal_supported = False
                chat.goal_support_checked = True
                chat.persist()
            raise
        chat.goal_supported = True
        chat.goal_support_checked = True
        return result

    @staticmethod
    def _store_goal_snapshot(chat, goal, *, known=True):
        if not known:
            return  # Unknown command outcome does not clear the confirmed goal.
        with chat.condition:
            chat.state['threadGoal'] = copy.deepcopy(goal)
            chat.goal_known = known
            chat.persist()
            chat.changed()

    def _goal_action(self, thread_id, request_id, action, *, status=None, expected=None):
        request_id = str(uuid.UUID(str(request_id)))
        if action not in ('pause', 'resume', 'cancel'):
            raise ValueError('目标操作无效')
        if expected is not None and not isinstance(expected, dict):
            raise ValueError('目标状态无效')
        if not isinstance(expected, dict):
            raise ValueError('目标状态已变化，请刷新后重试')
        identity = expected.get('goalIdentity') or expected.get('identity') or expected
        expected_status = expected.get('goalStatus', expected.get('status'))
        if not isinstance(identity, dict) or not identity.get('objective'):
            raise ValueError('目标状态已变化，请刷新后重试')
        expected = {**copy.deepcopy(identity), **({'status': expected_status} if expected_status is not None else {})}
        if action in ('pause', 'resume') and status != ('paused' if action == 'pause' else 'active'):
            raise ValueError('目标状态无效')
        chat = self.session(thread_id)
        key = str(request_id)
        fingerprint = json.dumps({'action': action, 'status': status,
                                  'expected': expected}, sort_keys=True, ensure_ascii=False)
        with self.goal_lock, chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            entry = self._record(thread_id)
            receipts = entry.get('goalCommandReceipts', {})
            prior = receipts.get(key)
            if prior:
                if prior.get('fingerprint') != fingerprint:
                    raise ValueError('同一目标操作标识不能用于不同内容')
                if prior.get('state') == 'confirmed':
                    response = copy.deepcopy(prior.get('response') or {})
                    response['duplicate'] = True
                    return response
                if prior.get('state') in ('pending', 'sent', 'unknown'):
                    return {'status': 'unknown', 'confirmed': False, 'duplicate': True,
                            'error': prior.get('error') or '目标操作结果尚未确认，不会自动重试'}
                raise ValueError(prior.get('error') or '目标操作失败')

            receipt = {'fingerprint': fingerprint, 'action': action, 'status': status,
                       'expected': copy.deepcopy(expected), 'state': 'pending', 'at': time.time()}
            receipts[key] = receipt
            self._save_goal_receipt(thread_id, receipts)
            try:
                current = native_goal(self._goal_native(chat, 'thread/goal/get', {'threadId': thread_id}))
            except Exception as error:
                self._store_goal_snapshot(chat, None, known=False)
                receipt.update(state='unknown' if not getattr(error, 'rpc_error', None) else 'failed', error=str(error))
                self._save_goal_receipt(thread_id, receipts)
                raise
            self._store_goal_snapshot(chat, current)
            expected_identity = {'objective': str(expected.get('objective') or '').strip(),
                                 'createdAt': expected.get('createdAt')}
            if (goal_identity(current) != expected_identity or
                    (expected.get('status') is not None and (current or {}).get('status') != expected['status'])):
                receipt.update(state='failed', error='目标已发生变化，请刷新后重试')
                self._save_goal_receipt(thread_id, receipts)
                raise ValueError(receipt['error'])
            objective = current['objective']
            decision, message, _ = plan_goal_command(action, objective, current)
            if decision == 'invalid':
                receipt.update(state='failed', error=message)
                self._save_goal_receipt(thread_id, receipts)
                raise ValueError(message)
            if decision == 'duplicate':
                response = {'status': 'cancelled' if action == 'cancel' else status,
                            'confirmed': True, 'duplicate': True, 'result': current}
                receipt.update(state='confirmed', response=response, confirmedAt=time.time())
                self._save_goal_receipt(thread_id, receipts)
                return response

            command = {'action': action, 'objective': objective, 'status': status, 'before': current}
            receipt.update(state='sent', sent=True, before=current, sentAt=time.time())
            self._save_goal_receipt(thread_id, receipts)
            try:
                if action == 'cancel':
                    self._goal_native(chat, 'thread/goal/clear', {'threadId': thread_id, 'origin': 'user'})
                else:
                    self._goal_native(chat, 'thread/goal/set', {
                        'threadId': thread_id, 'status': status, 'origin': 'user'})
            except Exception as error:
                if not getattr(error, 'rpc_error', None):
                    self._store_goal_snapshot(chat, None, known=False)
                receipt.update(state='unknown' if not getattr(error, 'rpc_error', None) else 'failed', error=str(error))
                self._save_goal_receipt(thread_id, receipts)
                raise
            try:
                updated = native_goal(self._goal_native(chat, 'thread/goal/get', {'threadId': thread_id}))
            except Exception as error:
                self._store_goal_snapshot(chat, None, known=False)
                receipt.update(state='unknown', error='目标操作已发送，但原生状态未确认；不会自动重试')
                self._save_goal_receipt(thread_id, receipts)
                return {'status': 'unknown', 'confirmed': False, 'error': receipt['error']}
            if not goal_state_confirms_command(command, updated):
                self._store_goal_snapshot(chat, None, known=False)
                receipt.update(state='unknown', error='目标操作已发送，但原生状态与请求不一致；不会自动重试')
                self._save_goal_receipt(thread_id, receipts)
                return {'status': 'unknown', 'confirmed': False, 'error': receipt['error']}
            response = {'status': 'cancelled' if action == 'cancel' else status,
                        'confirmed': True, 'result': updated}
            receipt.update(state='confirmed', response=response, confirmedAt=time.time())
            self._save_goal_receipt(thread_id, receipts)
            self._store_goal_snapshot(chat, updated)
            return response

    def _save_goal_receipt(self, thread_id, receipts):
        # Confirmed/failed receipts are bounded; uncertain commands are never evicted.
        confirmed = [(key, row) for key, row in receipts.items()
                     if row.get('state') not in ('pending', 'sent', 'unknown')]
        while len(confirmed) > 64:
            key, _ = min(confirmed, key=lambda item: item[1].get('at', 0))
            receipts.pop(key, None)
            confirmed = [(k, row) for k, row in receipts.items()
                         if row.get('state') not in ('pending', 'sent', 'unknown')]
        with self.registry_lock:
            entry = self.records['threads'].get(thread_id)
            if entry is None:
                raise KeyError(thread_id)
            entry['goalCommandReceipts'] = receipts
            entry['updatedAt'] = time.time()
            self.save()

    def cancel_goal(self, thread_id, request_id, expected=None):
        return self._goal_action(thread_id, request_id, 'cancel', expected=expected)

    def set_goal_status(self, thread_id, status, request_id, ui_locale=None, expected=None):
        if status not in ('active', 'paused'):
            raise ValueError('目标状态无效')
        return self._goal_action(thread_id, request_id,
                                 'pause' if status == 'paused' else 'resume',
                                 status=status, expected=expected)

    def edit_goal(self, thread_id, objective, request_id, expected=None):
        raise ValueError('独立后台暂不支持修改原生目标内容')

    def activate(self, thread_id):
        return self.session(thread_id)

    def list(self, query='', limit=100, offset=0, archived=False):
        with self.registry_lock:
            entries = copy.deepcopy(self.records['threads'])
        # Read each configured native store. A stale registry entry must never
        # resurrect a thread deleted/archived/renamed by Desktop.
        rows_by_id = {}
        for store, shared in ((getattr(self, 'web_history', None), False), (self.history, True)):
            if store is None or (not shared and not any(entry.get('runtime') == 'web' for entry in entries.values())):
                continue
            for row in store.list(query, limit + offset, archived=archived):
                identifier = row['id']
                if not shared and (identifier not in entries or entries[identifier].get('runtime') != 'web'):
                    continue
                with getattr(self, 'lock', nullcontext()):
                    chat = self.live.get(identifier)
                if isinstance(chat, Chat) and chat.shared:
                    self._require_session_source_current(identifier, chat)
                rows_by_id[identifier] = {**row,
                    'connected': bool(chat and chat.connected),
                    'nativeMetadata': {**row.get('nativeMetadata', {}), 'desktopShared': shared}}
        rows = sorted(rows_by_id.values(), key=lambda row: (row['recency'], row['id']), reverse=True)
        return rows[offset:offset + limit]

    def activity(self, identifiers):
        if not isinstance(identifiers, list) or len(identifiers) > 500 or any(not isinstance(v, str) for v in identifiers):
            raise ValueError('会话状态请求无效')
        for identifier in identifiers:
            uuid.UUID(identifier)
        # One scoped database snapshot, not one connection/query per thread.
        with self.registry_lock:
            wanted = [identifier for identifier in identifiers if identifier not in self.records['threads']]
        wanted_ids = set(wanted)
        history_rows = self.history.get_many(wanted) if self.history and wanted else {}
        rows = []
        unobserved_history = []
        for identifier in identifiers:
            if self.history and identifier in wanted_ids:
                entry = history_rows.get(identifier)
                if entry is None:
                    continue
                with getattr(self, 'lock', nullcontext()):
                    chat = self.live.get(identifier)
                view = chat.activity_view() if isinstance(chat, Chat) else {}
                if isinstance(chat, Chat) and chat.shared:
                    self._require_session_source_current(identifier, chat)
                rows.append({'id': identifier, 'host': 'local', 'recency': entry['updated_at'] * 1000,
                             'connected': bool(view.get('connected')), 'status': view.get('status', 'idle'),
                             'hasPendingRequests': view.get('hasPendingRequests', False), 'historyOnly': False,
                             'resumableHistory': True})
                if not isinstance(chat, Chat) or not chat.connected:
                    unobserved_history.append(identifier)
                continue
            try:
                entry = self._record(identifier)
            except KeyError:
                continue
            with getattr(self, 'lock', nullcontext()):
                chat = self.live.get(identifier)
            view = (chat.activity_view() if isinstance(chat, Chat) else chat.view(include_turns=False)) if chat else {}
            if isinstance(chat, Chat) and chat.shared:
                self._require_session_source_current(identifier, chat)
            rows.append({'id': identifier, 'host': 'local', 'recency': entry['updatedAt'] * 1000,
                         'connected': True if not chat else chat.connected,
                         'status': view.get('status', 'idle'),
                         'hasPendingRequests': view.get('hasPendingRequests', bool(view.get('requests')))})
            if entry.get('runtime') == 'history' and (not isinstance(chat, Chat) or not chat.connected):
                unobserved_history.append(identifier)
        if unobserved_history and getattr(self, 'history_socket', None):
            # Resolve the shared backend inside the helper's bounded worker:
            # starting a disconnected app-server client can itself block.
            class LazyHistoryBackend:
                def request(_self, method, params, timeout=30):
                    return self._history_backend().request(method, params, timeout=timeout)

            statuses = snapshot_native_activity(LazyHistoryBackend(), unobserved_history)
            for row in rows:
                if row['id'] in statuses:
                    row['status'] = statuses[row['id']]
        return rows

    def navigation_index(self, thread_id):
        # Workspace validation happens in history.get; no session attach, runtime
        # ownership or long-lived chat condition is needed for a title index.
        if self.history:
            try:
                return self.history.navigation_index(thread_id)
            except KeyError:
                if thread_id not in self.records['threads']:
                    raise
        return {'available': False}

    def timeline_read(self, thread_id, mode='page', **options):
        for attempt in range(3):
            try:
                return self._timeline_read_snapshot(thread_id, mode, **options)
            except QueueChangedDuringRead:
                if attempt == 2:
                    raise

    def _timeline_read_snapshot(self, thread_id, mode='page', *, _expected_chat=None, **options):
        chat, native_items, guard = self._read_session_source(thread_id, include_queue=mode != 'detail')
        if _expected_chat is not None and chat is not _expected_chat:
            raise StaleSharedChatError('共享 Chat 所有者已更换，请刷新会话状态')
        if mode == 'detail':
            with chat.condition:
                if chat.timeline.sequence == chat.sequence:
                    result = {**chat.timeline.detail(**options), 'files': []}
                    self._require_session_source_current_locked(thread_id, chat)
                    return result
        count_users = getattr(self.history, 'user_message_count', None)
        user_count = (count_users(thread_id)
                      if callable(count_users) and (getattr(chat, 'shared', False) or not isinstance(chat, Chat))
                      else None)
        expansion = None
        with chat.condition:
            self._require_current_queue_observation(guard)
            # Detail chunks belong to an already projected timeline. Reuse its
            # immutable text until a native event changes the sequence instead
            # of normalizing every loaded turn for each 16 KB chunk.
            if mode == 'detail' and chat.timeline.sequence == chat.sequence:
                result = {**chat.timeline.detail(**options), 'files': []}
                self._require_session_source_current_locked(thread_id, chat)
                return result
            # Offline history has no in-memory submissions after a gateway restart.
            # The durable registry still owns attachment IDs and delivery state.
            with self.registry_lock:
                entry = copy.deepcopy(self.records.get('threads', {}).get(thread_id, {}))
            persistent_submissions = entry.get('submissions') if isinstance(entry.get('submissions'), dict) else {}
            if isinstance(chat, Chat):
                submissions = chat.submissions
            else:
                source_submissions = entry.get('submissions')
                if not isinstance(source_submissions, dict):
                    source_submissions = getattr(chat, 'submissions', {})
                submissions = copy.deepcopy(source_submissions)
            # An unchanged timeline already owns the row bodies. Heartbeats and
            # additional pages only need fresh metadata, not another transcript
            # projection or attachment lookup for every loaded historical turn.
            view = {**chat.view(include_turns=chat.timeline.sequence != chat.sequence),
                    'submissions': merge_native_queue(pending_submissions(submissions), native_items, submissions)}
            if guard:
                view['queueRevision'] = self._queue_revision(guard)
            if user_count is not None:
                view['userMessageCount'] = user_count
            receipt_history = self.web_history if entry.get('runtime') == 'web' else self.history
            receipt_check = getattr(receipt_history, 'confirmed_user_receipt', None)
            receipt_cache = {}
            # Bind ledger identities before Timeline computes keys/revisions.
            # Native echoes and offline history must have the same user key.
            for turn in view['turns']:
                seen_user = False
                for message in turn['messages']:
                    if message.get('role') != 'user':
                        continue
                    # A saved user row is display data, not delivery proof.
                    # Only the exact native client ID or native queue receipt
                    # may promote this flag; equal text is never sufficient.
                    native_submission_id = message.get('requestId')
                    fallback_submission_id = None
                    submission = submissions.get(native_submission_id)
                    verified_native_submission_id = checked_native_submission_id(native_submission_id)
                    durable_submission = (persistent_submissions.get(verified_native_submission_id)
                                          if verified_native_submission_id else None)
                    live_submission_conflict = (isinstance(chat, Chat) and isinstance(submission, dict)
                                                and submission.get('clientRequestId')
                                                != (durable_submission.get('clientRequestId')
                                                    if isinstance(durable_submission, dict) else None))
                    if isinstance(durable_submission, dict) and not live_submission_conflict:
                        message['nativeSubmissionId'] = verified_native_submission_id
                    else:
                        message.pop('nativeSubmissionId', None)
                    if not submission and not message.get('requestId') and not seen_user:
                        fallback = next(((key, value) for key, value in submissions.items()
                                         if value.get('turnId') == turn['id'] and value.get('mode') != 'steer'), None)
                        if fallback:
                            fallback_submission_id, submission = fallback
                    seen_user = True
                    confirmed = bool(isinstance(chat, Chat) and message.get('deliveryConfirmed'))
                    confirmed = confirmed or bool(submission and submission.get('nativeQueueConfirmed'))
                    receipt_id = native_submission_id or fallback_submission_id
                    if not confirmed and submission and receipt_id and callable(receipt_check):
                        if receipt_id not in receipt_cache:
                            try:
                                receipt_cache[receipt_id] = bool(receipt_check(thread_id, receipt_id))
                            except (KeyError, OSError):
                                receipt_cache[receipt_id] = False
                        confirmed = receipt_cache[receipt_id]
                    message['deliveryConfirmed'] = confirmed
                    if submission:
                        if submission.get('clientRequestId'):
                            message['requestId'] = submission['clientRequestId']
                        message['attachments'] = [{**a, 'type': 'localImage' if a.get('image') else 'file',
                                                   **({'uploadId': a['id']} if a.get('image') else {})}
                                                  for a in copy.deepcopy(submission.get('attachments', []))]
                turn['actionable'] = bool(turn.get('id')) and turn.get('id') != 'history'
            # Resolve the upload ledger once per projection, rather than once
            # per loaded turn. Original path/symlink checks remain authoritative.
            self._annotate_upload_attachments(chat, [message for turn in view['turns'] for message in turn['messages']])
            chat.timeline.update(self._with_title_override(thread_id, view))
            if mode == 'detail':
                result = chat.timeline.detail(**options)
            elif mode == 'changes':
                result = chat.timeline.changes(**options)
            else:
                result = chat.timeline.page(**options)
                # Read another bounded saved prefix only when the requested
                # boundary reaches the beginning of the loaded native turns.
                if (options.get('before') and not result.get('reset') and not result['rows']
                        and result['meta'].get('historyComplete') is False
                        and ((isinstance(chat, Chat) and chat.shared) or isinstance(chat, HistorySession))):
                    # Live shared turns accumulate independently of the saved
                    # tail budget. Read beyond the whole loaded prefix so its
                    # oldest boundary is present even after many native turns.
                    limit = chat.limit if isinstance(chat, HistorySession) else chat.history_limit
                    if isinstance(chat, HistorySession) and limit is None:
                        raise ValueError('历史记录暂时无法向前加载，请稍后重试')
                    expansion = (max(limit, len(chat.state['turns'])) * 2,
                                 chat.state['turns'][0]['turnId'] if chat.state['turns'] else None)
            if expansion is None:
                result['files'] = []
                if mode == 'changes':
                    with self.registry_lock:
                        entry = copy.deepcopy(self.records['threads'].get(thread_id))
                    if isinstance(chat, Chat):
                        state = chat.composer_state()
                    elif entry is not None:
                        state = composer_state(composer_mode(entry.get('composerMode', 'normal')),
                                               entry.get('threadGoal'), goal_known=bool(entry.get('goalKnown')),
                                               goal_capable=entry.get('goalSupported') is not False, revision=entry.get('composerRevision', 0))
                    else:
                        state = None
                    if state is not None:
                        result.setdefault('meta', {})['composerState'] = state
                # Timeline metadata is reused internally; an HTTP response
                # must keep the queue revision paired with its own snapshot.
                if 'meta' in result:
                    result['meta'] = copy.deepcopy(result['meta'])
                self._require_session_source_current_locked(thread_id, chat)
                return result
        next_limit, first = expansion
        if isinstance(chat, HistorySession):
            # Use the selected session's store, including offline web histories.
            # The store refreshes this same object under its condition lock.
            saved = chat.store.session(thread_id, turn_limit=next_limit)
            with saved.condition:
                if saved is not chat:
                    raise ValueError('历史记录的边界已变化，请重新打开会话后继续加载')
                turns = saved.state['turns']
                boundary = next((i for i, turn in enumerate(turns) if turn.get('turnId') == first), None)
                if boundary is None:
                    raise ValueError('历史记录的边界已变化，请重新打开会话后继续加载')
                if not boundary and not saved.state['turnsPagination'].get('hasLoadedOldest', False):
                    raise ValueError('历史记录暂时无法向前加载，请稍后重试')
            return self._timeline_read_snapshot(thread_id, mode, _expected_chat=chat, **options)
        saved = self.history.session(thread_id, turn_limit=next_limit)
        with saved.condition:
            turns = saved.state['turns']
            boundary = next((i for i, turn in enumerate(turns) if turn.get('turnId') == first), None)
            if boundary is None:
                raise ValueError('历史记录的边界已变化，请重新打开会话后继续加载')
            prefix = copy.deepcopy(turns[:boundary])
            pagination = copy.deepcopy(saved.state['turnsPagination'])
            saved_limit = saved.limit or next_limit
        with chat.condition:
            current_first = chat.state['turns'][0]['turnId'] if chat.state['turns'] else None
            if current_first != first:
                # A concurrent reader may have already prepended this prefix.
                if not any(turn.get('turnId') == first for turn in chat.state['turns']):
                    raise ValueError('历史记录的边界已变化，请重新打开会话后继续加载')
            else:
                if not prefix and not pagination.get('hasLoadedOldest', False):
                    raise ValueError('历史记录暂时无法向前加载，请稍后重试')
                chat.state['turns'] = prefix + chat.state['turns']
                chat.state['turnsPagination'] = pagination
                chat.history_limit = saved_limit
                chat.changed()
        return self._timeline_read_snapshot(thread_id, mode, _expected_chat=chat, **options)

    def _maybe_name_initial_thread(self, chat, thread_id, text):
        try:
            with self.registry_lock:
                title_entry = self.records['threads'].get(thread_id, {})
                name_initial = title_entry.pop('initialTitlePending', False)
                if name_initial:
                    self.save()
            if name_initial:
                set_initial_title(chat.backend, thread_id, text)
        except Exception:
            # A title failure must never turn an accepted message into an
            # ambiguous send or cause a message replay.
            logger.warning('初始会话标题未能保存，消息发送状态不受影响')

    def send(self, thread_id, text, submission_id, mode='send', skills=None, *, work_mode=None, attachments=None, ui_locale=None, client_request_id=None, _text_limit=20000):
        if client_request_id is not None and (not isinstance(client_request_id, str) or not __import__("re").fullmatch(r"[a-zA-Z0-9-]{16,80}", client_request_id)):
            raise ValueError("消息客户端标识无效")
        self._adopt_record(thread_id)
        entry = self._record(thread_id)
        prior = (entry.get('submissions') or {}).get(str(submission_id))
        work_mode = submission_work_mode(work_mode, entry.get('composerMode', 'normal'),
                                         prior, steer=mode == 'steer')
        chat = self.session(thread_id)
        with chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            chat.refresh_shared_state()
            if mode == 'auto':
                view = chat.view()
                mode = prior.get('mode') if prior else ('queue' if view['status'] == 'active' or view.get('requests') else 'send')
            if mode == 'queue' and work_mode != 'default' and not prior:
                view = chat.view()
                if view['status'] != 'active' and not view.get('requests'):
                    mode = 'send'
            result = chat.send(text, submission_id, attachments, mode=mode,
                work_mode=work_mode, skills=skills,
                catalog_reader=self.catalog_reader, client_request_id=client_request_id, _text_limit=_text_limit)
            if result.get('status') == 'accepted':
                self._maybe_name_initial_thread(chat, thread_id, text)
            if work_mode == 'goal' and result.get('status') == 'accepted':
                with self.registry_lock:
                    entry = self.records['threads'][thread_id]
                    row = chat.submissions.get(str(submission_id), {})
                    if (entry.get('composerMode') == 'goal'
                            and row.get('composerModeRevision') == entry.get('composerModeRevision', 0)):
                        # Consume only the accepted input mode. The native goal remains.
                        entry['composerMode'] = 'normal'
                        entry['composerModeRevision'] = entry.get('composerModeRevision', 0) + 1
                        entry['composerRevision'] = entry.get('composerRevision', 0) + 1
                        self.save()
            result['composerState'] = chat.composer_state()
            if result.get('nativeQueueConfirmed'):
                result['queuedSubmissions'] = merge_native_queue(pending_submissions(chat.submissions),
                    self._native_queue_items(thread_id), chat.submissions)
            return result

    def interrupt(self, thread_id):
        self._adopt_record(thread_id)
        chat = self.session(thread_id)
        with chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            return chat.stop()

    def respond(self, thread_id, request_id, response):
        self._adopt_record(thread_id)
        chat = self.session(thread_id)
        if not isinstance(chat, Chat):
            return chat.respond(request_id, response)
        with chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            submission_id = async_submission_id(thread_id, request_id)
            with chat.condition:
                raw_pending = next((row for row in async_requests(chat.state) if row['id'] == request_id), None)
                if isinstance(response, dict) and set(response) == {'dismissQuestionId'}:
                    question_id = response['dismissQuestionId']
                    previous = chat.dismissed_async_questions.get(request_id, [])
                    if not isinstance(question_id, str) or not question_id:
                        raise ValueError('问题标识无效')
                    if question_id not in previous:
                        if not raw_pending or question_id not in [q['id'] for q in raw_pending['params']['questions']]:
                            raise ValueError('该问题已结束，请刷新会话查看最新内容')
                        chat.dismissed_async_questions[request_id] = [*previous, question_id]
                        chat.persist(touch=False)
                        chat.changed()
                    return {'status': 'dismissed', 'questionId': question_id}
                pending = next((row for row in visible_async_requests(chat.state, chat.dismissed_async_questions)
                                if row['id'] == request_id), None)
                prior = copy.deepcopy(chat.submissions.get(submission_id))
                active = chat.state.get('threadRuntimeStatus', {}).get('type') == 'active'
            if prior:
                questions = ((pending or {}).get('params') or {}).get('questions') or prior_async_questions(prior)
                text = async_reply_text(questions, response)
                if prior.get('status') == 'failed':
                    if not pending:
                        raise ValueError('该问题已结束，请刷新会话查看最新内容')
                    # An explicit retry is safe only after a confirmed rejection.
                    # Keep the same native message ID; uncertain deliveries below
                    # remain receipts and must never be dispatched a second time.
                    chat.refresh_shared_state()
                    with chat.condition:
                        mode = 'steer' if chat.state.get('threadRuntimeStatus', {}).get('type') == 'active' else 'send'
                        work_mode = None if mode == 'steer' else 'default'
                        row = chat.submissions[submission_id]
                        row.update(text=text, mode=mode, workMode=work_mode, status='queued',
                                   digest=hashlib.sha256(json.dumps([text, [], mode, work_mode, []], ensure_ascii=False).encode()).hexdigest())
                        row.pop('error', None)
                        row.pop('turnId', None)
                        row.pop('handoffTurn', None)
                        row.pop('ackConnectionGeneration', None)
                    try:
                        result = chat._dispatch(submission_id, row)
                    except Exception as error:
                        with chat.condition:
                            if row['status'] == 'queued':
                                row.update(status='failed', error=str(error))
                        chat.persist()
                        raise
                    return {**result, 'composerState': chat.composer_state()}
                if prior.get('text') != text:
                    raise ValueError('此问题已提交不同答案，请查看会话结果')
                return {'id': submission_id, 'status': prior.get('status', 'unknown'),
                        'composerState': chat.composer_state()}
            if pending:
                text = async_reply_text(pending['params'].get('questions', []), response)
                return self.send(thread_id, text, submission_id,
                                 'steer' if active else 'send', skills=[], work_mode='default', _text_limit=100000)
            return chat.respond(request_id, response)

    def submission_receipt(self, thread_id, submission_id):
        uuid.UUID(str(thread_id)); uuid.UUID(str(submission_id))
        # No session() call: checking delivery never resumes a model or thread.
        entry = self._record(thread_id)
        state_provider = getattr(self, '_shared_owner_state', None)
        owner_state = state_provider(thread_id) if callable(state_provider) else None
        owner_gate = owner_state.gate if owner_state is not None else None
        with owner_gate if owner_gate is not None else nullcontext():
            with getattr(self, 'lock', nullcontext()):
                chat = self.live.get(thread_id)
        if chat:
            with chat.lock:
                live = chat.submissions.get(submission_id)
                # A live submission also owns Catalog/service locks. A receipt
                # needs only immutable status fields, never a copy of services.
                row = {key: live[key] for key in (
                    'status', 'error', 'mode', 'turnId', 'ackConnectionGeneration',
                    'nativeQueueConfirmed', 'nativeQueueId', 'nativeQueueStage') if key in live} if live else None
        else:
            row = entry.get('submissions', {}).get(submission_id)
        queue_confirmed = bool(row and row.get('nativeQueueConfirmed'))
        history = self.web_history if entry.get('runtime') == 'web' else self.history
        check = getattr(history, 'confirmed_user_receipt', None)
        persisted_user_confirmed = False
        if callable(check):
            try:
                persisted_user_confirmed = bool(check(thread_id, submission_id))
            except (KeyError, OSError):
                pass  # Not saved/discoverable yet: keep admission and original contents.
        with owner_gate if owner_gate is not None else nullcontext():
            with getattr(self, 'lock', nullcontext()):
                chat_is_current = self.live.get(thread_id) is chat
                if ((getattr(chat, 'shared', False)
                     or (entry.get('runtime') == 'history' and getattr(self, 'history_socket', None)))
                        and (not chat_is_current or (chat is not None and chat.closed))):
                    raise StaleSharedChatError('共享 Chat 所有者已更换，请刷新回执')
        # Preserve the existing deliveryConfirmed contract for older clients.
        confirmed = queue_confirmed or bool(row and row.get('status') in ('accepted', 'unknown') and persisted_user_confirmed)
        identity = {}
        if chat and row and row.get('status') == 'accepted':
            generation = row.get('ackConnectionGeneration')
            current_generation = getattr(getattr(chat, 'runtime', None), 'connection_generation', None)
            if (generation and row.get('turnId') and chat_is_current
                    and not chat.closed and chat.ready and generation == current_generation):
                identity = {'turnId': row['turnId'], 'connectionGeneration': generation}
        return {'id': submission_id, 'status': row.get('status', 'unknown') if row else 'unknown',
                **identity, 'deliveryConfirmed': confirmed, 'persistedUserConfirmed': persisted_user_confirmed,
                'nativeQueueConfirmed': bool(row and row.get('nativeQueueConfirmed')),
                'nativeQueueRejected': bool(row and row.get('nativeQueueStage') == 'rejected'),
                **({'nativeQueueId': row['nativeQueueId']} if row and row.get('nativeQueueId') else {}),
                **({'error': row['error']} if row and row.get('error') else {})}

    def verify_persisted_original(self, thread_id, submission_id, body):
        """Read-only proof of the original text and ordered image bytes.

        Native client IDs alone cannot bind a saved user item to its content.
        Missing metadata, unsupported images or an unstable rollout remain
        unverified; this method never recreates an upload or resumes a thread.
        """
        uuid.UUID(str(thread_id)); uuid.UUID(str(submission_id))
        failed = {'id': submission_id, 'verified': False, 'proofVersion': 1}
        if not isinstance(body, dict):
            return failed
        proof_version = body.get('proofVersion', 1)
        if type(proof_version) is not int or proof_version not in (1, 2):
            return failed
        failed['proofVersion'] = proof_version
        base_keys = {'requestId', 'message', 'images'}
        expected_keys = base_keys if proof_version == 1 else base_keys | {'proofVersion'}
        if set(body) != expected_keys:
            return failed
        request_id, message, images = body['requestId'], body['message'], body['images']
        if (not isinstance(request_id, str) or not re.fullmatch(r'[a-zA-Z0-9-]{16,80}', request_id)
                or not isinstance(message, str) or len(message) > 20000
                or not isinstance(images, list) or len(images) > 10):
            return failed
        def native_id(value):
            return str(uuid.UUID(hashlib.sha256(('pi-web-codex:' + value).encode('utf-8')).hexdigest()[:32]))
        if proof_version == 1 and native_id(request_id) != submission_id:
            return failed
        valid_mimes = {'image/png', 'image/jpeg', 'image/gif', 'image/webp'}
        if any(not isinstance(image, dict) or set(image) != {'sha256', 'mimeType'}
               or not isinstance(image['sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', image['sha256'])
               or not isinstance(image['mimeType'], str) or image['mimeType'] not in valid_mimes for image in images):
            return failed
        try:
            entry = self._record(thread_id)
            if proof_version == 2:
                ledger_rows = entry.get('submissions')
                ledger = ledger_rows.get(submission_id) if isinstance(ledger_rows, dict) else None
                if not isinstance(ledger, dict) or ledger.get('clientRequestId') != request_id:
                    return failed
            history = self.web_history if entry.get('runtime') == 'web' else self.history
            matcher = getattr(history, 'matches_persisted_user_content', None)
            reader = getattr(self.uploads, 'verify_delivered_image', None)
            if not callable(matcher) or (images and not callable(reader)):
                return failed
            def checked_images():
                result = []
                for index, expected in enumerate(images):
                    image_owner = request_id if proof_version == 1 else submission_id
                    identifier = native_id(image_owner + ':image:' + str(index))
                    image = reader(thread_id, identifier, expected['sha256'], expected['mimeType'])
                    if (not isinstance(image, dict) or set(image) != {'name', 'path'}
                            or not isinstance(image['name'], str) or not isinstance(image['path'], str)):
                        return None
                    result.append(image)
                return result
            before = checked_images()
            if before is None:
                return failed
            native_text = format_attachment_prompt(message, before)
            if not matcher(thread_id, submission_id, native_text, [image['path'] for image in before]):
                return failed
            # Confirm the same upload identities and bytes still exist after the rollout read.
            if checked_images() != before:
                return failed
            if proof_version == 2:
                current_entry = self._record(thread_id)
                current_rows = current_entry.get('submissions')
                current_ledger = current_rows.get(submission_id) if isinstance(current_rows, dict) else None
                if not isinstance(current_ledger, dict) or current_ledger.get('clientRequestId') != request_id:
                    return failed
            return {'id': submission_id, 'verified': True, 'proofVersion': proof_version}
        except (OSError, ValueError, KeyError, PermissionError, TypeError):
            return failed

    def cancel_queued(self, thread_id, submission_id):
        self._adopt_record(thread_id)
        chat = self.session(thread_id)
        with chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            row = chat.submissions.get(submission_id)
            if row and row.get('queueOwner') == 'native':
                from bridge.clients.codex.native_queue import operate as native_operate
                native = self._native_queue(thread_id)
                result = native_operate(chat, {'type': 'delete_queued_message', 'token': row.get('nativeQueueId')},
                                        native, native.read(thread_id, fresh=True))
            else:
                result = chat.cancel_queued(submission_id)
            chat.persist()
            return result

    def queue_actions(self, thread_id, command):
        from bridge.clients.codex.standalone_queue import operate
        self._adopt_record(thread_id)
        chat = self.session(thread_id)
        with chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            result = operate(chat, command)
            result['queuedSubmissions'] = merge_native_queue(pending_submissions(chat.submissions),
                self._native_queue_items(thread_id), chat.submissions)
            return result

    def ignore_submission(self, thread_id, submission_id):
        self._adopt_record(thread_id)
        chat = self.session(thread_id)
        with chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            with chat.condition:
                row = chat.submissions.get(submission_id)
                if not row or row['status'] != 'unknown':
                    raise ValueError('这条消息不是待确认记录，请刷新状态')
                row['status'] = 'ignored'
                chat.persist()
                chat.changed()
        return {'ok': True}

    def full_history(self, thread_id):
        if self.history and thread_id not in self.records['threads']:
            history = self.history.session(thread_id, full=True)
            result = self._with_title_override(thread_id, history.view())
            self._require_session_source_current(thread_id, history)
            return result
        return self.view(thread_id)

    def settings(self, thread_id, model, effort, *, fast_mode=None):
        self._adopt_record(thread_id)
        if fast_mode is not None:
            raise ValueError('此独立入口暂未启用快速服务档位')
        chat = self.session(thread_id)
        with chat.actions:
            StandaloneBridge._require_chat_owner(chat)
            result = chat.settings(model, effort, self.catalog(thread_id, kind='models'))
        with self.registry_lock:
            entry = self.records['threads'].get(thread_id)
            if entry is not None:
                entry['model'] = model
                entry['effort'] = effort
                self.save()
        return result

    def rename(self, thread_id, title):
        entry = self._scoped_record(thread_id)
        return execute_rename(self, thread_id, title, entry)

    def linux_permission_options(self, thread_id):
        if thread_id not in self.records['threads'] and self.history:
            self.history.get(thread_id)
        else:
            self._record(thread_id)
        return {'available': False, 'reason': '此入口沿用该 WSL 会话的原有权限'}

    def permissions(self, thread_id, preset, confirmed=False):
        self._adopt_record(thread_id)
        raise ValueError('此入口沿用 WSL 配置，权限变更请由后台服务管理员处理')

    def completion_snapshot(self, source, threads):
        if not isinstance(source, str) or not source.strip():
            raise ValueError('完成状态来源无效')
        if not isinstance(threads, list) or len(threads) > 100 or any(not isinstance(v, str) for v in threads):
            raise ValueError('完成状态线程列表无效')
        unique = list(dict.fromkeys(threads))
        for identifier in unique:
            uuid.UUID(identifier)
        if not self.history or not callable(getattr(self.history, 'read_receipts_many', None)):
            return {'version': 1, 'available': True, 'sessions': []}
        receipts = self.history.read_receipts_many(unique)
        rows = []
        for identifier in unique:
            row = receipts.get(identifier)
            turn_id = row.get('first_unread_turn') if row else None
            if isinstance(turn_id, str) and turn_id.strip():
                rows.append({'sessionId': identifier, 'pendingTurnIds': [turn_id]})
        return {'version': 1, 'available': True, 'sessions': rows}

    def completion_viewed(self, source, thread_id, turn_ids=None):
        if not isinstance(source, str) or not source.strip():
            raise ValueError('已读回执来源无效')
        entry = self._scoped_record(thread_id)
        execute_read_state_action(self, thread_id, 'read', entry)
        return {'ok': True}

    def message_action(self, thread_id, body):
        action = body.get('action')
        if action == 'delete':
            return self.delete_thread(thread_id)
        entry = self._scoped_record(thread_id)
        if action in ('pin', 'unpin'):
            return execute_pin_action(self, thread_id, action, entry)
        if action in ('archive', 'unarchive'):
            return execute_archive_action(self, thread_id, action, entry)
        if action in ('read', 'unread'):
            return execute_read_state_action(self, thread_id, action, entry)
        if action == 'fork':
            from bridge.clients.codex.fork_helper import execute_fork_action
            return execute_fork_action(self, thread_id, body, entry)
        raise ValueError('独立入口暂不支持改写已有轮次；请新建聊天')

    def delete_thread(self, thread_id):
        """Only the native owner deletes history; never unlink a rollout here."""
        with self.lock:
            chat = self.live.get(thread_id)
        # Sending/queue operations take actions before the bridge lock. Do not
        # hold the bridge lock while waiting for an in-flight sender to finish.
        with (chat.actions if chat else nullcontext()), self.lock:
            if self.live.get(thread_id) is not chat:
                raise ValueError('会话状态已变化，请刷新后再删除')
            entry = self._scoped_record(thread_id)
            submissions = chat.submissions if chat else entry.get('submissions', {})
            if any(row.get('status') in ('queued', 'unknown') for row in submissions.values()):
                raise ValueError('会话还有待发送或待确认的消息，请处理队列后再删除')
            if chat and (chat.state.get('requests') or visible_async_requests(chat.state, getattr(chat, 'dismissed_async_questions', {}))):
                raise ValueError('会话正在等待回复，请处理当前问题后再删除')
            backend = self._history_backend() if entry.get('runtime') == 'history' else self.runtime
            if entry.get('runtime') != 'history':
                backend.start()

            # Phase 1: Read status without resuming execution or selecting a provider.
            # Unloaded histories remain deletable after a provider switch.
            # Archived threads are already unloaded by the native owner.
            native_store = self.history if entry.get('runtime') == 'history' else self.web_history
            archived = False
            if native_store:
                try:
                    archived = bool(native_store.get(thread_id).get('archived'))
                except KeyError:
                    archived = False  # Exact native no-rollout confirmation below remains mandatory.

            if not archived:
                exact_no_rollout = 'no rollout found for thread id ' + thread_id
                no_rollout = False
                try:
                    thread = backend.request('thread/read', {'threadId': thread_id, 'includeTurns': False})['thread']
                except Exception as read_error:
                    rpc = getattr(read_error, 'rpc_error', {}) or {}
                    rpc_code = rpc.get('code')
                    rpc_msg = rpc.get('message')
                    store_missing = False
                    if native_store:
                        try:
                            native_store.get(thread_id)
                        except KeyError:
                            store_missing = True
                    # Only exact code/message and fresh native store absence confirm an unwritten rollout.
                    if rpc_code == -32600 and rpc_msg == exact_no_rollout and store_missing:
                        no_rollout = True
                        logger.info(
                            'delete_thread preflight: unwritten rollout confirmed phase=preflight thread=%s rpc.code=%s',
                            thread_id, rpc_code
                        )
                    else:
                        logger.warning(
                            'delete_thread preflight read failed: phase=preflight thread=%s type=%s rpc.code=%s',
                            thread_id, type(read_error).__name__, rpc_code
                        )
                        if goal_rpc_unsupported(read_error):
                            raise ValueError('当前 Codex CLI 不支持安全删除，请升级 CLI 后再试；会话已保留') from read_error
                        if isinstance(read_error, PermissionError):
                            raise
                        raise ValueError(f'会话预检失败，尚未删除会话，请稍后重试: {read_error}') from read_error

                if not no_rollout:
                    if Path(thread.get('cwd', '')).resolve() != Path(entry['cwd']).resolve():
                        logger.warning(
                            'delete_thread preflight cwd mismatch: phase=preflight thread=%s type=PermissionError rpc.code=None',
                            thread_id
                        )
                        raise PermissionError('原生会话目录与已授权目录不一致')
                    status_type = (thread.get('status', {}).get('type')
                                   if isinstance(thread.get('status'), dict)
                                   else thread.get('status'))
                    if status_type in ('idle', 'notLoaded'):
                        pass
                    elif status_type == 'systemError':
                        try:
                            extra_read = backend.request(
                                'thread/read',
                                {'threadId': thread_id, 'includeTurns': True}
                            )
                        except Exception as extra_error:
                            rpc = getattr(extra_error, 'rpc_error', {}) or {}
                            rpc_code = rpc.get('code')
                            logger.warning(
                                'delete_thread preflight extra read failed: phase=preflight thread=%s type=%s rpc.code=%s',
                                thread_id, type(extra_error).__name__, rpc_code
                            )
                            if goal_rpc_unsupported(extra_error):
                                raise ValueError('当前 Codex CLI 不支持安全删除，请升级 CLI 后再试；会话已保留') from extra_error
                            if isinstance(extra_error, PermissionError):
                                raise
                            raise ValueError(f'会话预检失败，尚未删除会话，请稍后重试: {extra_error}') from extra_error

                        if not isinstance(extra_read, dict) or not isinstance(extra_read.get('thread'), dict):
                            logger.warning(
                                'delete_thread preflight invalid extra payload: phase=preflight thread=%s type=ValueError rpc.code=None',
                                thread_id
                            )
                            raise ValueError('会话预检数据格式异常，尚未删除会话，请稍后重试')

                        extra_thread = extra_read['thread']
                        if extra_thread.get('id') != thread_id:
                            logger.warning(
                                'delete_thread preflight extra thread id mismatch: phase=preflight thread=%s type=ValueError rpc.code=None',
                                thread_id
                            )
                            raise ValueError('原生会话标识不一致，尚未删除会话，请稍后重试')

                        if Path(extra_thread.get('cwd', '')).resolve() != Path(entry['cwd']).resolve():
                            logger.warning(
                                'delete_thread preflight extra cwd mismatch: phase=preflight thread=%s type=PermissionError rpc.code=None',
                                thread_id
                            )
                            raise PermissionError('原生会话目录与已授权目录不一致')

                        extra_status_type = (extra_thread.get('status', {}).get('type')
                                             if isinstance(extra_thread.get('status'), dict)
                                             else extra_thread.get('status'))
                        if extra_status_type not in ('systemError', 'idle', 'notLoaded'):
                            logger.warning(
                                'delete_thread preflight extra status changed: phase=preflight thread=%s status=%s type=ValueError rpc.code=None',
                                thread_id, extra_status_type
                            )
                            raise ValueError(f'会话状态为 {extra_status_type or "未知"}，请结束当前任务后再删除')

                        turns = extra_thread.get('turns')
                        if not isinstance(turns, list) or not turns:
                            logger.warning(
                                'delete_thread preflight invalid or empty turns: phase=preflight thread=%s type=ValueError rpc.code=None',
                                thread_id
                            )
                            raise ValueError('会话轮次为空或异常，尚未确认安全终止状态，请稍后重试')

                        terminal_statuses = {'completed', 'failed', 'interrupted'}
                        terminal_count = 0
                        for turn in turns:
                            if not isinstance(turn, dict):
                                logger.warning(
                                    'delete_thread preflight malformed turn: phase=preflight thread=%s type=ValueError rpc.code=None',
                                    thread_id
                                )
                                raise ValueError('会话轮次数据格式异常，尚未确认安全终止状态，请稍后重试')
                            t_status = (turn.get('status', {}).get('type')
                                        if isinstance(turn.get('status'), dict)
                                        else turn.get('status'))
                            if t_status == 'inProgress':
                                logger.warning(
                                    'delete_thread preflight turn inProgress: phase=preflight thread=%s type=ValueError rpc.code=None',
                                    thread_id
                                )
                                raise ValueError('会话正在执行任务，请结束当前任务后再删除')
                            if t_status not in terminal_statuses:
                                logger.warning(
                                    'delete_thread preflight non-terminal turn status: phase=preflight thread=%s status=%s type=ValueError rpc.code=None',
                                    thread_id, t_status
                                )
                                raise ValueError(f'会话轮次状态为 {t_status or "未知"}，尚未确认安全终止状态，请稍后重试')
                            terminal_count += 1

                        if terminal_count < 1:
                            logger.warning(
                                'delete_thread preflight no terminal turn: phase=preflight thread=%s type=ValueError rpc.code=None',
                                thread_id
                            )
                            raise ValueError('会话尚未确认安全终止状态，请稍后重试')
                    else:
                        logger.warning(
                            'delete_thread preflight status busy: phase=preflight thread=%s status=%s type=ValueError rpc.code=None',
                            thread_id, status_type
                        )
                        raise ValueError(f'会话状态为 {status_type or "未知"}，请结束当前任务后再删除')

                try:
                    queued = backend.request('thread/queue/list', {'threadId': thread_id}, timeout=5)
                except Exception as queue_error:
                    rpc = getattr(queue_error, 'rpc_error', {}) or {}
                    logger.warning(
                        'delete_thread preflight queue check failed: phase=preflight thread=%s type=%s rpc.code=%s',
                        thread_id, type(queue_error).__name__, rpc.get('code')
                    )
                    if goal_rpc_unsupported(queue_error):
                        raise ValueError('当前 Codex CLI 不支持安全删除，请升级 CLI 后再试；会话已保留') from queue_error
                    if isinstance(queue_error, PermissionError):
                        raise
                    raise ValueError(f'无法核对待发送消息，尚未删除会话，请稍后重试: {queue_error}') from queue_error

                if not isinstance(queued.get('data'), list):
                    logger.warning(
                        'delete_thread preflight invalid queue payload: phase=preflight thread=%s type=ValueError rpc.code=None',
                        thread_id
                    )
                    raise ValueError('无法核对待发送消息，尚未删除会话，请稍后重试')
                if queued['data'] or queued.get('nextCursor') is not None:
                    logger.warning(
                        'delete_thread preflight pending messages: phase=preflight thread=%s type=ValueError rpc.code=None',
                        thread_id
                    )
                    raise ValueError('会话还有待发送消息，请处理队列后再删除')

                if native_store and callable(getattr(native_store, 'deletion_descendants', None)):
                    def authorize_descendant(payload):
                        desc_cwd = payload.get('cwd')
                        if not isinstance(desc_cwd, str) or not desc_cwd:
                            raise PermissionError('无法确认子会话工作目录，尚未删除')
                        resolved_desc = Path(desc_cwd).resolve()
                        if resolved_desc != Path(entry['cwd']).resolve() and not (getattr(native_store, 'workspace', None) and native_store.workspace(desc_cwd)):
                            raise PermissionError('子会话目录不在已授权项目范围内，尚未删除')

                    def check_local_descendant(child_id):
                        child_chat = self.live.get(child_id)
                        with self.registry_lock:
                            child_entry = self.records['threads'].get(child_id, {})
                        child_subs = child_chat.submissions if child_chat else child_entry.get('submissions', {})
                        if any(row.get('status') in ('queued', 'unknown') for row in child_subs.values()):
                            raise ValueError('子会话还有待发送或待确认的消息，请处理后再删除')
                        if child_chat and (child_chat.state.get('requests') or visible_async_requests(child_chat.state, getattr(child_chat, 'dismissed_async_questions', {}))):
                            raise ValueError('子会话正在等待回复，请处理后再删除')

                    preflight_descendants(native_store, thread_id, backend.request, authorize_descendant, check_local_descendant)

            # Phase 2: Dispatch delete. Let the native owner delete atomically, without touching rollout files.
            # Once dispatched, write operation is never retried.
            try:
                backend.request('thread/delete', {'threadId': thread_id}, timeout=15)
            except Exception as delete_error:
                rpc = getattr(delete_error, 'rpc_error', {}) or {}
                rpc_code = rpc.get('code')
                rpc_msg = rpc.get('message')
                logger.warning(
                    'delete_thread dispatched delete receipt uncertain: phase=delete thread=%s type=%s rpc.code=%s',
                    thread_id, type(delete_error).__name__, rpc_code
                )
                if goal_rpc_unsupported(delete_error):
                    raise ValueError('当前 Codex CLI 不支持安全删除，请升级 CLI 后再试；会话已保留') from delete_error
                # A lost delete receipt may leave only a registry row. Reconcile
                # only an exact native "no rollout" plus fresh store absence.
                exact_no_rollout = 'no rollout found for thread id ' + thread_id
                absent = False
                if rpc_code == -32600 and rpc_msg == exact_no_rollout and native_store:
                    try:
                        native_store.get(thread_id)
                    except KeyError:
                        absent = True
                        logger.info(
                            'delete_thread reconciled lost receipt: phase=delete thread=%s rpc.code=%s',
                            thread_id, rpc_code
                        )
                if not absent:
                    if isinstance(delete_error, SideChatError) or not isinstance(delete_error, ValueError):
                        raise ValueError('执行端未确认删除结果，请刷新会话列表后重试；不会自动重复删除') from delete_error
                    raise
            with self.registry_lock:
                before = copy.deepcopy(self.records)
                self.records['threads'].pop(thread_id, None)
                self.records['titleOverrides'].pop(thread_id, None)
                for creation in self.records['creations'].values():
                    if creation.get('id') == thread_id:
                        creation['deleted'] = True
                try:
                    self.save()
                except Exception:
                    self.records = before
                    raise
            if chat:
                with chat.condition:
                    chat.closed = True
                    chat.queue_event.set()
                    chat.condition.notify_all()
                self.live.pop(thread_id, None)
            for history in (self.history, self.web_history):
                if history:
                    with history.lock:
                        history.sessions.pop(thread_id, None)
            return {'ok': True}

    def subagents(self, thread_id, agent_id=None):
        from bridge.clients.codex.subagent_views import subagents
        return subagents(self, thread_id, agent_id)

    def side_chat(self, thread_id, owner, action, body):
        self._adopt_record(thread_id)
        raise ValueError('此入口使用持久化主聊天；请新建聊天进行独立讨论')

    def close(self):
        self.closed.set()
        for chat in list(self.live.values()):
            with chat.condition:
                chat.persist()
                chat.closed = True
                chat.queue_event.set()
                chat.condition.notify_all()
        self.runtime.close()
        if self.history_runtime:
            self.history_runtime.close()
        self.terminals.close()
