import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bridge.clients.codex.runtime_control_client import RuntimeControlClient
from bridge.clients.codex.runtime_control_daemon import (
    RuntimeControlServer,
    RuntimeControlService,
)
from bridge.clients.codex.standalone import StandaloneBridge


class RuntimeUpgradeControlTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.home = self.root / "codex-home"
        self.home.mkdir(parents=True)
        self.exe = self.root / "bin" / "codex"
        self.exe.parent.mkdir(parents=True)
        self.exe.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        self.exe.chmod(0o755)
        self.sock_path = self.root / "ctrl" / "control.sock"
        self.updater = self.root / "codex-auto-update"
        self.updater.write_text("#!/bin/sh\necho '{\"state\":\"updated\"}'\n", encoding="utf-8")
        self.updater.chmod(0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def test_status_and_idle_upgrade_complete(self):
        service = RuntimeControlService(
            executable=str(self.exe),
            home=self.home,
            control_socket=str(self.home / "app-server-control" / "app-server-control.sock"),
            updater_executable=str(self.updater),
            state_directory=self.root / "state",
        )
        state = {"installed": "0.171.0", "running": "0.171.0"}

        def fake_updater():
            state["installed"] = "0.172.0"
            return True, "", {"state": "updated"}

        def fake_probe():
            return {"installed": state["installed"], "running": state["running"], "status": "running"}

        def fake_restart(peer):
            state["running"] = state["installed"]
            return True

        with patch.object(service, "_run_updater", side_effect=fake_updater), \
             patch.object(service.runtime_updates, "probe", side_effect=fake_probe), \
             patch.object(service.runtime_updates, "activity", return_value={"busy": False, "message": "空闲", "peer": {"pid": 1, "started": "1"}}), \
             patch.object(service.runtime_updates, "restart", side_effect=fake_restart) as mock_restart:
            server = RuntimeControlServer(self.sock_path, service)
            server.start()
            try:
                client = RuntimeControlClient(self.sock_path)
                st = client.status()
                self.assertIsNotNone(st)
                self.assertEqual(st["codexCliCanUpgrade"], True)
                self.assertEqual(st["codexCliRunningVersion"], "0.171.0")

                trig = client.upgrade()
                self.assertEqual(trig["ok"], True)
                self.assertEqual(trig["accepted"], True)

                deadline = time.monotonic() + 5.0
                final_st = None
                while time.monotonic() < deadline:
                    cur = client.status()
                    if cur and cur.get("codexCliUpgradeState") in ("completed", "error", "waiting_for_idle"):
                        final_st = cur
                        break
                    time.sleep(0.05)
                self.assertIsNotNone(final_st)
                self.assertEqual(final_st["codexCliUpgradeState"], "completed")
                self.assertEqual(final_st["codexCliRunningVersion"], "0.172.0")
                mock_restart.assert_called_once()
            finally:
                server.stop()

    def test_busy_runtime_defers_to_waiting_for_idle_without_restart(self):
        service = RuntimeControlService(
            executable=str(self.exe),
            home=self.home,
            control_socket=str(self.home / "app-server-control" / "app-server-control.sock"),
            updater_executable=None,
            state_directory=self.root / "state",
        )
        with patch.object(service.runtime_updates, "probe", return_value={"installed": "0.172.0", "running": "0.171.0", "status": "running"}), \
             patch.object(service.runtime_updates, "activity", return_value={"busy": True, "message": "仍有原生任务正在执行或等待确认", "peer": {"pid": 1, "started": "1"}}), \
             patch.object(service.runtime_updates, "restart") as mock_restart:
            server = RuntimeControlServer(self.sock_path, service)
            server.start()
            try:
                client = RuntimeControlClient(self.sock_path)
                client.upgrade()
                deadline = time.monotonic() + 5.0
                final_st = None
                while time.monotonic() < deadline:
                    cur = client.status()
                    if cur and cur.get("codexCliUpgradeState") in ("completed", "error", "waiting_for_idle"):
                        final_st = cur
                        break
                    time.sleep(0.05)
                self.assertIsNotNone(final_st)
                self.assertEqual(final_st["codexCliUpgradeState"], "waiting_for_idle")
                self.assertIn("仍有原生任务", final_st["codexCliUpgradeMessage"])
                mock_restart.assert_not_called()
            finally:
                server.stop()

    def test_downgrade_is_blocked(self):
        service = RuntimeControlService(
            executable=str(self.exe),
            home=self.home,
            control_socket=str(self.home / "app-server-control" / "app-server-control.sock"),
            updater_executable=None,
            state_directory=self.root / "state",
        )
        with patch.object(service.runtime_updates, "probe", return_value={"installed": "0.170.0", "running": "0.172.0", "status": "running"}):
            server = RuntimeControlServer(self.sock_path, service)
            server.start()
            try:
                client = RuntimeControlClient(self.sock_path)
                client.upgrade()
                deadline = time.monotonic() + 5.0
                final_st = None
                while time.monotonic() < deadline:
                    cur = client.status()
                    if cur and cur.get("codexCliUpgradeState") in ("completed", "error", "waiting_for_idle"):
                        final_st = cur
                        break
                    time.sleep(0.05)
                self.assertIsNotNone(final_st)
                self.assertEqual(final_st["codexCliUpgradeState"], "error")
                self.assertIn("降级", final_st["codexCliUpgradeMessage"])
            finally:
                server.stop()

    def test_standalone_bridge_runtime_control_integration(self):
        ws = self.root / "work"
        ws.mkdir()
        b = StandaloneBridge(
            home=str(self.home),
            directory=str(self.root / "data"),
            root=str(ws),
            executable=str(self.exe),
        )
        try:
            with self.assertRaises(PermissionError):
                b.trigger_runtime_upgrade()

            b.runtime_control = SimpleNamespace(
                status=lambda: {
                    "ok": True,
                    "codexCliVersion": "0.172.0",
                    "codexCliInstalledVersion": "0.172.0",
                    "codexCliRunningVersion": "0.171.0",
                    "codexCliRuntimeStatus": "running",
                    "codexCliActivationState": "waiting_for_idle",
                    "codexCliActivationMessage": "等待空闲",
                    "codexCliCanUpgrade": True,
                    "codexCliUpgradeState": "idle",
                },
                upgrade=lambda: {
                    "ok": True,
                    "accepted": True,
                    "codexCliVersion": "0.172.0",
                    "codexCliInstalledVersion": "0.172.0",
                    "codexCliRunningVersion": "0.171.0",
                    "codexCliRuntimeStatus": "running",
                    "codexCliActivationState": "waiting_for_idle",
                    "codexCliActivationMessage": "等待空闲",
                    "codexCliCanUpgrade": True,
                    "codexCliUpgradeState": "checking",
                    "codexCliUpgradeMessage": "已收到升级请求",
                },
            )
            b.cli_version_cache = None
            ver = b.cli_version()
            self.assertEqual(ver["codexCliCanUpgrade"], True)
            self.assertEqual(ver["codexCliInstalledVersion"], "0.172.0")
            trig = b.trigger_runtime_upgrade()
            self.assertEqual(trig["ok"], True)
            self.assertEqual(trig["codexCliUpgradeState"], "checking")
        finally:
            b.close()


if __name__ == "__main__":
    unittest.main()
