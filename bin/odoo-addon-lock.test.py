#!/usr/bin/env python3
"""Integration tests for odoo-addon-lock.py CLI tool.

Validates fail-closed cooperative locking semantics in dry-run isolated state:
1. Atomic lock acquisition and JSON metadata output (token, generation, instance)
2. Status querying for locked and unlocked resources
3. Lock exclusivity: second session acquire fails/queues
4. Fail-closed release rejections:
   - Non-owner session rejection
   - Token mismatch rejection
   - Generation mismatch rejection
   - Missing token/generation rejection for non-legacy locks
   - Cross-instance release rejection
5. Authorized release with exact session + instance + token + generation
6. Resource name validation and rejection of path traversal attempts
"""

import datetime
import importlib.util
import json
import os
import signal
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import urllib.error
import urllib.request
from pathlib import Path

CLI_PATH = Path(__file__).resolve().parent / "odoo-addon-lock.py"


class TestOdooAddonLockCLI(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="odoo-lock-test-")
        self.state_root = Path(self.temp_dir.name) / "locks"
        self.state_root.mkdir(parents=True, exist_ok=True)
        self.env = os.environ.copy()
        # Ensure LAN config does not interfere with local state-root tests
        self.env.pop("ODOO_LAN_CONFIG_FILE", None)
        self.env.pop("ODOO_ADDON_LOCKS_DIR", None)
        self.env["PI_CODING_AGENT_DIR"] = str(self.temp_dir.name)

    def tearDown(self):
        self.temp_dir.cleanup()

    def run_cli(self, args, session_id=None, instance_id=None, expect_code=None):
        cmd = [sys.executable, str(CLI_PATH), "--state-root", str(self.state_root)]
        if session_id:
            cmd.extend(["--session", session_id])
        if instance_id:
            cmd.extend(["--instance-id", instance_id])
        cmd.extend(args)

        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            env=self.env,
            timeout=10,
        )
        if expect_code is not None:
            self.assertEqual(
                proc.returncode,
                expect_code,
                f"Command {cmd} returned {proc.returncode}, expected {expect_code}.\nStderr: {proc.stderr}\nStdout: {proc.stdout}",
            )
        return proc

    def test_01_acquire_and_status_success(self):
        # 1. Acquire lock
        res = self.run_cli(
            [
                "acquire", "addon_alpha",
                "--title", "Task Alpha",
                "--json",
            ],
            session_id="session_alpha_1",
            instance_id="synology:30141",
            expect_code=0,
        )
        data = json.loads(res.stdout)
        self.assertTrue(data.get("success"), f"Expected success: {data}")
        self.assertIn("acquired successfully", data.get("message", "").lower())
        meta = data.get("metadata") or {}
        self.assertEqual(meta.get("session_id"), "session_alpha_1")
        self.assertEqual(meta.get("instance_id"), "synology:30141")
        self.assertTrue(meta.get("token"), "Metadata must contain lock token")
        self.assertEqual(meta.get("generation"), 1)

        # 2. Status check reflects held lock
        status_res = self.run_cli(["status", "addon_alpha", "--json"], expect_code=0)
        status_data = json.loads(status_res.stdout)
        self.assertTrue(status_data.get("locked"))
        status_meta = status_data.get("metadata") or {}
        self.assertEqual(status_meta.get("session_id"), "session_alpha_1")
        self.assertEqual(status_meta.get("instance_id"), "synology:30141")
        self.assertEqual(status_meta.get("token"), meta.get("token"))
        self.assertEqual(status_meta.get("generation"), 1)

    def test_02_lock_exclusivity(self):
        # First session acquires
        self.run_cli(
            ["acquire", "addon_beta", "--json"],
            session_id="session_holder",
            expect_code=0,
        )

        # Second session attempts acquire -> must be refused / non-zero
        conflict_res = self.run_cli(
            ["acquire", "addon_beta", "--json"],
            session_id="session_intruder",
        )
        self.assertNotEqual(
            conflict_res.returncode,
            0,
            "Second session acquire must fail closed when lock is already held",
        )
        data = json.loads(conflict_res.stdout)
        self.assertFalse(data.get("success"))

    def test_03_release_fail_closed_checks(self):
        # Setup: Acquire lock
        acq_res = self.run_cli(
            [
                "acquire", "addon_gamma",
                "--json",
            ],
            session_id="session_owner",
            instance_id="synology:30141",
            expect_code=0,
        )
        meta = json.loads(acq_res.stdout)["metadata"]
        valid_token = meta["token"]
        valid_gen = str(meta["generation"])

        # 1. Non-owner session rejection
        res_non_owner = self.run_cli(
            [
                "release", "addon_gamma",
                "--token", valid_token,
                "--generation", valid_gen,
                "--json",
            ],
            session_id="session_wrong_owner",
            instance_id="synology:30141",
            expect_code=1,
        )
        data_non_owner = json.loads(res_non_owner.stdout)
        self.assertFalse(data_non_owner.get("success"))
        self.assertIn("session_owner", data_non_owner.get("message", ""))

        # 2. Token mismatch rejection
        res_bad_token = self.run_cli(
            [
                "release", "addon_gamma",
                "--token", "invalid-token-123456",
                "--generation", valid_gen,
                "--json",
            ],
            session_id="session_owner",
            instance_id="synology:30141",
            expect_code=1,
        )
        data_bad_token = json.loads(res_bad_token.stdout)
        self.assertFalse(data_bad_token.get("success"))
        self.assertIn("token mismatch", data_bad_token.get("message", "").lower())

        # 3. Generation mismatch rejection
        res_bad_gen = self.run_cli(
            [
                "release", "addon_gamma",
                "--token", valid_token,
                "--generation", "999",
                "--json",
            ],
            session_id="session_owner",
            instance_id="synology:30141",
            expect_code=1,
        )
        data_bad_gen = json.loads(res_bad_gen.stdout)
        self.assertFalse(data_bad_gen.get("success"))
        self.assertIn("generation mismatch", data_bad_gen.get("message", "").lower())

        # 4. Missing token or generation rejection
        res_missing_token = self.run_cli(
            [
                "release", "addon_gamma",
                "--generation", valid_gen,
                "--json",
            ],
            session_id="session_owner",
            instance_id="synology:30141",
            expect_code=1,
        )
        data_missing_token = json.loads(res_missing_token.stdout)
        self.assertFalse(data_missing_token.get("success"))
        self.assertIn("token is required", data_missing_token.get("message", "").lower())

        res_missing_gen = self.run_cli(
            [
                "release", "addon_gamma",
                "--token", valid_token,
                "--json",
            ],
            session_id="session_owner",
            instance_id="synology:30141",
            expect_code=1,
        )
        data_missing_gen = json.loads(res_missing_gen.stdout)
        self.assertFalse(data_missing_gen.get("success"))
        self.assertIn("generation is required", data_missing_gen.get("message", "").lower())

        # 5. Cross-instance release rejection
        res_foreign_instance = self.run_cli(
            [
                "release", "addon_gamma",
                "--token", valid_token,
                "--generation", valid_gen,
                "--json",
            ],
            session_id="session_owner",
            instance_id="synology:30142",
            expect_code=1,
        )
        data_foreign = json.loads(res_foreign_instance.stdout)
        self.assertFalse(data_foreign.get("success"))
        self.assertIn("synology:30141", data_foreign.get("message", ""))

    def test_04_authorized_release_success(self):
        # Acquire
        acq_res = self.run_cli(
            [
                "acquire", "addon_delta",
                "--json",
            ],
            session_id="session_valid",
            instance_id="synology:30141",
            expect_code=0,
        )
        meta = json.loads(acq_res.stdout)["metadata"]

        # Valid release
        rel_res = self.run_cli(
            [
                "release", "addon_delta",
                "--token", meta["token"],
                "--generation", str(meta["generation"]),
                "--json",
            ],
            session_id="session_valid",
            instance_id="synology:30141",
            expect_code=0,
        )
        rel_data = json.loads(rel_res.stdout)
        self.assertTrue(rel_data.get("success"))

        # Verify status is now unlocked
        status_res = self.run_cli(["status", "addon_delta", "--json"], expect_code=0)
        status_data = json.loads(status_res.stdout)
        self.assertFalse(status_data.get("locked"))

    def test_05_invalid_resource_names_rejected(self):
        invalid_resources = [
            "../escape",
            "foo/bar",
            "foo\\bar",
            "bad space",
            "-invalid_start",
            "_invalid_start",
        ]
        for bad_res in invalid_resources:
            proc = self.run_cli(
                ["acquire", bad_res, "--json"],
                session_id="session_test",
            )
            self.assertNotEqual(
                proc.returncode,
                0,
                f"Resource name '{bad_res}' must be rejected with non-zero exit code",
            )




def _load_lock_module():
    spec = importlib.util.spec_from_file_location("odoo_addon_lock_mod", str(CLI_PATH))
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


class TestOdooAddonLockLeaseAndHttp(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="odoo-lease-http-")
        self.root = Path(self.temp_dir.name)
        self.state_root = self.root / "locks"
        self.state_root.mkdir(parents=True, exist_ok=True)
        self.env = os.environ.copy()
        self.env.pop("ODOO_LAN_CONFIG_FILE", None)
        self.env.pop("ODOO_ADDON_LOCKS_DIR", None)
        self.env["PI_CODING_AGENT_DIR"] = str(self.root)
        self.mod = _load_lock_module()
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_01_lease_fields_reap_expired_held_and_handoff_promotion(self):
        mgr = self.mod.AddonLockManager(
            state_root=self.state_root,
            instance_id="synology:30141",
            instance_label="群晖30141",
        )
        # 1. Acquire with custom ttl_sec=5 (clamped to MIN_LEASE_TTL_SEC) and auto_release_on_idle=True
        st, _, meta = mgr.acquire(
            resource="kx_lease_mod",
            session_id="sess-owner-1",
            title="持有者1",
            ttl_sec=2,  # clamps to MIN_LEASE_TTL_SEC=5
            auto_release_on_idle=True,
        )
        self.assertEqual(st, "acquired")
        self.assertEqual(meta["ttl_sec"], self.mod.MIN_LEASE_TTL_SEC)
        self.assertTrue(meta["acquired_at"])
        self.assertTrue(meta["expires_at"])
        self.assertTrue(meta["last_heartbeat_at"])
        self.assertIs(meta["auto_release_on_idle"], True)

        # 2. Second session queues
        st2, _, q_entry = mgr.acquire(
            resource="kx_lease_mod",
            session_id="sess-waiter-2",
            title="等待者2",
            instance_id="haier:30142",
            instance_label="海尔30142",
            resume_task="接力继续测试",
            auto_release_on_idle=False,
        )
        self.assertEqual(st2, "queued")
        rev_before = mgr._get_revision()

        # 3. Expire the held lock on disk and trigger snapshot (runs _reap_expired_locked at _transaction entry)
        meta_file = self.state_root / "kx_lease_mod.lock" / "metadata.json"
        meta_disk = json.loads(meta_file.read_text(encoding="utf-8"))
        meta_disk["expires_at"] = "2020-01-01T00:00:00+00:00"
        meta_file.write_text(json.dumps(meta_disk), encoding="utf-8")

        snap = mgr.get_snapshot()
        self.assertGreater(snap["revision"], rev_before)
        self.assertEqual(len(snap["resources"]), 1)
        res_entry = snap["resources"][0]
        self.assertEqual(res_entry["status"], "handoff")
        self.assertEqual(res_entry["handoff"]["sessionId"], "sess-waiter-2")
        self.assertEqual(res_entry["handoff"]["instanceId"], "haier:30142")
        self.assertTrue(res_entry["handoff"].get("expiresAt"))
        self.assertIs(res_entry["handoff"].get("autoReleaseOnIdle"), False)

        # 4. Also queue a third waiter, then expire the handoff -> promotes third waiter!
        st3, _, _ = mgr.acquire(
            resource="kx_lease_mod",
            session_id="sess-waiter-3",
            title="等待者3",
            instance_id="synology:30141",
            instance_label="群晖30141",
            resume_task="第三顺位接力",
        )
        self.assertEqual(st3, "queued")

        h_file = self.state_root / "kx_lease_mod.lock" / "handoff.json"
        h_disk = json.loads(h_file.read_text(encoding="utf-8"))
        h_disk["expires_at"] = "2020-01-01T00:00:00+00:00"
        h_file.write_text(json.dumps(h_disk), encoding="utf-8")

        snap2 = mgr.get_snapshot()
        self.assertEqual(snap2["resources"][0]["status"], "handoff")
        self.assertEqual(snap2["resources"][0]["handoff"]["sessionId"], "sess-waiter-3")

    def test_02_legacy_metadata_without_expires_at_not_reaped(self):
        lock_dir = self.state_root / "kx_legacy.lock"
        lock_dir.mkdir(parents=True, exist_ok=True)
        (lock_dir / "metadata.json").write_text(
            json.dumps({"session_id": "legacy-sess", "title": "旧锁"}),
            encoding="utf-8",
        )
        mgr = self.mod.AddonLockManager(state_root=self.state_root)
        snap = mgr.get_snapshot()
        self.assertEqual(len(snap["resources"]), 1)
        self.assertEqual(snap["resources"][0]["status"], "held")
        self.assertTrue(snap["resources"][0]["owner"]["legacy"])

    def test_03_renew_release_by_session_and_force_release(self):
        mgr = self.mod.AddonLockManager(
            state_root=self.state_root,
            instance_id="synology:30141",
            instance_label="群晖30141",
        )
        _, _, m1 = mgr.acquire("addon_a", "sess-1", ttl_sec=60, auto_release_on_idle=True)
        _, _, m2 = mgr.acquire("addon_b", "sess-1", ttl_sec=60, auto_release_on_idle=False)

        # Wrong token / generation / session rejected on renew
        ok_bad_tok, _, _ = mgr.renew("addon_a", "sess-1", token="wrong")
        self.assertFalse(ok_bad_tok)
        ok_bad_gen, _, _ = mgr.renew("addon_a", "sess-1", generation=999)
        self.assertFalse(ok_bad_gen)
        ok_bad_sid, _, _ = mgr.renew("addon_a", "other-sess")
        self.assertFalse(ok_bad_sid)

        # Valid renew without token updates heartbeat & extends expires_at
        old_exp = m1["expires_at"]
        ok_ren, _, m1_new = mgr.renew("addon_a", "sess-1", ttl_sec=120)
        self.assertTrue(ok_ren)
        self.assertEqual(m1_new["ttl_sec"], 120)
        self.assertNotEqual(m1_new["expires_at"], old_exp)

        # release_by_session with only_if_auto_release=True frees addon_a but keeps addon_b
        ok_rel, _, rel_info = mgr.release_by_session("sess-1", only_if_auto_release=True)
        self.assertTrue(ok_rel)
        self.assertEqual(rel_info["released"], ["addon_a"])
        self.assertEqual(rel_info["skipped"], ["addon_b"])

        # Queue another waiter on addon_b, then force_release addon_b
        st_q, _, _ = mgr.acquire(
            "addon_b",
            "sess-2",
            instance_id="haier:30142",
            instance_label="海尔30142",
            resume_task="管理员解锁后接力",
        )
        self.assertEqual(st_q, "queued")
        gen_before = mgr._get_generation()
        rev_before = mgr._get_revision()

        ok_force, force_msg, handoff_next = mgr.force_release(
            "addon_b",
            actor={"sessionName": "admin-ui"},
            reason="管理员清理卡住锁",
        )
        self.assertTrue(ok_force)
        self.assertIn("管理员清理卡住锁", force_msg)
        self.assertIsNotNone(handoff_next)
        self.assertEqual(handoff_next["session_id"], "sess-2")
        self.assertGreater(mgr._get_generation(), gen_before)
        self.assertGreater(mgr._get_revision(), rev_before)

    def test_04_load_lan_config_http_and_shared_dir(self):
        cfg_file = self.root / "lan.json"
        # HTTP transport without ssh
        cfg_file.write_text(
            json.dumps({
                "version": 1,
                "enabled": True,
                "instanceId": "haier:30142",
                "instanceLabel": "海尔30142",
                "role": "client",
                "transport": "http",
                "http": {"url": "http://10.0.0.2:19325", "token": "secret-123"},
            }),
            encoding="utf-8",
        )
        loaded = self.mod.load_lan_config(str(cfg_file))
        self.assertEqual(loaded["transport"], "http")

        # Invalid http.url rejected
        cfg_file.write_text(
            json.dumps({
                "version": 1,
                "enabled": True,
                "instanceId": "haier:30142",
                "instanceLabel": "海尔30142",
                "role": "client",
                "transport": "http",
                "http": {"url": "ftp://10.0.0.2:19325"},
            }),
            encoding="utf-8",
        )
        with self.assertRaises(ValueError):
            self.mod.load_lan_config(str(cfg_file))

        # shared-dir transport without ssh
        cfg_file.write_text(
            json.dumps({
                "version": 1,
                "enabled": True,
                "instanceId": "synology:30142",
                "instanceLabel": "群晖30142",
                "role": "client",
                "transport": "shared-dir",
                "sharedStateRoot": str(self.state_root),
                "authorityScript": str(CLI_PATH),
            }),
            encoding="utf-8",
        )
        loaded_sd = self.mod.load_lan_config(str(cfg_file))
        self.assertEqual(loaded_sd["transport"], "shared-dir")

        # Relative sharedStateRoot rejected
        cfg_file.write_text(
            json.dumps({
                "version": 1,
                "enabled": True,
                "instanceId": "synology:30142",
                "instanceLabel": "群晖30142",
                "role": "client",
                "transport": "shared-dir",
                "sharedStateRoot": "relative/path",
                "authorityScript": str(CLI_PATH),
            }),
            encoding="utf-8",
        )
        with self.assertRaises(ValueError):
            self.mod.load_lan_config(str(cfg_file))

    def test_05_serve_http_subprocess_bearer_auth_and_commands(self):
        token_file = self.root / "http.token"
        token_file.write_text("top-secret-bearer-token\n", encoding="utf-8")

        proc = subprocess.Popen(
            [
                sys.executable,
                str(CLI_PATH),
                "--state-root",
                str(self.state_root),
                "--instance-id",
                "synology:30141",
                "--instance-label",
                "群晖30141",
                "serve-http",
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--token-file",
                str(token_file),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=self.env,
        )
        try:
            ready_line = proc.stdout.readline()
            if not ready_line:
                self.fail(f"serve-http failed to start: {proc.stderr.read()}")
            ready = json.loads(ready_line)
            port = ready["port"]
            self.assertIsInstance(port, int)
            self.assertGreater(port, 0)
            base_url = f"http://127.0.0.1:{port}"

            # 1. GET /health
            with self.opener.open(f"{base_url}/health", timeout=3) as r:
                self.assertEqual(r.status, 200)
                health = json.loads(r.read().decode("utf-8"))
                self.assertTrue(health["ok"])

            # 2. Missing / wrong Bearer token -> 401
            with self.assertRaises(urllib.error.HTTPError) as ctx_no_auth:
                self.opener.open(f"{base_url}/snapshot", timeout=3)
            self.assertEqual(ctx_no_auth.exception.code, 401)

            bad_req = urllib.request.Request(
                f"{base_url}/command",
                data=json.dumps({"action": "status"}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": "Bearer wrong-token",
                },
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx_bad_auth:
                self.opener.open(bad_req, timeout=3)
            self.assertEqual(ctx_bad_auth.exception.code, 401)

            # 3. Valid Bearer token: acquire, renew, force_release
            auth_headers = {
                "Content-Type": "application/json",
                "Authorization": "Bearer top-secret-bearer-token",
            }
            acq_req = urllib.request.Request(
                f"{base_url}/command",
                data=json.dumps({
                    "action": "acquire",
                    "resource": "kx_http_addon",
                    "instanceId": "haier:30142",
                    "instanceLabel": "海尔30142",
                    "leaseTtlMs": 30000,
                    "actor": {"sessionId": "http-sess-1", "sessionName": "HTTP测试"},
                }).encode("utf-8"),
                headers=auth_headers,
                method="POST",
            )
            with self.opener.open(acq_req, timeout=3) as r:
                self.assertEqual(r.status, 200)
                acq_res = json.loads(r.read().decode("utf-8"))["result"]
                self.assertEqual(acq_res["status"], "acquired")
                self.assertEqual(
                    acq_res["snapshot"]["resources"][0]["owner"]["instanceId"],
                    "haier:30142",
                )

            # Snapshot endpoint reflects held lock
            snap_req = urllib.request.Request(
                f"{base_url}/snapshot",
                headers={"Authorization": "Bearer top-secret-bearer-token"},
                method="GET",
            )
            with self.opener.open(snap_req, timeout=3) as r:
                snap = json.loads(r.read().decode("utf-8"))
                self.assertEqual(snap["resources"][0]["owner"]["sessionId"], "http-sess-1")

            # Oversized body > FRAME_LIMIT_BYTES -> 413
            oversized = b"{" + b" " * (self.mod.FRAME_LIMIT_BYTES + 10) + b"}"
            big_req = urllib.request.Request(
                f"{base_url}/command",
                data=oversized,
                headers=auth_headers,
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx_big:
                self.opener.open(big_req, timeout=3)
            self.assertEqual(ctx_big.exception.code, 413)

            # Force release cleans lock
            force_req = urllib.request.Request(
                f"{base_url}/command",
                data=json.dumps({
                    "action": "force_release",
                    "resource": "kx_http_addon",
                    "reason": "HTTP集成测试清理",
                }).encode("utf-8"),
                headers=auth_headers,
                method="POST",
            )
            with self.opener.open(force_req, timeout=3) as r:
                force_res = json.loads(r.read().decode("utf-8"))["result"]
                self.assertEqual(force_res["snapshot"]["resources"], [])
        finally:
            proc.send_signal(signal.SIGTERM)
            rc = proc.wait(timeout=5)
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()
            self.assertEqual(rc, 0)


class TestNonRootPermissionResilience(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = _load_lock_module()

    def test_01_resolve_session_title_survives_permission_error(self):
        with unittest.mock.patch.object(Path, "is_file", side_effect=PermissionError("denied")):
            with unittest.mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("PI_SESSION_FILE", None)
                title = self.mod.resolve_session_title("sess-perm-1")
                self.assertEqual(title, "未命名会话")

    def test_02_load_lan_config_implicit_permission_error_returns_none(self):
        with tempfile.TemporaryDirectory() as td:
            with unittest.mock.patch.dict(os.environ, {"PI_CODING_AGENT_DIR": td}, clear=False):
                os.environ.pop("ODOO_LAN_CONFIG_FILE", None)
                with unittest.mock.patch.object(Path, "read_text", side_effect=PermissionError("denied")):
                    self.assertIsNone(self.mod.load_lan_config())
                os.environ["ODOO_LAN_CONFIG_FILE"] = os.path.join(td, "explicit.json")
                try:
                    with unittest.mock.patch.object(Path, "read_text", side_effect=PermissionError("denied")):
                        with self.assertRaises(ValueError):
                            self.mod.load_lan_config()
                finally:
                    os.environ.pop("ODOO_LAN_CONFIG_FILE", None)


if __name__ == "__main__":
    unittest.main()
