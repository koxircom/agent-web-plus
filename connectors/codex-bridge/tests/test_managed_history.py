import sqlite3
import json
import subprocess
import tempfile
import threading
import unittest
import uuid
import urllib.request
import urllib.parse
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch

from bridge.clients.codex.wsl_history import WslHistory
from bridge.clients.codex.standalone import StandaloneBridge
from bridge.api.httpd import GatewayServer
from bridge.features.workspace.workspace import operate


class ManagedHistoryTests(unittest.TestCase):
    def test_only_registered_worktrees_in_authorized_projects_are_paged(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            projects = base / 'projects'
            managed = base / 'managed'
            other = base / 'other'
            home = base / 'home'
            for path in (projects, managed, other, home):
                path.mkdir()
            def git(cwd, *args):
                subprocess.run(['git', '-C', str(cwd), *args], check=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            def repo(path):
                path.mkdir()
                git(path, 'init')
                git(path, 'config', 'user.email', 'fixture@example.invalid')
                git(path, 'config', 'user.name', 'Fixture')
                git(path, 'commit', '--allow-empty', '-m', 'fixture')
            main = projects / 'repo'
            foreign = other / 'repo'
            repo(main)
            repo(foreign)
            valid = managed / 'valid'
            foreign_link = managed / 'foreign'
            git(main, 'worktree', 'add', '--detach', str(valid))
            git(foreign, 'worktree', 'add', '--detach', str(foreign_link))
            fake = managed / 'fake'
            fake.mkdir()
            (fake / '.git').write_text((valid / '.git').read_text())
            nested = valid / 'sub'
            nested.mkdir()
            ids = [str(uuid.uuid4()) for _ in range(4)]
            db = sqlite3.connect(home / 'state_5.sqlite')
            db.execute('CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,archived INTEGER,name TEXT,title TEXT,source TEXT,thread_source TEXT,recency_at_ms INTEGER,recency_at INTEGER,updated_at INTEGER)')
            db.executemany('INSERT INTO threads VALUES(?,?,0,NULL,"fixture","cli",NULL,NULL,NULL,?)',
                           [(ids[0], str(fake), 40), (ids[1], str(foreign_link), 30),
                            (ids[2], str(nested), 20), (ids[3], str(main), 10)])
            db.commit()
            db.close()
            ws = [{'key': 'project', 'name': 'Project', 'path': str(projects)}]
            history = WslHistory(home, ws, managed)
            self.assertEqual([row['id'] for row in history._rows(limit=1)], [ids[2]])
            self.assertEqual([row['id'] for row in history._rows(limit=1, offset=1)], [ids[3]])
            self.assertEqual(history.get(ids[2])['cwd'], str(nested))
            with self.assertRaises(KeyError):
                history.get(ids[0])
            with self.assertRaises(KeyError):
                history.get(ids[1])
            self.assertEqual(history.workspace(nested)['key'], 'project')
            self.assertEqual([row['id'] for row in WslHistory(home, ws)._rows()], [ids[3]])
            bridge = StandaloneBridge.__new__(StandaloneBridge)
            bridge.history = history
            bridge.workspaces = [{'key': 'project', 'name': 'Project', 'path': projects}]
            bridge.registry_lock = threading.RLock()
            info = bridge.worktree_info(str(nested))
            self.assertEqual(info['currentWorktreePath'], str(valid))
            self.assertEqual(info['projectRoot'], str(main))
            self.assertEqual({row['path'] for row in info['worktrees']}, {str(main), str(valid)})
            self.assertEqual(bridge.worktree_info(str(main))['projectRoot'], str(main))
            self.assertEqual(bridge.validate_cwd(str(nested))['projectKey'], 'project')
            with self.assertRaises(PermissionError):
                bridge.worktree_info(str(fake))
            bridge.records = {'threads': {
                ids[2]: {'cwd': str(nested), 'runtime': 'history'},
                ids[0]: {'cwd': str(fake), 'runtime': 'history'},
                ids[1]: {'cwd': str(foreign_link), 'runtime': 'history'},
            }}
            self.assertEqual(bridge._record(ids[2])['cwd'], str(nested))
            with self.assertRaises(PermissionError):
                bridge._record(ids[0])
            with self.assertRaises(PermissionError):
                bridge._record(ids[1])
            bridge.records['threads'].clear()
            self.assertEqual(bridge._scoped_record(ids[2])['cwd'], str(nested))
            with self.assertRaises(KeyError):
                bridge._scoped_record(ids[0])
            with self.assertRaises(KeyError):
                bridge._scoped_record(ids[1])
            (nested / 'inside.txt').write_text('inside')
            (other / 'outside.txt').write_text('outside')
            self.assertTrue(bridge.workspace(ids[2], 'git-status', {})['available'])
            with bridge.workspace(ids[2], 'download-stream', {'path': 'inside.txt'}) as (_, stream):
                self.assertEqual(stream.read(), b'inside')
            bridge.live = {}
            bridge.host_errors = []
            bridge.web_history = None
            bridge.clients = None
            bridge.catalog_reader = SimpleNamespace(get_kind=lambda kind, cwd: {'kind': kind, 'cwd': cwd})
            web = base / 'web'
            web.mkdir()
            server = GatewayServer(('127.0.0.1', 0), bridge,
                                   {'auth': {'mode': 'none'}, 'origins': [], 'port': 0, 'localAccess': True},
                                   web, data_dir=str(base), api_only=True)
            port = server.server_address[1]
            server.origins.add(f'http://127.0.0.1:{port}')
            server.hosts.add(f'127.0.0.1:{port}')
            token, session = server.auth.login('', '', '127.0.0.1')
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            def request(path):
                req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', headers={
                    'Origin': f'http://127.0.0.1:{port}',
                    'Cookie': f'{server.auth.cookie_name}={token}', 'X-CSRF-Token': session['csrf']})
                with urllib.request.urlopen(req, timeout=5) as response:
                    return json.load(response)
            try:
                listed = request('/api/sessions')['sessions']
                self.assertEqual({row['id'] for row in listed}, {ids[2], ids[3]})
                listing = request(f'/api/sessions/{ids[2]}/workspace')
                self.assertIn('inside.txt', str(listing))
                self.assertNotIn('outside.txt', str(listing))
                catalog = request('/api/projects/catalog?' + urllib.parse.urlencode({'project': 'project', 'kind': 'models', 'cwd': str(nested)}))
                self.assertEqual(catalog['cwd'], str(nested))
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)
            def replace_before_use(root, *args, **kwargs):
                nested.rename(valid / 'renamed')
                nested.symlink_to(other, target_is_directory=True)
                return operate(root, *args, **kwargs)
            with patch('bridge.clients.codex.standalone.workspace_operation', side_effect=replace_before_use):
                listing = bridge.workspace(ids[2], 'list', {})
            self.assertIn('inside.txt', str(listing))
            self.assertNotIn('outside.txt', str(listing))
            nested.unlink()
            (valid / 'renamed').rename(nested)
            bridge.lock = threading.RLock()
            bridge._history_backend = lambda: object()
            bridge.uploads = None
            bridge.save = lambda: None
            bridge._start_queue = lambda _: None
            bridge._resume_history = lambda _backend, thread_id: {'thread': {'id': thread_id, 'cwd': str(nested), 'turns': []}}
            adopted = bridge._adopt_record(ids[2])
            self.assertEqual(adopted['cwd'], str(nested))
            self.assertEqual(adopted['runtime'], 'history')
            self.assertIn(ids[2], bridge.live)
            bridge.records['threads'].clear()
            bridge.live.clear()
            def replace_during_resume(_backend, thread_id):
                nested.rename(valid / 'previous')
                nested.mkdir()
                return {'thread': {'id': thread_id, 'cwd': str(nested)}}
            bridge._resume_history = replace_during_resume
            with self.assertRaises(PermissionError):
                bridge._adopt_record(ids[2])
            self.assertEqual(bridge.records['threads'], {})


if __name__ == '__main__':
    unittest.main()
