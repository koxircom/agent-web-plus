import sys
import tempfile
import threading
import unittest
import uuid
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.clients.codex.standalone import StandaloneBridge
from bridge.features.workspace.workspace import Workspace


class StandaloneWorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp(prefix="codex-standalone-ws-")
        self.ws_root = Path(self.temp_dir).resolve()
        self.workspaces = [
            {"key": "local|test", "name": "TestWS", "path": str(self.ws_root)}
        ]

    def test_create_chat_with_valid_scoped_cwd(self):
        sub = self.ws_root / "feature-a"
        sub.mkdir()

        calls = []

        class MockBackend:
            def start(self):
                pass

            def request(self, method, params, timeout=30):
                calls.append((method, params))
                if method == "thread/start":
                    return {"thread": {"id": str(uuid.uuid4()), "cwd": params["cwd"]}}
                if method == "thread/name/set":
                    return {"ok": True}
                return {}

        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.workspaces = [
            {"key": "local|test", "name": "TestWS", "path": self.ws_root}
        ]
        bridge.workspace_by_key = {"local|test": bridge.workspaces[0]}
        bridge.history_socket = None
        bridge.runtime = MockBackend()
        bridge.lock = threading.RLock()
        bridge.registry_lock = threading.RLock()
        bridge.records = {"creations": {}, "threads": {}}
        bridge.live = {}
        bridge.uploads = None
        bridge.save = lambda: None
        bridge.history_home = None
        bridge.store = SimpleNamespace(home=Path(self.temp_dir))
        bridge._validated_rollout_path = lambda p, h: None

        req_id = str(uuid.uuid4())
        res = bridge.create_chat("local|test", "测试新聊天", req_id, cwd=str(sub))
        self.assertTrue(res["opened"])
        self.assertEqual(res["cwd"], str(sub))

        start_calls = [c for c in calls if c[0] == "thread/start"]
        self.assertEqual(len(start_calls), 1)
        self.assertEqual(start_calls[0][1]["cwd"], str(sub))

    def test_create_chat_accepts_validated_managed_worktree_cwd(self):
        repo = self.ws_root / "repo"
        repo.mkdir()
        managed_root = self.ws_root.parent / (self.ws_root.name + "-managed")
        managed_root.mkdir()
        subprocess.run(["git", "-C", str(repo), "init", "--quiet"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "fixture@example.invalid"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "Fixture"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "--allow-empty", "-m", "fixture", "--quiet"], check=True)
        worktree = managed_root / "managed-feature"
        subprocess.run(["git", "-C", str(repo), "worktree", "add", "--detach", str(worktree)], check=True)
        calls = []

        class MockBackend:
            process = SimpleNamespace(poll=lambda: None)

            def start(self):
                pass

            def request(self, method, params, timeout=30):
                calls.append((method, params))
                if method == "thread/start":
                    return {"thread": {"id": str(uuid.uuid4()), "cwd": params["cwd"]}}
                if method == "thread/name/set":
                    return {"ok": True}
                return {}

        bridge = StandaloneBridge.__new__(StandaloneBridge)
        workspace = {"key": "local|test", "name": "TestWS", "path": self.ws_root}
        bridge.workspaces = [workspace]
        bridge.workspace_by_key = {workspace["key"]: workspace}
        bridge.history = SimpleNamespace(managed_worktree_root=managed_root)
        bridge.history_socket = None
        bridge.runtime = MockBackend()
        bridge.lock = threading.RLock()
        bridge.registry_lock = threading.RLock()
        bridge.records = {"creations": {}, "threads": {}}
        bridge.live = {}
        bridge.uploads = None
        bridge.catalog_reader = None
        bridge.save = lambda: None
        bridge.history_home = None
        bridge.store = SimpleNamespace(home=Path(self.temp_dir))
        bridge._validated_rollout_path = lambda _path, _home: None
        bridge._start_queue = lambda _chat: None

        validated = bridge.validate_cwd(str(worktree))
        self.assertEqual(validated["projectKey"], workspace["key"])
        result = bridge.create_chat(workspace["key"], "托管工作树会话", str(uuid.uuid4()), cwd=validated["cwd"])
        self.assertTrue(result["opened"])
        self.assertEqual(result["cwd"], str(worktree))
        starts = [params for method, params in calls if method == "thread/start"]
        self.assertEqual(len(starts), 1)
        self.assertEqual(starts[0]["cwd"], str(worktree))

    def _assert_managed_worktree_swap_during_start_is_rejected(self, swap_kind):
        project = self.ws_root / f"project-{swap_kind}"
        project.mkdir()
        repo = project / "repo"
        repo.mkdir()
        managed_root = self.ws_root.parent / f"{self.ws_root.name}-managed-{swap_kind}"
        managed_root.mkdir()
        subprocess.run(["git", "-C", str(repo), "init", "--quiet"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "fixture@example.invalid"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "Fixture"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "--allow-empty", "-m", "fixture", "--quiet"], check=True)
        worktree = managed_root / "managed-feature"
        subprocess.run(["git", "-C", str(repo), "worktree", "add", "--detach", str(worktree)], check=True)
        outside = project / "outside"
        outside.mkdir()
        moved = managed_root / "original-worktree"
        original_identity = (worktree.stat().st_dev, worktree.stat().st_ino)
        start_entered, release_start = threading.Event(), threading.Event()
        starts, runtime_cwds = [], []

        class MockBackend:
            shared = True
            process = SimpleNamespace(poll=lambda: None)

            def start(self):
                pass

            def request(self, method, params, timeout=30):
                if method == "thread/start":
                    starts.append(dict(params))
                    start_entered.set()
                    if not release_start.wait(5):
                        raise TimeoutError("thread/start path replacement barrier was not released")
                    resolved = Path(params["cwd"]).resolve(strict=True)
                    info = resolved.stat()
                    runtime_cwds.append((resolved, (info.st_dev, info.st_ino)))
                    return {"thread": {"id": "01901234-5678-7000-8000-000000000021",
                                        "cwd": str(resolved), "turns": [],
                                        "status": {"type": "idle"}}}
                if method == "thread/name/set":
                    return {"ok": True}
                return {}

        backend = MockBackend()
        workspace = {"key": "local|test", "name": "TestWS", "path": project}
        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.workspaces = [workspace]
        bridge.workspace_by_key = {workspace["key"]: workspace}
        bridge.history = SimpleNamespace(managed_worktree_root=managed_root)
        bridge.history_socket = None
        bridge.runtime = backend
        bridge.lock = threading.RLock()
        bridge.registry_lock = threading.RLock()
        bridge.records = {"creations": {}, "threads": {}}
        bridge.live = {}
        bridge.uploads = None
        bridge.catalog_reader = None
        bridge.save = lambda: None
        bridge.history_home = None
        bridge.store = SimpleNamespace(home=project)
        bridge._validated_rollout_path = lambda _path, _home: None
        bridge._start_queue = lambda _chat: None
        request_id = str(uuid.uuid4())
        results, errors = [], []

        def create():
            try:
                results.append(bridge.create_chat(workspace["key"], "竞态会话", request_id, cwd=str(worktree)))
            except Exception as error:
                errors.append(error)

        worker = threading.Thread(target=create)
        worker.start()
        try:
            self.assertTrue(start_entered.wait(5), "thread/start did not reach its barrier")
            worktree.rename(moved)
            if swap_kind == "symlink":
                worktree.symlink_to(outside, target_is_directory=True)
            else:
                worktree.mkdir()
        finally:
            release_start.set()
            worker.join(10)

        self.assertFalse(worker.is_alive(), "create_chat remained blocked after thread/start returned")
        self.assertEqual(len(starts), 1)
        self.assertEqual(starts[0]["cwd"], str(worktree))
        self.assertEqual(len(runtime_cwds), 1)
        resolved_runtime_cwd, runtime_identity = runtime_cwds[0]
        expected_runtime_cwd = outside.resolve() if swap_kind == "symlink" else worktree.resolve()
        self.assertEqual(resolved_runtime_cwd, expected_runtime_cwd)
        self.assertNotEqual(runtime_identity, original_identity,
                            "the fake runtime must observe the replacement directory identity")

        # Restore the registered path before retrying the durable request ID.
        if swap_kind == "symlink":
            worktree.unlink()
        else:
            worktree.rename(managed_root / "replacement-worktree")
        moved.rename(worktree)

        self.assertEqual(
            len(errors), 1,
            f"create_chat published {results!r} after runtime resolved {resolved_runtime_cwd} "
            f"with identity {runtime_identity}; authorized identity was {original_identity}",
        )
        self.assertIsInstance(errors[0], PermissionError)
        self.assertEqual(bridge.live, {})
        self.assertNotIn("01901234-5678-7000-8000-000000000021", bridge.records["threads"])
        self.assertNotIn("id", bridge.records["creations"][request_id])
        with self.assertRaisesRegex(ValueError, "上次创建结果未确认"):
            bridge.create_chat(workspace["key"], "竞态会话", request_id, cwd=str(worktree))
        self.assertEqual(len(starts), 1, "uncertain native creation must never be sent twice")

    def test_create_chat_rejects_managed_directory_replaced_during_start(self):
        self._assert_managed_worktree_swap_during_start_is_rejected("directory")

    def test_create_chat_rejects_managed_worktree_symlink_escape_during_start(self):
        self._assert_managed_worktree_swap_during_start_is_rejected("symlink")

    def test_created_chat_refuses_send_after_managed_cwd_is_replaced(self):
        project = self.ws_root / "project-send"
        project.mkdir()
        repo = project / "repo"
        repo.mkdir()
        managed_root = self.ws_root.parent / f"{self.ws_root.name}-managed-send"
        managed_root.mkdir()
        subprocess.run(["git", "-C", str(repo), "init", "--quiet"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "fixture@example.invalid"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "Fixture"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "--allow-empty", "-m", "fixture", "--quiet"], check=True)
        worktree = managed_root / "managed-feature"
        subprocess.run(["git", "-C", str(repo), "worktree", "add", "--detach", str(worktree)], check=True)
        outside = project / "outside"
        outside.mkdir()
        calls = []

        class MockBackend:
            shared = True
            process = SimpleNamespace(poll=lambda: None)

            def start(self):
                pass

            def request(self, method, params, timeout=30):
                calls.append((method, params))
                if method == "thread/start":
                    return {"thread": {"id": "01901234-5678-7000-8000-000000000022",
                                        "cwd": params["cwd"], "turns": [],
                                        "status": {"type": "idle"}}}
                if method == "thread/resume":
                    return {"thread": {"id": params["threadId"], "cwd": str(worktree),
                                        "turns": [], "status": {"type": "idle"}}}
                return {"ok": True}

        backend = MockBackend()
        workspace = {"key": "local|test", "name": "TestWS", "path": project}
        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.workspaces = [workspace]
        bridge.workspace_by_key = {workspace["key"]: workspace}
        bridge.history = SimpleNamespace(managed_worktree_root=managed_root)
        bridge.history_socket = None
        bridge.runtime = backend
        bridge.lock = threading.RLock()
        bridge.registry_lock = threading.RLock()
        bridge.records = {"creations": {}, "threads": {}}
        bridge.live = {}
        bridge.uploads = None
        bridge.catalog_reader = None
        bridge.save = lambda: None
        bridge.history_home = None
        bridge.store = SimpleNamespace(home=project)
        bridge._validated_rollout_path = lambda _path, _home: None
        bridge._start_queue = lambda _chat: None

        session_id = "01901234-5678-7000-8000-000000000022"
        bridge.create_chat(workspace["key"], "发送边界", str(uuid.uuid4()), cwd=str(worktree))
        chat = bridge.live[session_id]
        expected_identity = bridge.records["threads"][session_id]["cwdIdentity"]
        worktree.rename(managed_root / "original-worktree")
        worktree.symlink_to(outside, target_is_directory=True)
        self.assertNotEqual((worktree.stat().st_dev, worktree.stat().st_ino),
                            (expected_identity["cwd"]["device"], expected_identity["cwd"]["inode"]))
        with self.assertRaisesRegex(PermissionError, "目录身份已变化"):
            bridge.send(session_id, "必须拒绝", str(uuid.uuid4()))
        self.assertIs(bridge.live[session_id], chat)
        self.assertEqual([method for method, _ in calls], ["thread/start", "thread/name/set"])

    def test_create_chat_idempotency_checks_cwd_and_legacy_records(self):
        sub1 = self.ws_root / "ws-sub1"
        sub1.mkdir()
        sub2 = self.ws_root / "ws-sub2"
        sub2.mkdir()

        calls = []

        class MockBackend:
            def start(self):
                pass

            def request(self, method, params, timeout=30):
                calls.append((method, params))
                if method == "thread/start":
                    return {"thread": {"id": str(uuid.uuid4()), "cwd": params["cwd"]}}
                if method == "thread/name/set":
                    return {"ok": True}
                return {}

        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.workspaces = [
            {"key": "local|test", "name": "TestWS", "path": self.ws_root}
        ]
        bridge.workspace_by_key = {"local|test": bridge.workspaces[0]}
        bridge.history_socket = None
        bridge.runtime = MockBackend()
        bridge.lock = threading.RLock()
        bridge.registry_lock = threading.RLock()
        bridge.records = {"creations": {}, "threads": {}}
        bridge.live = {}
        bridge.uploads = None
        bridge.save = lambda: None
        bridge.history_home = None
        bridge.store = SimpleNamespace(home=Path(self.temp_dir))
        bridge._validated_rollout_path = lambda p, h: None

        req_id = str(uuid.uuid4())
        # First creation succeeds
        res1 = bridge.create_chat("local|test", "会话A", req_id, cwd=str(sub1))
        thread_id = res1["id"]

        # Same requestId, same cwd and title -> idempotent return
        res2 = bridge.create_chat("local|test", "会话A", req_id, cwd=str(sub1))
        self.assertEqual(res2["id"], thread_id)

        # Same requestId, different cwd -> fails
        with self.assertRaises(ValueError) as ctx:
            bridge.create_chat("local|test", "会话A", req_id, cwd=str(sub2))
        self.assertIn("工作区", str(ctx.exception))

        # Test legacy creation record without 'cwd' field, inferring from thread entry
        legacy_req_id = str(uuid.uuid4())
        legacy_thread_id = str(uuid.uuid4())
        bridge.records["creations"][legacy_req_id] = {"title": "旧版会话", "id": legacy_thread_id}
        bridge.records["threads"][legacy_thread_id] = {"title": "旧版会话", "cwd": str(sub1)}

        # Legacy same cwd -> succeeds
        legacy_res = bridge.create_chat("local|test", "旧版会话", legacy_req_id, cwd=str(sub1))
        self.assertEqual(legacy_res["id"], legacy_thread_id)

        # Legacy different cwd -> fails
        with self.assertRaises(ValueError):
            bridge.create_chat("local|test", "旧版会话", legacy_req_id, cwd=str(sub2))

    def test_create_chat_with_escaped_cwd_rejected(self):
        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.workspaces = [
            {"key": "local|test", "name": "TestWS", "path": self.ws_root}
        ]
        bridge.workspace_by_key = {"local|test": bridge.workspaces[0]}
        req_id = str(uuid.uuid4())
        with self.assertRaises(PermissionError):
            bridge.create_chat(
                "local|test", "逃逸聊天", req_id, cwd=tempfile.gettempdir()
            )

    def test_workspace_info_returns_safe_high_precision_file_fingerprint(self):
        workspace = Workspace(self.ws_root)
        file_path = self.ws_root / "watched.txt"
        file_path.write_bytes(b"same-size-a")

        first = workspace.info(file_path.name)
        self.assertEqual(first["kind"], "file")
        self.assertEqual(first["size"], len(b"same-size-a"))
        self.assertEqual(first["sizeExact"], str(len(b"same-size-a")))
        self.assertTrue(first["dev"].isdigit())
        self.assertTrue(first["ino"].isdigit())
        self.assertRegex(first["mtimeNs"], r"^-?\d+$")
        self.assertRegex(first["ctimeNs"], r"^-?\d+$")

        file_path.write_bytes(b"same-size-b")
        os.utime(file_path, ns=(file_path.stat().st_atime_ns, int(first["mtimeNs"]) + 1_000_000_000))
        second = workspace.info(file_path.name)
        self.assertEqual(second["size"], first["size"])
        self.assertNotEqual(second["mtimeNs"], first["mtimeNs"])

        file_path.unlink()
        self.assertEqual(workspace.info(file_path.name)["kind"], "missing")
        file_path.write_bytes(b"same-size-c")
        os.utime(file_path, ns=(file_path.stat().st_atime_ns, int(second["mtimeNs"]) + 1_000_000_000))
        recreated = workspace.info(file_path.name)
        self.assertEqual(recreated["kind"], "file")
        self.assertNotEqual(recreated["mtimeNs"], second["mtimeNs"])

        outside = self.ws_root.parent / (self.ws_root.name + "-outside.txt")
        outside.write_text("outside", encoding="utf-8")
        link = self.ws_root / "linked.txt"
        try:
            link.symlink_to(outside)
            with self.assertRaises(OSError):
                workspace.info(link.name)
        finally:
            outside.unlink(missing_ok=True)
            link.unlink(missing_ok=True)
        with self.assertRaises(PermissionError):
            workspace.info("../outside.txt")

    def test_http_api_whitelist_enforcement(self):
        from bridge.api.httpd import Handler

        class MockServer:
            def __init__(self, bridge_obj):
                self.bridge = bridge_obj
                self.auth = SimpleNamespace(config={"mode": "none"}, permitted=lambda ip: True)
                self.notifications = None
                self.mobile_updates = None

        class DummyBridge:
            standalone = True
            def worktree_info(self, cwd): return {"isGit": True, "cwd": cwd}
            def create_worktree(self, cwd, branch): return {"path": cwd, "branch": branch}
            def browse_directories(self, path): return {"path": path or ""}
            def validate_cwd(self, cwd): return {"cwd": cwd}
            def create_chat(self, project, title, req_id, cwd=None): return {"id": req_id}

        bridge = DummyBridge()
        server = MockServer(bridge)

        def make_handler(req_path, write_mode):
            h = Handler.__new__(Handler)
            h.server = server
            h.write = write_mode
            h.path = req_path
            h.headers = {}
            h.client = lambda: {"ip": "127.0.0.1"}
            h.check_request = lambda write: None
            h.authorized = lambda write: True
            h.outputs = []
            h.output = lambda status, body: h.outputs.append((status, body))
            return h

        # 1. /api/projects/worktrees GET with extra query params fails
        h = make_handler("/api/projects/worktrees?cwd=/path&illegal=1", write_mode=False)
        h.handle_method(write=False)
        self.assertEqual(h.outputs[0][0], 400)

        # 2. /api/projects/worktrees GET with valid query succeeds
        h = make_handler("/api/projects/worktrees?cwd=/path", write_mode=False)
        h.handle_method(write=False)
        self.assertEqual(h.outputs[0][0], 200)

        # 3. /api/projects/worktrees POST with extra query fails
        h = make_handler("/api/projects/worktrees?extra=1", write_mode=True)
        h.read_json = lambda: {"cwd": "/path", "branch": "br"}
        h.handle_method(write=True)
        self.assertEqual(h.outputs[0][0], 400)

        # 4. /api/projects/browse POST returns 405
        h = make_handler("/api/projects/browse", write_mode=True)
        h.handle_method(write=True)
        self.assertEqual(h.outputs[0][0], 405)

        # 5. /api/projects/resolve GET returns 405
        h = make_handler("/api/projects/resolve", write_mode=False)
        h.handle_method(write=False)
        self.assertEqual(h.outputs[0][0], 405)

        # 6. Non-standalone bridge create_chat doesn't pass cwd
        non_standalone_bridge = SimpleNamespace(
            standalone=False,
            create_chat=lambda project, title, req_id: {"id": req_id, "legacy": True}
        )
        server.bridge = non_standalone_bridge
        h = make_handler("/api/sessions", write_mode=True)
        h.read_json = lambda: {"project": "p", "title": "t", "id": "1", "cwd": "/some/cwd"}
        h.handle_method(write=True)
        self.assertEqual(h.outputs[0][0], 200)
        self.assertTrue(h.outputs[0][1].get("legacy"))


    def test_create_chat_rejects_intermediate_symlink_and_archives_orphan_thread(self):
        project = self.ws_root / "project-inter"
        project.mkdir()
        repo = project / "repo"
        repo.mkdir()
        managed_root = self.ws_root.parent / f"{self.ws_root.name}-managed-inter"
        managed_root.mkdir()
        subprocess.run(["git", "-C", str(repo), "init", "--quiet"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "fixture@example.invalid"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "Fixture"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "--allow-empty", "-m", "fixture", "--quiet"], check=True)
        parent = managed_root / "team-a"
        parent.mkdir()
        worktree = parent / "managed-feature"
        subprocess.run(["git", "-C", str(repo), "worktree", "add", "--detach", str(worktree)], check=True)
        outside = project / "outside"
        outside.mkdir()
        moved_parent = managed_root / "moved-team-a"
        start_entered, release_start = threading.Event(), threading.Event()
        calls = []

        class MockBackend:
            shared = True
            process = SimpleNamespace(poll=lambda: None)
            def start(self): pass
            def request(self, method, params, timeout=30):
                calls.append((method, dict(params)))
                if method == "thread/start":
                    start_entered.set()
                    if not release_start.wait(5):
                        raise TimeoutError("barrier timeout")
                    return {"thread": {"id": "01901234-5678-7000-8000-000000000031",
                                        "cwd": str(worktree), "turns": [], "status": {"type": "idle"}}}
                return {"ok": True}

        workspace = {"key": "local|test", "name": "TestWS", "path": project}
        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.workspaces = [workspace]
        bridge.workspace_by_key = {workspace["key"]: workspace}
        bridge.history = SimpleNamespace(managed_worktree_root=managed_root)
        bridge.history_socket = None
        bridge.runtime = MockBackend()
        bridge.lock = threading.RLock()
        bridge.registry_lock = threading.RLock()
        bridge.records = {"creations": {}, "threads": {}}
        bridge.live = {}
        bridge.uploads = None
        bridge.catalog_reader = None
        bridge.save = lambda: None
        bridge.history_home = None
        bridge.store = SimpleNamespace(home=project)
        bridge._validated_rollout_path = lambda _path, _home: None
        bridge._start_queue = lambda _chat: None

        errors = []
        def run_create():
            try:
                bridge.create_chat(workspace["key"], "中间符号链接测试", str(uuid.uuid4()), cwd=str(worktree))
            except Exception as err:
                errors.append(err)

        worker = threading.Thread(target=run_create)
        worker.start()
        try:
            self.assertTrue(start_entered.wait(5))
            parent.rename(moved_parent)
            (outside / "managed-feature").mkdir()
            parent.symlink_to(outside, target_is_directory=True)
        finally:
            release_start.set()
            worker.join(10)

        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], PermissionError)
        self.assertEqual(bridge.live, {})
        self.assertNotIn("01901234-5678-7000-8000-000000000031", bridge.records["threads"])
        self.assertIn(("thread/archive", {"threadId": "01901234-5678-7000-8000-000000000031"}), calls)

    def test_missing_cwd_identity_and_unregistered_codex_dir_rejected(self):
        from bridge.clients.codex.standalone import Chat
        project = self.ws_root / "project-missing-id"
        project.mkdir()
        codex_home = self.ws_root.parent / f"{self.ws_root.name}-codex-home"
        unregistered = codex_home / "unregistered-dir"
        unregistered.mkdir(parents=True)
        managed_root = codex_home / "worktrees"
        managed_root.mkdir()

        workspace = {"key": "local|test", "name": "TestWS", "path": project}
        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.workspaces = [workspace]
        bridge.workspace_by_key = {workspace["key"]: workspace}
        bridge.history = SimpleNamespace(managed_worktree_root=managed_root)
        bridge.history_socket = None
        bridge.lock = threading.RLock()
        bridge.registry_lock = threading.RLock()
        bridge.records = {"creations": {}, "threads": {}}
        bridge.live = {}

        with self.assertRaises(PermissionError):
            bridge.validate_cwd(str(unregistered))
        with self.assertRaises(PermissionError):
            bridge.worktree_info(str(unregistered))
        with self.assertRaises(PermissionError):
            bridge.create_chat(workspace["key"], "未授权目录", str(uuid.uuid4()), cwd=str(unregistered))

        chat = object.__new__(Chat)
        chat.id = "01901234-5678-7000-8000-000000000032"
        chat.bridge = bridge
        chat.shared = False
        chat.cwd_identity = None
        chat.state = {"cwd": str(unregistered)}
        with self.assertRaises(PermissionError):
            chat.require_current_shared_owner()

if __name__ == "__main__":
    unittest.main()
