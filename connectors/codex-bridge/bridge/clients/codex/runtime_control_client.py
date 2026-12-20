"""Same-UID UNIX socket client for querying and triggering Codex CLI upgrades."""
from __future__ import annotations

import json
import os
import socket
import stat
import struct
from pathlib import Path


class RuntimeControlClient:
    """Fail-closed UNIX socket client for the Codex runtime control daemon."""

    def __init__(self, socket_path: str | Path):
        self.socket_path = str(socket_path)

    def _call(self, payload: dict, timeout: float = 3.0) -> dict:
        if not os.path.isabs(self.socket_path):
            raise RuntimeError("运行端控制 socket 必须使用绝对路径")
        path = Path(self.socket_path)
        info = path.stat()
        if not stat.S_ISSOCK(info.st_mode):
            raise RuntimeError("运行端控制路径不是 Unix socket")
        if hasattr(os, "getuid") and info.st_uid != os.getuid():
            raise RuntimeError("运行端控制 socket 所有者不一致")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
            stream.settimeout(timeout)
            stream.connect(str(path))
            if hasattr(socket, "SO_PEERCRED") and hasattr(os, "getuid"):
                cred = stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
                _pid, uid, _gid = struct.unpack("3i", cred)
                if uid != os.getuid():
                    raise RuntimeError("运行端控制连接用户校验失败")
            stream.sendall((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))
            buf = bytearray()
            while len(buf) < 65536:
                chunk = stream.recv(4096)
                if not chunk:
                    break
                buf.extend(chunk)
                if b"\n" in chunk:
                    break
            raw = bytes(buf).split(b"\n", 1)[0].decode("utf-8", errors="replace").strip()
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise RuntimeError("运行端控制返回格式无效")
            return data

    def status(self, timeout: float = 3.0) -> dict | None:
        try:
            data = self._call({"action": "status"}, timeout=timeout)
            return data if data.get("ok") else None
        except Exception:
            return None

    def upgrade(self, timeout: float = 10.0) -> dict:
        try:
            data = self._call({"action": "upgrade"}, timeout=timeout)
        except OSError as exc:
            raise RuntimeError(f"无法连接运行端升级控制器：{exc}") from exc
        except ValueError as exc:
            raise RuntimeError("运行端升级控制器响应解析失败") from exc
        if not data.get("ok"):
            raise RuntimeError(str(data.get("error") or "运行端升级控制器拒绝了请求"))
        return data
