"""Sanctioned UID-1000 Codex CLI upgrade and activation control daemon."""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

try:
    import fcntl
except ImportError:
    fcntl = None

BRIDGE_ROOT = Path(__file__).resolve().parents[3]
if str(BRIDGE_ROOT) not in sys.path:
    sys.path.insert(0, str(BRIDGE_ROOT))

from bridge.clients.codex.runtime_update import RuntimeUpdate, version as valid_version

DEFAULT_HOME = str(Path.home() / ".codex")
DEFAULT_SOCKET = str(Path.home() / ".codex" / "runtime-control" / "control.sock")
DEFAULT_EXECUTABLE = "/usr/local/bin/codex"
DEFAULT_CONTROL_SOCKET = str(Path.home() / ".codex" / "app-server-control" / "app-server-control.sock")
DEFAULT_UPDATER = "/usr/local/sbin/codex-auto-update"
MAX_REQUEST_BYTES = 4096
IN_PROGRESS_STATES = ("checking", "downloading", "checking_idle", "restarting")


def _version_tuple(text: str) -> tuple[int, ...]:
    core = text.split("-", 1)[0]
    return tuple(int(part) for part in core.split("."))


def _prune_codex_auto_update_dir(keep_versions: int = 2, temp_max_age_sec: int = 86400) -> None:
    try:
        agent_dir = os.environ.get("PI_CODING_AGENT_DIR", "").strip() or str(Path.home() / ".pi" / "agent")
        root = Path(agent_dir) / "codex-auto-update"
        if not root.exists() or not root.is_dir():
            return
        protected: set[str] = set()
        for ptr_name in ("current", "active", "latest"):
            ptr = root / ptr_name
            if ptr.is_symlink():
                try:
                    target = ptr.resolve()
                    if target == root or root in target.parents:
                        rel = target.relative_to(root).parts
                        if rel:
                            protected.add(rel[0])
                except OSError:
                    pass
        semver_re = re.compile(r"^v?(\d+(?:\.\d+){1,3})$", re.IGNORECASE)
        now = time.time()
        candidates: list[tuple[tuple[int, ...], Path]] = []
        for entry in root.iterdir():
            if entry.is_symlink():
                continue
            name = entry.name
            if name.endswith(".tmp") or name.endswith(".part") or name.startswith(".tmp"):
                try:
                    if now - entry.stat().st_mtime >= temp_max_age_sec:
                        if entry.is_dir():
                            shutil.rmtree(entry, ignore_errors=True)
                        else:
                            entry.unlink(missing_ok=True)
                except OSError:
                    pass
                continue
            if entry.is_dir():
                m = semver_re.match(name)
                if m:
                    ver_t = tuple(int(p) for p in m.group(1).split("."))
                    candidates.append((ver_t, entry))
        for base_name in ("versions", "releases"):
            base_dir = root / base_name
            if base_dir.is_dir() and not base_dir.is_symlink():
                nested: list[tuple[tuple[int, ...], Path]] = []
                for sub in base_dir.iterdir():
                    if sub.is_dir() and not sub.is_symlink():
                        m = semver_re.match(sub.name)
                        if m:
                            nested.append((tuple(int(p) for p in m.group(1).split(".")), sub))
                nested.sort(key=lambda item: item[0], reverse=True)
                for idx, (_, path) in enumerate(nested):
                    if idx >= keep_versions and path.name not in protected:
                        shutil.rmtree(path, ignore_errors=True)
        candidates.sort(key=lambda item: item[0], reverse=True)
        for idx, (_, path) in enumerate(candidates):
            if idx >= keep_versions and path.name not in protected:
                shutil.rmtree(path, ignore_errors=True)
    except Exception:
        logging.debug("Failed to prune codex-auto-update directory", exc_info=True)


def _sanitize_error(error: BaseException | str) -> str:
    raw = str(error).strip() or type(error).__name__
    first_line = raw.splitlines()[0].strip()
    return first_line[:240]


class RuntimeControlService:
    """Own safe, single-flight Codex CLI download + idle-verified runtime handoff."""

    def __init__(
        self,
        *,
        executable: str = DEFAULT_EXECUTABLE,
        home: str | Path = DEFAULT_HOME,
        control_socket: str = DEFAULT_CONTROL_SOCKET,
        updater_executable: str | None = DEFAULT_UPDATER,
        state_directory: str | Path | None = None,
    ):
        self.home = Path(home)
        self.executable = str(executable)
        self.control_socket = str(control_socket)
        self.updater_executable = str(updater_executable) if updater_executable else None
        self.state_directory = Path(state_directory) if state_directory else (self.home / "runtime-control" / "state")
        self.state_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.lock_path = self.state_directory / "upgrade.lock"
        self.runtime_updates = RuntimeUpdate(
            self.executable,
            self.home,
            self.control_socket,
            options={"enabled": True, "stateDirectory": str(self.state_directory)},
        )
        self._lock = threading.RLock()
        self._worker: threading.Thread | None = None
        self._upgrade_state = {
            "state": "idle",
            "message": "",
            "targetVersion": None,
            "updatedAt": int(time.time()),
        }

    def _set_upgrade_state(self, state: str, message: str, target_version: str | None = None) -> dict:
        with self._lock:
            self._upgrade_state = {
                "state": state,
                "message": message,
                "targetVersion": target_version,
                "updatedAt": int(time.time()),
            }
            return dict(self._upgrade_state)

    def _base_status(self) -> dict:
        snapshot = self.runtime_updates.probe()
        installed = snapshot.get("installed")
        running = snapshot.get("running")
        runtime_status = snapshot.get("status") or "unknown"
        rt_view = self.runtime_updates.status(snapshot)
        with self._lock:
            up = dict(self._upgrade_state)
            # Clear stale completed status if a new mismatch appears later
            if up["state"] == "completed" and installed and running and installed != running:
                up = {"state": "idle", "message": "", "targetVersion": installed, "updatedAt": up["updatedAt"]}
                self._upgrade_state = up
        return {
            "ok": True,
            "codexCliVersion": installed,
            "codexCliInstalledVersion": installed,
            "codexCliRunningVersion": running,
            "codexCliRuntimeStatus": runtime_status,
            "codexCliActivationState": rt_view.get("codexCliActivationState", "manual"),
            "codexCliActivationMessage": rt_view.get("codexCliActivationMessage", ""),
            "codexCliCanUpgrade": True,
            "codexCliUpgradeState": up["state"],
            "codexCliUpgradeMessage": up["message"],
            "codexCliUpgradeTargetVersion": up["targetVersion"] or installed,
            "codexCliUpgradeUpdatedAt": up["updatedAt"],
        }

    def status(self) -> dict:
        return self._base_status()

    def _run_updater(self) -> tuple[bool, str, dict | None]:
        updater = self.updater_executable
        if not updater or not Path(updater).is_file() or not os.access(updater, os.X_OK):
            return False, "no-updater", None
        try:
            proc = subprocess.run(
                [updater, "once"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=600,
                env=self.runtime_updates.environment(),
            )
        except (OSError, subprocess.SubprocessError) as exc:
            return False, _sanitize_error(exc), None
        parsed = None
        for line in reversed((proc.stdout or "").splitlines()):
            line = line.strip()
            if line.startswith("{") and line.endswith("}"):
                try:
                    parsed = json.loads(line)
                    break
                except ValueError:
                    pass
        if proc.returncode in (0, 2):
            return True, "", parsed
        detail = ""
        if isinstance(parsed, dict) and parsed.get("error"):
            detail = str(parsed["error"])
        else:
            detail = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()
        return False, _sanitize_error(detail), parsed

    def _execute_upgrade(self) -> None:
        lock_file = None
        try:
            self.state_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            if fcntl is not None:
                lock_file = self.lock_path.open("a+")
                try:
                    fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    return

            before = self.runtime_updates.probe()
            before_installed = before.get("installed")
            before_running = before.get("running")
            self._set_upgrade_state("downloading", "正在检查并下载最新版 Codex CLI…", before_installed)

            updater_ok, updater_err, _parsed = self._run_updater()

            after = self.runtime_updates.probe()
            installed = valid_version(after.get("installed"))
            running = valid_version(after.get("running"))
            runtime_status = after.get("status") or "unknown"

            if not installed:
                self._set_upgrade_state(
                    "error",
                    f"升级失败：无法读取已安装的 Codex CLI 版本（{updater_err or '可执行文件异常'}）",
                    None,
                )
                return

            if not updater_ok and updater_err != "no-updater":
                # If an updated version is not yet on disk newer than running, fail closed with the updater error.
                if not (running and _version_tuple(installed) > _version_tuple(running)):
                    self._set_upgrade_state("error", f"下载或校验更新失败：{updater_err}", installed)
                    return

            if running and _version_tuple(installed) < _version_tuple(running):
                self._set_upgrade_state(
                    "error",
                    f"已安装版本 v{installed} 低于当前运行版本 v{running}，已安全阻止降级",
                    installed,
                )
                return

            if running and installed == running:
                _prune_codex_auto_update_dir()
                self._set_upgrade_state("completed", f"当前运行端已是最新 v{running}", installed)
                return

            if runtime_status == "stopped":
                self._set_upgrade_state("restarting", f"正在用 v{installed} 启动 Codex 运行端…", installed)
                try:
                    self.runtime_updates.command(["app-server", "daemon", "start"], timeout=30)
                except Exception as exc:
                    _prune_codex_auto_update_dir()
                    self._set_upgrade_state(
                        "completed",
                        f"磁盘已就绪 v{installed}（运行端尚未启动：{_sanitize_error(exc)}）",
                        installed,
                    )
                    return
                restarted = self.runtime_updates.probe()
                _prune_codex_auto_update_dir()
                if restarted.get("running") == installed:
                    self._set_upgrade_state("completed", f"已更新并启动 v{installed}", installed)
                else:
                    self._set_upgrade_state("completed", f"磁盘已更新到 v{installed}，将在下次会话连接时生效", installed)
                return

            self._set_upgrade_state("checking_idle", f"正在确认无运行中或排队任务，准备切换至 v{installed}…", installed)
            activity = self.runtime_updates.activity()
            if activity.get("busy"):
                self._set_upgrade_state(
                    "waiting_for_idle",
                    f"新版本 v{installed} 已就绪，但{activity.get('message') or '仍有活动任务'}；请等待空闲后重试切换",
                    installed,
                )
                return

            self._set_upgrade_state("restarting", f"正在平滑切换 Codex 运行端至 v{installed}…", installed)
            switched = self.runtime_updates.restart(activity["peer"])
            if not switched:
                self._set_upgrade_state(
                    "waiting_for_idle",
                    f"切换前检测到新任务进入，已安全暂停切换至 v{installed}，请空闲后重试",
                    installed,
                )
                return

            actual_running = None
            for _ in range(10):
                probe_after = self.runtime_updates.probe()
                if probe_after.get("status") == "running" and probe_after.get("running") == installed:
                    actual_running = installed
                    break
                time.sleep(0.4)

            if actual_running == installed:
                _prune_codex_auto_update_dir()
                self._set_upgrade_state("completed", f"已成功升级并切换至 v{installed}", installed)
            else:
                self._set_upgrade_state(
                    "error",
                    f"运行端已重启，但尚未确认切换到 v{installed}，请稍后刷新查看",
                    installed,
                )
        except Exception as exc:
            logging.exception("Codex runtime upgrade failed")
            target = None
            try:
                target = self.runtime_updates.probe().get("installed")
            except Exception:
                pass
            self._set_upgrade_state("error", f"升级过程出现异常：{_sanitize_error(exc)}", target)
        finally:
            if lock_file is not None:
                try:
                    fcntl.flock(lock_file, fcntl.LOCK_UN)
                except OSError:
                    pass
                lock_file.close()

    def trigger_upgrade(self) -> dict:
        with self._lock:
            current_state = self._upgrade_state.get("state")
            worker_alive = self._worker is not None and self._worker.is_alive()
            if worker_alive or current_state in IN_PROGRESS_STATES:
                status = self._base_status()
                status["accepted"] = True
                return status
            probe = self.runtime_updates.probe()
            self._set_upgrade_state(
                "checking",
                "已收到升级请求，正在启动检查与下载…",
                probe.get("installed"),
            )
            worker = threading.Thread(target=self._execute_upgrade, name="codex-runtime-upgrade", daemon=True)
            self._worker = worker
            worker.start()
        status = self._base_status()
        status["accepted"] = True
        return status


class RuntimeControlServer:
    """Authenticated same-UID UNIX socket server exposing status/upgrade actions only."""

    def __init__(self, socket_path: str | Path, service: RuntimeControlService):
        self.socket_path = Path(socket_path)
        self.service = service
        self._sock: socket.socket | None = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self.socket_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.socket_path.parent, 0o700)
        if self.socket_path.exists() or self.socket_path.is_symlink():
            self.socket_path.unlink()
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        old_umask = os.umask(0o177)
        try:
            srv.bind(str(self.socket_path))
        finally:
            os.umask(old_umask)
        os.chmod(self.socket_path, 0o600)
        srv.listen(16)
        srv.settimeout(0.5)
        self._sock = srv
        self._stop.clear()
        self._thread = threading.Thread(target=self._serve_loop, name="codex-runtime-control-srv", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None
        if self._thread is not None:
            self._thread.join(timeout=2)
        try:
            if self.socket_path.exists() or self.socket_path.is_symlink():
                self.socket_path.unlink()
        except OSError:
            pass

    def _serve_loop(self) -> None:
        assert self._sock is not None
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            t = threading.Thread(target=self._handle_conn, args=(conn,), daemon=True)
            t.start()

    def _handle_conn(self, conn: socket.socket) -> None:
        with conn:
            conn.settimeout(5.0)
            if hasattr(socket, "SO_PEERCRED") and hasattr(os, "getuid"):
                try:
                    cred = conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
                    _pid, uid, _gid = struct.unpack("3i", cred)
                    if uid != os.getuid():
                        conn.sendall((json.dumps({"ok": False, "error": "拒绝未授权用户访问"}, ensure_ascii=False) + "\n").encode("utf-8"))
                        return
                except OSError:
                    return
            buf = bytearray()
            while len(buf) <= MAX_REQUEST_BYTES:
                chunk = conn.recv(1024)
                if not chunk:
                    break
                buf.extend(chunk)
                if b"\n" in chunk:
                    break
            if len(buf) > MAX_REQUEST_BYTES:
                resp = {"ok": False, "error": "控制请求超过大小限制"}
            else:
                line = bytes(buf).split(b"\n", 1)[0].decode("utf-8", errors="replace").strip()
                try:
                    req = json.loads(line) if line else {}
                except ValueError:
                    req = None
                if not isinstance(req, dict):
                    resp = {"ok": False, "error": "控制请求 JSON 格式无效"}
                else:
                    action = req.get("action")
                    if action == "status":
                        resp = self.service.status()
                    elif action == "upgrade":
                        resp = self.service.trigger_upgrade()
                    else:
                        resp = {"ok": False, "error": "不支持的控制操作"}
            try:
                conn.sendall((json.dumps(resp, ensure_ascii=False) + "\n").encode("utf-8"))
            except OSError:
                pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Codex CLI runtime control daemon")
    parser.add_argument("--socket", default=DEFAULT_SOCKET)
    parser.add_argument("--executable", default=DEFAULT_EXECUTABLE)
    parser.add_argument("--home", default=DEFAULT_HOME)
    parser.add_argument("--control-socket", default=DEFAULT_CONTROL_SOCKET)
    parser.add_argument("--updater", default=DEFAULT_UPDATER)
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    service = RuntimeControlService(
        executable=args.executable,
        home=args.home,
        control_socket=args.control_socket,
        updater_executable=args.updater or None,
    )
    server = RuntimeControlServer(args.socket, service)
    stop_event = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop_event.set())

    server.start()
    logging.info("codex runtime control daemon listening on %s", args.socket)
    try:
        while not stop_event.wait(1.0):
            pass
    finally:
        server.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
