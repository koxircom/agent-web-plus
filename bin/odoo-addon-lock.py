#!/usr/bin/env python3
"""Small CLI tool for Odoo addon cooperative locking.

Provides cooperative locking for addon source editing and deployment resources
(e.g., 'test-deployment') across Pi sessions sharing the same instance state.
Guarantees fail-closed concurrency via atomic mkdir, strict whitelist regex,
session idempotency, non-owner release rejection, and safe cleanups.
"""

import argparse
import contextlib
import datetime
import hashlib
import hmac
import json
import math
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

def _default_agent_dir() -> Path:
    raw = os.environ.get("PI_CODING_AGENT_DIR") or os.environ.get("PI_AGENT_DIR")
    if raw and raw.strip():
        return Path(raw.strip()).expanduser().resolve()
    return (Path.home() / ".pi" / "agent").resolve()


DEFAULT_STATE_ROOT = str((Path.home() / ".pi" / "agent" / "state" / "odoo-addon-locks").resolve())
RESOURCE_REGEX = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
DEFAULT_INSTANCE_ID = "synology:30141"
DEFAULT_INSTANCE_LABEL = "群晖30141"
PROTOCOL_VERSION = "odoo-addon-lan-v1"
FRAME_LIMIT_BYTES = 1024 * 1024  # 1 MiB
DEFAULT_LEASE_TTL_SEC = 900
DEFAULT_HANDOFF_TTL_SEC = 600
MIN_LEASE_TTL_SEC = 5
MAX_LEASE_TTL_SEC = 14400
DEFAULT_HTTP_HOST = "127.0.0.1"
DEFAULT_HTTP_PORT = 19325
DEFAULT_RESUME_TASK = "继续原会话中因Odoo插件锁等待暂停的原任务；先核对最新源码、原待办和授权边界，不新增发布、外发或权限操作。"


def load_lan_config(config_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Load and validate odoo-lan-config.json.

    Returns:
        None if file does not exist (unconfigured).
        dict with enabled=False if explicitly disabled.
        validated config dict if enabled=True.
    Raises:
        ValueError if file exists but is malformed, missing required fields, or unreadable.
    """
    explicit = False
    if config_path and str(config_path).strip():
        cfg_file = Path(str(config_path).strip()).resolve()
        explicit = True
    elif os.environ.get("ODOO_LAN_CONFIG_FILE"):
        cfg_file = Path(os.environ["ODOO_LAN_CONFIG_FILE"].strip()).resolve()
        explicit = True
    else:
        cfg_file = _default_agent_dir() / "state" / "odoo-lan-config.json"

    try:
        raw = cfg_file.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except PermissionError as e:
        if not explicit:
            return None
        raise ValueError(
            f"Failed to read Odoo LAN configuration from '{cfg_file}': {e}"
        )
    except Exception as e:
        raise ValueError(
            f"Failed to read Odoo LAN configuration from '{cfg_file}': {e}"
        )

    try:
        data = json.loads(raw)
    except Exception as e:
        raise ValueError(
            f"Malformed Odoo LAN configuration in '{cfg_file}': invalid JSON ({e})"
        )

    if not isinstance(data, dict):
        raise ValueError(
            f"Malformed Odoo LAN configuration in '{cfg_file}': expected JSON object"
        )

    if "enabled" not in data or not isinstance(data["enabled"], bool):
        raise ValueError(
            f"Malformed Odoo LAN configuration in '{cfg_file}': missing or non-boolean 'enabled' field"
        )

    if not data["enabled"]:
        return {"enabled": False}

    if data.get("version") != 1:
        raise ValueError(
            f"Malformed Odoo LAN configuration: expected version 1, got {data.get('version')}"
        )

    if not data.get("instanceId") or not isinstance(data.get("instanceId"), str):
        raise ValueError(
            "Malformed Odoo LAN configuration: instanceId string is required"
        )

    if not data.get("instanceLabel") or not isinstance(data.get("instanceLabel"), str):
        raise ValueError(
            "Malformed Odoo LAN configuration: instanceLabel string is required"
        )

    role = data.get("role")
    if role not in ("authority", "client"):
        raise ValueError(f"Malformed Odoo LAN configuration: invalid role '{role}'")

    transport = data.get("transport")
    if transport is not None and transport not in ("ssh", "http", "shared-dir"):
        raise ValueError(
            f"Malformed Odoo LAN configuration: invalid transport '{transport}'"
        )

    if transport != "http":
        if not data.get("authorityScript") or not isinstance(
            data.get("authorityScript"), str
        ):
            raise ValueError(
                "Malformed Odoo LAN configuration: authorityScript string is required"
            )
    elif "authorityScript" in data and data["authorityScript"] is not None and not isinstance(data["authorityScript"], str):
        raise ValueError(
            "Malformed Odoo LAN configuration: authorityScript must be a string"
        )

    if transport == "http":
        http_cfg = data.get("http")
        if not isinstance(http_cfg, dict):
            raise ValueError(
                "Malformed Odoo LAN configuration: http transport requires 'http' object"
            )
        http_url = http_cfg.get("url")
        if not isinstance(http_url, str) or not http_url.strip():
            raise ValueError(
                "Malformed Odoo LAN configuration: http.url non-empty string is required"
            )
        parsed_url = urllib.parse.urlparse(http_url.strip())
        if parsed_url.scheme not in ("http", "https") or not parsed_url.netloc:
            raise ValueError(
                "Malformed Odoo LAN configuration: http.url must be a valid http:// or https:// URL"
            )
        if "token" in http_cfg and http_cfg["token"] is not None and (
            not isinstance(http_cfg["token"], str) or not http_cfg["token"].strip()
        ):
            raise ValueError(
                "Malformed Odoo LAN configuration: http.token must be a non-empty string"
            )
        if "tokenFile" in http_cfg and http_cfg["tokenFile"] is not None and (
            not isinstance(http_cfg["tokenFile"], str) or not http_cfg["tokenFile"].strip()
        ):
            raise ValueError(
                "Malformed Odoo LAN configuration: http.tokenFile must be a non-empty string"
            )
        if "pollIntervalMs" in http_cfg and http_cfg["pollIntervalMs"] is not None:
            poll_ms = http_cfg["pollIntervalMs"]
            if isinstance(poll_ms, bool) or not isinstance(poll_ms, (int, float)) or not math.isfinite(poll_ms) or poll_ms <= 0:
                raise ValueError(
                    "Malformed Odoo LAN configuration: http.pollIntervalMs must be a positive number"
                )
    elif transport == "shared-dir":
        shared_root = data.get("sharedStateRoot")
        if not isinstance(shared_root, str) or not shared_root.strip() or not os.path.isabs(shared_root.strip()):
            raise ValueError(
                "Malformed Odoo LAN configuration: shared-dir transport requires an absolute sharedStateRoot path"
            )
    elif role == "client":
        ssh = data.get("ssh")
        if (
            not isinstance(ssh, dict)
            or not ssh.get("host")
            or not ssh.get("user")
            or not ssh.get("identityFile")
            or not ssh.get("container")
        ):
            raise ValueError(
                "Malformed Odoo LAN configuration: client role requires complete ssh config (host, user, identityFile, container)"
            )

    return data


def validate_resource_name(resource: str) -> str:
    """Validate resource or module name against strict whitelist regex."""
    if not resource or not isinstance(resource, str):
        raise ValueError("Resource name cannot be empty")
    cleaned = resource.strip()
    if not RESOURCE_REGEX.match(cleaned):
        raise ValueError(
            f"Invalid resource name '{resource}': must match pattern ^[a-zA-Z0-9][a-zA-Z0-9_-]{{0,63}}$"
        )
    return cleaned


def get_state_root(cli_root: Optional[str] = None) -> Path:
    """Resolve lock state directory root."""
    if cli_root and str(cli_root).strip():
        return Path(cli_root.strip()).resolve()
    env_root = os.environ.get("ODOO_ADDON_LOCKS_DIR")
    if env_root and env_root.strip():
        return Path(env_root.strip()).resolve()
    return (_default_agent_dir() / "state" / "odoo-addon-locks").resolve()


def resolve_session_id(cli_session: Optional[str] = None) -> Optional[str]:
    """Resolve session ID from CLI argument or environment."""
    if cli_session and str(cli_session).strip():
        return str(cli_session).strip()
    env_sid = os.environ.get("PI_SESSION_ID")
    if env_sid and env_sid.strip():
        return env_sid.strip()
    return None


def resolve_session_title(
    session_id: Optional[str], cli_title: Optional[str] = None
) -> str:
    """Resolve human-readable session title."""
    if cli_title and str(cli_title).strip():
        return str(cli_title).strip()

    if session_id:
        # 1. 尝试从 pi-web-session-index.json 解析真实标题
        index_file = _default_agent_dir() / "pi-web-session-index.json"
        try:
            if index_file.is_file():
                with open(index_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                entries = data.get("entries", {})
                for entry in entries.values():
                    info = entry.get("info", {})
                    if info.get("id") == session_id:
                        name = info.get("name")
                        if name and str(name).strip():
                            return str(name).strip()
        except Exception:
            pass

        # 2. 尝试从 PI_SESSION_FILE 头部解析
        session_file = os.environ.get("PI_SESSION_FILE")
        if session_file and os.path.isfile(session_file):
            try:
                with open(session_file, "r", encoding="utf-8") as f:
                    first_line = f.readline()
                    if first_line:
                        sdata = json.loads(first_line)
                        name = sdata.get("name") or sdata.get("title")
                        if name and str(name).strip():
                            return str(name).strip()
            except Exception:
                pass

    return "未命名会话"


def resolve_owner_pid(cli_pid: Optional[Any] = None) -> int:
    """Resolve owner PID."""
    if cli_pid is not None:
        try:
            return int(cli_pid)
        except (ValueError, TypeError):
            pass
    return os.getpid()


def resolve_host(cli_host: Optional[str] = None) -> str:
    """Resolve host identifier."""
    if cli_host and str(cli_host).strip():
        return str(cli_host).strip()
    return socket.gethostname()


def _now_dt() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _now_iso() -> str:
    return _now_dt().isoformat()


def _parse_iso_dt(value: Any) -> Optional[datetime.datetime]:
    if not isinstance(value, str) or not value.strip():
        return None
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(raw)
    except Exception:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(datetime.timezone.utc)


def _normalize_ttl_sec(
    ttl_sec: Any = None,
    lease_ttl_ms: Any = None,
    default_ttl: int = DEFAULT_LEASE_TTL_SEC,
) -> int:
    if ttl_sec is not None:
        if isinstance(ttl_sec, bool) or not isinstance(ttl_sec, (int, float)) or not math.isfinite(float(ttl_sec)) or float(ttl_sec) <= 0:
            raise ValueError("ttl_sec must be a positive number")
        val = int(math.ceil(float(ttl_sec)))
        return max(MIN_LEASE_TTL_SEC, min(MAX_LEASE_TTL_SEC, val))
    if lease_ttl_ms is not None:
        if isinstance(lease_ttl_ms, bool) or not isinstance(lease_ttl_ms, (int, float)) or not math.isfinite(float(lease_ttl_ms)) or float(lease_ttl_ms) <= 0:
            raise ValueError("leaseTtlMs must be a positive number")
        val = int(math.ceil(float(lease_ttl_ms) / 1000.0))
        return max(MIN_LEASE_TTL_SEC, min(MAX_LEASE_TTL_SEC, val))
    return default_ttl


def _is_record_expired(
    record: Optional[Dict[str, Any]], now: Optional[datetime.datetime] = None
) -> bool:
    if not isinstance(record, dict):
        return False
    exp_raw = record.get("expires_at")
    if not exp_raw:
        return False
    exp_dt = _parse_iso_dt(exp_raw)
    if exp_dt is None:
        return False
    now_dt = now or _now_dt()
    return now_dt >= exp_dt


class AddonLockManager:
    """Manages cooperative locks for Odoo addons and deployment resources."""

    def __init__(
        self,
        state_root: Optional[Path] = None,
        instance_id: str = DEFAULT_INSTANCE_ID,
        instance_label: str = DEFAULT_INSTANCE_LABEL,
    ):
        self.state_root = state_root or get_state_root()
        self.instance_id = instance_id
        self.instance_label = instance_label
        self._current_mutation_marker = None

    def _mark_mutated(self) -> None:
        """Mark that current transaction mutated on-disk state."""
        if hasattr(self, "_current_mutation_marker") and callable(
            self._current_mutation_marker
        ):
            self._current_mutation_marker()

    @contextlib.contextmanager
    def _transaction(self, timeout_sec: float = 2.0):
        """Atomic mkdir transaction gate bounded to <= 2.0s monotonic time with dirty failclosed guard."""
        self.state_root.mkdir(parents=True, exist_ok=True)
        dirty_marker = self.state_root / ".dirty"
        txn_dir = self.state_root / ".txn.lock"
        start_time = time.monotonic()
        acquired = False
        while True:
            try:
                txn_dir.mkdir()
                acquired = True
                break
            except FileExistsError:
                if time.monotonic() - start_time > timeout_sec:
                    raise TimeoutError(
                        f"Transaction contention timeout ({timeout_sec}s)"
                    )
                time.sleep(0.02)

        # Check integrity after transaction admission: a live writer's temporary
        # dirty marker is not a failure, but a leftover marker must fail closed.
        if dirty_marker.exists():
            txn_dir.rmdir()
            raise RuntimeError("Lock authority is DIRTY fail-closed after an interrupted transaction; manual recovery required")
        mutated = False

        def mark_dirty():
            nonlocal mutated
            if not mutated:
                mutated = True
                dirty_marker.touch()

        self._current_mutation_marker = mark_dirty

        try:
            self._last_reaped_count = self._reap_expired_locked()
            yield mark_dirty
            if mutated and dirty_marker.exists():
                try:
                    dirty_marker.unlink()
                except Exception:
                    pass
        finally:
            self._current_mutation_marker = None
            if acquired:
                try:
                    txn_dir.rmdir()
                except Exception:
                    pass

    def _get_generation(self) -> int:
        gen_file = self.state_root / ".generation"
        if not gen_file.is_file():
            for lock_dir in self.state_root.glob("*.lock"):
                metadata = lock_dir / "metadata.json"
                handoff = lock_dir / "handoff.json"
                for stored in (metadata, handoff):
                    if stored.is_file():
                        record = json.loads(stored.read_text(encoding="utf-8"))
                        if record.get("token") or record.get("generation"):
                            raise ValueError("Missing .generation alongside modern grants; refusing counter reset")
            return 0
        try:
            val = int(gen_file.read_text(encoding="utf-8").strip())
            if val < 0:
                raise ValueError("Negative generation")
            return val
        except Exception as e:
            raise ValueError(f"Corrupt .generation file in {self.state_root}: {e}")

    def _next_generation(self) -> int:
        self._mark_mutated()
        curr = self._get_generation()
        nxt = curr + 1
        gen_file = self.state_root / ".generation"
        tmp_file = self.state_root / ".generation.tmp"
        try:
            tmp_file.write_text(str(nxt), encoding="utf-8")
            tmp_file.replace(gen_file)
        except Exception as e:
            raise IOError(f"Failed to bump .generation file: {e}")
        return nxt

    def _get_revision(self) -> int:
        rev_file = self.state_root / ".revision"
        if not rev_file.is_file():
            return 0
        try:
            val = int(rev_file.read_text(encoding="utf-8").strip())
            if val < 0:
                raise ValueError("Negative revision")
            return val
        except Exception as e:
            raise ValueError(f"Corrupt .revision file in {self.state_root}: {e}")

    def _bump_revision(self) -> int:
        self._mark_mutated()
        rev = self._get_revision() + 1
        rev_file = self.state_root / ".revision"
        tmp_file = self.state_root / ".revision.tmp"
        try:
            tmp_file.write_text(str(rev), encoding="utf-8")
            tmp_file.replace(rev_file)
        except Exception as e:
            raise IOError(f"Failed to bump .revision file: {e}")
        return rev

    def _lock_dir(self, resource: str) -> Path:
        valid_res = validate_resource_name(resource)
        return self.state_root / f"{valid_res}.lock"

    def _metadata_path(self, lock_dir: Path) -> Path:
        return lock_dir / "metadata.json"

    def _handoff_path(self, lock_dir: Path) -> Path:
        return lock_dir / "handoff.json"

    def _queue_path(self, lock_dir: Path) -> Path:
        return lock_dir / "queue.json"

    def _read_metadata(self, lock_dir: Path) -> Tuple[bool, Optional[Dict[str, Any]]]:
        """Read and validate metadata JSON inside a lock directory."""
        meta_file = self._metadata_path(lock_dir)
        if not meta_file.is_file():
            return False, None
        try:
            with open(meta_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("session_id"), str) and data["session_id"].strip():
                if "legacy" in data and type(data["legacy"]) is not bool:
                    return False, None
                # Only the original pre-LAN shape or an explicit migrated legacy
                # record may use legacy release. Lost modern credentials are corruption.
                original_legacy = not any(key in data for key in ("instance_id", "token", "generation", "legacy"))
                if original_legacy:
                    data["instance_id"] = DEFAULT_INSTANCE_ID
                    data["instance_label"] = DEFAULT_INSTANCE_LABEL
                    data["legacy"] = True
                elif data.get("legacy") is not True:
                    if not isinstance(data.get("instance_id"), str) or not data["instance_id"]:
                        return False, None
                    if not isinstance(data.get("token"), str) or not data["token"] or type(data.get("generation")) is not int or data["generation"] <= 0:
                        return False, None
                return True, data
            return False, None
        except Exception:
            return False, None

    def _write_metadata(self, lock_dir: Path, data: Dict[str, Any]) -> None:
        self._mark_mutated()
        tmp_file = lock_dir / "metadata.json.tmp"
        with open(tmp_file, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_file, self._metadata_path(lock_dir))

    def _read_handoff(self, lock_dir: Path) -> Tuple[bool, Optional[Dict[str, Any]]]:
        h_file = self._handoff_path(lock_dir)
        if not h_file.is_file():
            return False, None
        try:
            with open(h_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if (
                isinstance(data, dict)
                and isinstance(data.get("handoff_id"), str) and data["handoff_id"]
                and isinstance(data.get("token"), str) and data["token"]
                and isinstance(data.get("session_id"), str) and data["session_id"]
                and isinstance(data.get("instance_id"), str) and data["instance_id"]
                and type(data.get("generation")) is int and data["generation"] > 0
                and isinstance(data.get("resume_task"), str)
            ):
                return True, data
            return False, None
        except Exception:
            return False, None

    def _write_handoff(self, lock_dir: Path, data: Dict[str, Any]) -> None:
        self._mark_mutated()
        tmp_file = lock_dir / "handoff.json.tmp"
        with open(tmp_file, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_file, self._handoff_path(lock_dir))

    def _read_queue(self, lock_dir: Path) -> List[Dict[str, Any]]:
        q_file = self._queue_path(lock_dir)
        if not q_file.exists():
            return []
        if not q_file.is_file():
            raise ValueError("Corrupt queue.json: expected an ordinary state file, not a directory")
        try:
            with open(q_file, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception as e:
            raise ValueError(f"Corrupt queue.json in {lock_dir}: {e}")
        if not isinstance(data, list):
            raise ValueError(
                f"Corrupt queue.json in {lock_dir}: expected list, got {type(data).__name__}"
            )
        for idx, item in enumerate(data):
            if not isinstance(item, dict) or not isinstance(item.get("session_id"), str) or not item["session_id"] or not isinstance(item.get("instance_id"), str) or not item["instance_id"] or not isinstance(item.get("queue_id"), str) or not item["queue_id"] or type(item.get("sequence")) is not int or item["sequence"] != idx + 1 or not isinstance(item.get("resume_task"), str):
                raise ValueError(
                    f"Corrupt queue entry at index {idx} in {q_file}: invalid structure"
                )
        return data

    def _write_queue(self, lock_dir: Path, queue: List[Dict[str, Any]]) -> None:
        self._mark_mutated()
        tmp_file = lock_dir / "queue.json.tmp"
        with open(tmp_file, "w", encoding="utf-8") as f:
            json.dump(queue, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_file, self._queue_path(lock_dir))

    def _clean_lock_dir(self, lock_dir: Path) -> None:
        """Safely clean lock directory if empty of business state."""
        self._mark_mutated()
        for fname in [
            "metadata.json",
            "handoff.json",
            "queue.json",
            "metadata.json.tmp",
            "handoff.json.tmp",
            "queue.json.tmp",
        ]:
            p = lock_dir / fname
            if p.exists():
                try:
                    p.unlink()
                except Exception:
                    pass
        try:
            lock_dir.rmdir()
        except Exception:
            pass

    def _promote_next_waiter_locked(
        self,
        valid_res: str,
        lock_dir: Path,
        queue: List[Dict[str, Any]],
        now: Optional[datetime.datetime] = None,
    ) -> Dict[str, Any]:
        next_item = queue.pop(0)
        for i, q in enumerate(queue):
            q["sequence"] = i + 1
        self._write_queue(lock_dir, queue)

        now_dt = now or _now_dt()
        now_iso = now_dt.isoformat()
        handoff_expires_iso = (
            now_dt + datetime.timedelta(seconds=DEFAULT_HANDOFF_TTL_SEC)
        ).isoformat()

        new_handoff_id = f"h-{uuid.uuid4().hex[:12]}"
        new_token = f"t-{uuid.uuid4().hex[:16]}"
        new_generation = self._next_generation()
        handoff_data: Dict[str, Any] = {
            "resource": valid_res,
            "handoff_id": new_handoff_id,
            "token": new_token,
            "generation": new_generation,
            "session_id": next_item["session_id"],
            "title": next_item.get("title", ""),
            "host": next_item.get("host", ""),
            "owner_pid": next_item.get("owner_pid", 0),
            "instance_id": next_item.get("instance_id", DEFAULT_INSTANCE_ID),
            "instance_label": next_item.get(
                "instance_label", DEFAULT_INSTANCE_LABEL
            ),
            "resume_task": next_item.get("resume_task", ""),
            "source_root": next_item.get("source_root", "/workspace/odoo"),
            "created_at": now_iso,
            "expires_at": handoff_expires_iso,
            "auto_release_on_idle": bool(next_item.get("auto_release_on_idle", True)),
        }
        if next_item.get("ttl_sec") is not None:
            handoff_data["ttl_sec"] = next_item["ttl_sec"]
        self._write_handoff(lock_dir, handoff_data)
        return handoff_data

    def _reap_expired_locked(self) -> int:
        """Reap expired held/handoff leases inside an active transaction and promote queued waiters."""
        if not self.state_root.is_dir():
            return 0
        now_dt = _now_dt()
        reaped = 0
        for item in sorted(self.state_root.iterdir()):
            if (
                not item.is_dir()
                or not item.name.endswith(".lock")
                or item.name == ".txn.lock"
            ):
                continue
            res_name = item.name[:-5]
            valid_meta, meta = self._read_metadata(item)
            valid_h, handoff = self._read_handoff(item)
            try:
                queue = self._read_queue(item)
            except Exception:
                # Fail-closed: never discard or mutate a corrupt queue
                continue

            if valid_meta and meta and _is_record_expired(meta, now_dt):
                meta_file = self._metadata_path(item)
                if meta_file.exists():
                    self._mark_mutated()
                    meta_file.unlink()
                if queue:
                    self._promote_next_waiter_locked(res_name, item, queue, now=now_dt)
                else:
                    self._clean_lock_dir(item)
                reaped += 1
            elif not valid_meta and valid_h and handoff and _is_record_expired(handoff, now_dt):
                h_file = self._handoff_path(item)
                if h_file.exists():
                    self._mark_mutated()
                    h_file.unlink()
                if queue:
                    self._promote_next_waiter_locked(res_name, item, queue, now=now_dt)
                else:
                    self._clean_lock_dir(item)
                reaped += 1

        if reaped > 0:
            self._bump_revision()
        return reaped

    def reap_expired(self) -> int:
        if not self.state_root.is_dir():
            return 0
        has_locks = any(
            p.is_dir() and p.name.endswith(".lock") and p.name != ".txn.lock"
            for p in self.state_root.iterdir()
        )
        if not has_locks:
            return 0
        with self._transaction():
            return getattr(self, "_last_reaped_count", 0)

    def _check_hold_and_wait(
        self, requesting_res: str, session_id: str, instance_id: str
    ) -> None:
        """Reject hold-and-wait deadlock attempt if session already holds another resource."""
        if not self.state_root.is_dir():
            return
        for item in self.state_root.iterdir():
            if (
                item.is_dir()
                and item.name.endswith(".lock")
                and item.name != ".txn.lock"
            ):
                res_name = item.name[:-5]
                if res_name == requesting_res:
                    continue
                pending_handoff_valid, pending_handoff = self._read_handoff(item)
                pending_queue = self._read_queue(item)
                if (pending_handoff_valid and pending_handoff and pending_handoff.get("session_id") == session_id and pending_handoff.get("instance_id") == instance_id) or any(waiter.get("session_id") == session_id and waiter.get("instance_id") == instance_id for waiter in pending_queue):
                    raise ValueError("Another Odoo wait/handoff must settle before entering a second conflicting queue")
                valid_meta, meta = self._read_metadata(item)
                if valid_meta and meta:
                    m_sid = meta.get("session_id")
                    m_iid = meta.get("instance_id") or DEFAULT_INSTANCE_ID
                    if m_sid == session_id and m_iid == instance_id:
                        raise ValueError(
                            f"Hold-and-wait rejected: session already holds resource '{res_name}', cannot queue for '{requesting_res}'"
                        )

    def acquire(
        self,
        resource: str,
        session_id: str,
        title: Optional[str] = None,
        owner_pid: Optional[int] = None,
        host: Optional[str] = None,
        source_root: Optional[str] = None,
        instance_id: Optional[str] = None,
        instance_label: Optional[str] = None,
        resume_task: Optional[str] = None,
        reason: Optional[str] = None,
        ttl_sec: Optional[int] = None,
        lease_ttl_ms: Optional[int] = None,
        auto_release_on_idle: bool = True,
    ) -> Tuple[str, str, Dict[str, Any]]:
        """Acquire lock atomically. Returns (status, message, data). status: 'acquired' | 'queued'."""
        valid_res = validate_resource_name(resource)
        if not session_id or not str(session_id).strip():
            raise ValueError("session_id is required to acquire lock")

        inst_id = instance_id or self.instance_id
        inst_lbl = instance_label or self.instance_label
        has_explicit_ttl = ttl_sec is not None or lease_ttl_ms is not None
        resolved_ttl = _normalize_ttl_sec(ttl_sec, lease_ttl_ms, DEFAULT_LEASE_TTL_SEC)
        auto_rel_flag = bool(auto_release_on_idle)

        with self._transaction():
            lock_dir = self._lock_dir(valid_res)
            preexisting = lock_dir.exists()
            lock_dir.mkdir(parents=True, exist_ok=True)

            valid_meta, meta = self._read_metadata(lock_dir)
            valid_h, handoff = self._read_handoff(lock_dir)
            queue = self._read_queue(lock_dir)

            if valid_meta and meta:
                # 已处于 held 状态
                m_sid = meta.get("session_id")
                m_iid = meta.get("instance_id") or DEFAULT_INSTANCE_ID
                if m_sid == session_id and m_iid == inst_id:
                    # 同 session 同 instance 幂等获取：同时续期心跳与租约
                    now_dt = _now_dt()
                    now_iso = now_dt.isoformat()
                    effective_ttl = (
                        resolved_ttl
                        if has_explicit_ttl
                        else _normalize_ttl_sec(meta.get("ttl_sec"), None, DEFAULT_LEASE_TTL_SEC)
                    )
                    if not meta.get("acquired_at"):
                        meta["acquired_at"] = meta.get("created") or now_iso
                    meta["last_heartbeat_at"] = now_iso
                    meta["expires_at"] = (
                        now_dt + datetime.timedelta(seconds=effective_ttl)
                    ).isoformat()
                    meta["ttl_sec"] = effective_ttl
                    meta["auto_release_on_idle"] = auto_rel_flag if has_explicit_ttl or "auto_release_on_idle" not in meta else bool(auto_release_on_idle)
                    self._write_metadata(lock_dir, meta)
                    self._bump_revision()
                    return (
                        "acquired",
                        "Lock already acquired by current session (idempotent)",
                        meta,
                    )

                # 产生冲突：检查 Hold-and-wait 死锁防范
                self._check_hold_and_wait(valid_res, session_id, inst_id)

                # 检查是否已在队列中
                for q_item in queue:
                    if (
                        q_item.get("session_id") == session_id
                        and q_item.get("instance_id") == inst_id
                    ):
                        return (
                            "queued",
                            f"Already in queue at position {q_item.get('sequence', 1)}",
                            q_item,
                        )

                # 追加进 FIFO 队列
                q_id = f"q-{uuid.uuid4().hex[:12]}"
                seq = len(queue) + 1
                q_entry = {
                    "resource": valid_res,
                    "queue_id": q_id,
                    "sequence": seq,
                    "session_id": session_id,
                    "title": resolve_session_title(session_id, title),
                    "host": resolve_host(host),
                    "owner_pid": resolve_owner_pid(owner_pid),
                    "instance_id": inst_id,
                    "instance_label": inst_lbl,
                    "resume_task": str(resume_task or "continue task"),
                    "reason": str(reason or ""),
                    "source_root": str(source_root or "/workspace/odoo"),
                    "enqueued_at": _now_iso(),
                    "auto_release_on_idle": auto_rel_flag,
                    **({"ttl_sec": resolved_ttl} if has_explicit_ttl else {}),
                }
                queue.append(q_entry)
                self._write_queue(lock_dir, queue)
                self._bump_revision()
                return (
                    "queued",
                    f"Contended: enqueued at position {seq}",
                    q_entry,
                )

            elif valid_h and handoff:
                # 处于 handoff 状态
                h_sid = handoff.get("session_id")
                h_iid = handoff.get("instance_id")
                if h_sid == session_id and h_iid == inst_id:
                    return (
                        "queued",
                        "Resource is reserved for current session in handoff, please ack",
                        handoff,
                    )

                self._check_hold_and_wait(valid_res, session_id, inst_id)

                for q_item in queue:
                    if (
                        q_item.get("session_id") == session_id
                        and q_item.get("instance_id") == inst_id
                    ):
                        return (
                            "queued",
                            f"Already in queue at position {q_item.get('sequence', 1)}",
                            q_item,
                        )

                q_id = f"q-{uuid.uuid4().hex[:12]}"
                seq = len(queue) + 1
                q_entry = {
                    "resource": valid_res,
                    "queue_id": q_id,
                    "sequence": seq,
                    "session_id": session_id,
                    "title": resolve_session_title(session_id, title),
                    "host": resolve_host(host),
                    "owner_pid": resolve_owner_pid(owner_pid),
                    "instance_id": inst_id,
                    "instance_label": inst_lbl,
                    "resume_task": str(resume_task or "continue task"),
                    "reason": str(reason or ""),
                    "source_root": str(source_root or "/workspace/odoo"),
                    "enqueued_at": _now_iso(),
                    "auto_release_on_idle": auto_rel_flag,
                    **({"ttl_sec": resolved_ttl} if has_explicit_ttl else {}),
                }
                queue.append(q_entry)
                self._write_queue(lock_dir, queue)
                self._bump_revision()
                return (
                    "queued",
                    f"Contended (handoff active): enqueued at position {seq}",
                    q_entry,
                )

            else:
                # 既无有效 metadata 也无有效 handoff
                # 检查是否存在损坏文件：fail-closed
                if (lock_dir / "metadata.json").exists():
                    raise ValueError(
                        "Blocked: lock directory exists but metadata is corrupt (fail-closed)"
                    )
                if (lock_dir / "handoff.json").exists():
                    raise ValueError(
                        "Blocked: lock directory exists but handoff is corrupt (fail-closed)"
                    )

                if preexisting:
                    raise ValueError("Blocked: pre-existing lock directory has no certified owner/handoff (fail-closed)")
                # 当前为空闲状态，直接获取 held 锁
                token = uuid.uuid4().hex
                gen = self._next_generation()
                resolved_title = resolve_session_title(session_id, title)
                resolved_pid = resolve_owner_pid(owner_pid)
                resolved_host = resolve_host(host)

                now_dt = _now_dt()
                now_iso = now_dt.isoformat()
                expires_iso = (
                    now_dt + datetime.timedelta(seconds=resolved_ttl)
                ).isoformat()
                meta_data = {
                    "resource": valid_res,
                    "session_id": session_id,
                    "title": resolved_title,
                    "host": resolved_host,
                    "owner_pid": resolved_pid,
                    "created": now_iso,
                    "acquired_at": now_iso,
                    "last_heartbeat_at": now_iso,
                    "expires_at": expires_iso,
                    "ttl_sec": resolved_ttl,
                    "auto_release_on_idle": auto_rel_flag,
                    "source_root": str(source_root or "/workspace/odoo"),
                    "instance_id": inst_id,
                    "instance_label": inst_lbl,
                    "token": token,
                    "generation": gen,
                    "legacy": False,
                }
                self._write_metadata(lock_dir, meta_data)
                self._bump_revision()
                return "acquired", "Lock acquired successfully", meta_data

    def release(
        self,
        resource: str,
        session_id: str,
        instance_id: Optional[str] = None,
        token: Optional[str] = None,
        generation: Optional[int] = None,
    ) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        """Release lock safely. Non-owner release is strictly rejected."""
        valid_res = validate_resource_name(resource)
        if not session_id or not str(session_id).strip():
            raise ValueError("session_id is required to release lock")

        inst_id = instance_id or self.instance_id

        with self._transaction():
            lock_dir = self._lock_dir(valid_res)
            if not lock_dir.exists():
                return True, "Lock does not exist (already free)", None

            valid_meta, meta = self._read_metadata(lock_dir)
            if not valid_meta or not meta:
                return (
                    False,
                    "Refused: lock metadata missing or corrupt, cannot verify owner (fail-closed)",
                    None,
                )

            meta_sid = meta.get("session_id")
            meta_iid = meta.get("instance_id") or DEFAULT_INSTANCE_ID
            is_legacy = (
                meta.get("legacy", False)
                or not meta.get("instance_id")
                or not meta.get("token")
            )

            if is_legacy:
                # 兼容旧锁释放契约：同 instance 且同 SID 允许释放；foreign instance 同 SID 必须拒绝！
                if inst_id != meta_iid:
                    return (
                        False,
                        f"Refused: foreign instance '{inst_id}' with same session ID cannot release legacy lock",
                        None,
                    )
                if session_id != meta_sid:
                    return (
                        False,
                        f"Refused: lock is held by '{meta.get('title') or '未命名会话（标题尚未生成）'}', cannot release",
                        None,
                    )
            else:
                # 新锁：必须同时存在且精确匹配 instance + SID + token + generation
                if not token or str(token).strip() == "":
                    return (
                        False,
                        "Refused: token is required to release non-legacy lock",
                        None,
                    )
                if generation is None:
                    return (
                        False,
                        "Refused: generation is required to release non-legacy lock",
                        None,
                    )
                try:
                    gen_int = int(generation)
                except (ValueError, TypeError):
                    return (
                        False,
                        "Refused: invalid generation format",
                        None,
                    )

                if inst_id != meta_iid:
                    return (
                        False,
                        f"Refused: lock belongs to instance '{meta_iid}', not '{inst_id}'",
                        None,
                    )
                if session_id != meta_sid:
                    return (
                        False,
                        f"Refused: lock is held by session '{meta_sid}'",
                        None,
                    )
                if str(token).strip() != str(meta.get("token", "")).strip():
                    return False, "Refused: token mismatch", None
                if gen_int != int(meta.get("generation", 0)):
                    return (
                        False,
                        f"Refused: generation mismatch (expected {meta.get('generation')}, got {gen_int})",
                        None,
                    )

            # 释放成功：检查队列调度 handoff
            try:
                queue = self._read_queue(lock_dir)
            except Exception as e:
                return (
                    False,
                    f"Refused: lock queue is corrupt ({e}), fail-closed to prevent queue loss",
                    None,
                )

            if queue:
                handoff_data = self._promote_next_waiter_locked(valid_res, lock_dir, queue)

                # 删除旧 metadata.json
                meta_file = self._metadata_path(lock_dir)
                if meta_file.exists():
                    self._mark_mutated()
                    meta_file.unlink()

                self._bump_revision()
                return (
                    True,
                    f"Lock released and handoff scheduled for session '{handoff_data['session_id']}'",
                    handoff_data,
                )
            else:
                # 队列为空，彻底释放清理目录
                self._clean_lock_dir(lock_dir)
                self._bump_revision()
                return True, "Lock released successfully", None

    def ack(
        self,
        resource: str,
        session_id: str,
        instance_id: Optional[str] = None,
        handoff_id: Optional[str] = None,
        token: Optional[str] = None,
        generation: Optional[int] = None,
    ) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        """Acknowledge handoff and transition lock to held."""
        valid_res = validate_resource_name(resource)
        if not session_id or not str(session_id).strip():
            raise ValueError("session_id is required to ack handoff")

        if not handoff_id or str(handoff_id).strip() == "":
            return False, "Refused: handoff_id is required to ack handoff", None
        if not token or str(token).strip() == "":
            return False, "Refused: token is required to ack handoff", None
        if generation is None:
            return False, "Refused: generation is required to ack handoff", None
        try:
            gen_int = int(generation)
        except (ValueError, TypeError):
            return False, "Refused: invalid generation format", None

        inst_id = instance_id or self.instance_id

        with self._transaction():
            lock_dir = self._lock_dir(valid_res)
            if not lock_dir.exists():
                return False, "Resource is not locked or in handoff state", None

            valid_h, handoff = self._read_handoff(lock_dir)
            if not valid_h or not handoff:
                return False, "Resource is not in handoff state", None

            if handoff.get("handoff_id") != handoff_id:
                return (
                    False,
                    f"Handoff ID mismatch: expected '{handoff.get('handoff_id')}', got '{handoff_id}'",
                    None,
                )

            if handoff.get("token") != token:
                return False, "Handoff token mismatch", None

            if int(handoff.get("generation", 0)) != gen_int:
                return (
                    False,
                    f"Handoff generation mismatch: expected {handoff.get('generation')}, got {gen_int}",
                    None,
                )

            if handoff.get("session_id") != session_id:
                return (
                    False,
                    f"Handoff target session mismatch: expected '{handoff.get('session_id')}', got '{session_id}'",
                    None,
                )

            if handoff.get("instance_id") != inst_id:
                return (
                    False,
                    f"Handoff target instance mismatch: expected '{handoff.get('instance_id')}', got '{inst_id}'",
                    None,
                )

            # 转换为 held 状态
            now_dt = _now_dt()
            now_iso = now_dt.isoformat()
            resolved_ttl = _normalize_ttl_sec(handoff.get("ttl_sec"), None, DEFAULT_LEASE_TTL_SEC)
            meta = {
                "resource": valid_res,
                "session_id": handoff["session_id"],
                "title": handoff.get("title", ""),
                "host": handoff.get("host", ""),
                "owner_pid": handoff.get("owner_pid", 0),
                "created": now_iso,
                "acquired_at": now_iso,
                "last_heartbeat_at": now_iso,
                "expires_at": (now_dt + datetime.timedelta(seconds=resolved_ttl)).isoformat(),
                "ttl_sec": resolved_ttl,
                "auto_release_on_idle": bool(handoff.get("auto_release_on_idle", True)),
                "source_root": handoff.get("source_root", "/workspace/odoo"),
                "instance_id": handoff["instance_id"],
                "instance_label": handoff.get("instance_label", ""),
                "token": handoff["token"],
                "generation": handoff["generation"],
                "legacy": False,
            }
            self._write_metadata(lock_dir, meta)

            h_file = self._handoff_path(lock_dir)
            if h_file.exists():
                self._mark_mutated()
                h_file.unlink()

            self._bump_revision()
            return True, "Handoff acknowledged and converted to held", meta

    def cancel(
        self,
        resource: str,
        session_id: str,
        instance_id: Optional[str] = None,
        queue_id: Optional[str] = None,
        handoff_id: Optional[str] = None,
    ) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        """Cancel queued wait or unaccepted handoff only. NEVER cancels held business locks."""
        valid_res = validate_resource_name(resource)
        if not session_id or not str(session_id).strip():
            raise ValueError("session_id is required to cancel")

        inst_id = instance_id or self.instance_id

        with self._transaction():
            lock_dir = self._lock_dir(valid_res)
            if not lock_dir.exists():
                return False, "Resource lock directory does not exist", None

            valid_meta, meta = self._read_metadata(lock_dir)
            valid_h, handoff = self._read_handoff(lock_dir)
            queue = self._read_queue(lock_dir)

            # 1. 尝试从 queue 中取消
            target_q_idx = -1
            for idx, q_item in enumerate(queue):
                if handoff_id or q_item.get("session_id") != session_id or q_item.get("instance_id") != inst_id:
                    continue
                if queue_id and q_item.get("queue_id") == queue_id:
                    target_q_idx = idx
                    break
                elif not queue_id:
                    target_q_idx = idx
                    break

            if target_q_idx >= 0:
                removed_q = queue.pop(target_q_idx)
                for i, q in enumerate(queue):
                    q["sequence"] = i + 1
                self._write_queue(lock_dir, queue)
                if not valid_meta and not valid_h and not queue:
                    self._clean_lock_dir(lock_dir)
                self._bump_revision()
                return (
                    True,
                    f"Cancelled queue entry {removed_q.get('queue_id')}",
                    removed_q,
                )

            # 2. 检查是否取消未确认的 handoff
            if valid_h and handoff:
                target_match = False
                target_match = (
                    not queue_id
                    and handoff.get("session_id") == session_id
                    and handoff.get("instance_id") == inst_id
                    and (not handoff_id or handoff.get("handoff_id") == handoff_id)
                )

                if target_match:
                    h_file = self._handoff_path(lock_dir)
                    if h_file.exists():
                        self._mark_mutated()
                        h_file.unlink()

                    if queue:
                        next_handoff = self._promote_next_waiter_locked(valid_res, lock_dir, queue)
                        self._bump_revision()
                        return (
                            True,
                            f"Cancelled handoff and scheduled next waiter '{next_handoff['session_id']}'",
                            next_handoff,
                        )
                    else:
                        if not valid_meta:
                            self._clean_lock_dir(lock_dir)
                        self._bump_revision()
                        return True, "Cancelled handoff (no more waiters)", None

            # 3. 如果当前处于 held 状态：绝对禁止取消业务持锁！
            if valid_meta and meta:
                return (
                    False,
                    "Cannot cancel held business lock; release must be used instead",
                    None,
                )

            return False, "No matching queue or handoff found to cancel", None

    def renew(
        self,
        resource: str,
        session_id: str,
        instance_id: Optional[str] = None,
        token: Optional[str] = None,
        generation: Optional[int] = None,
        ttl_sec: Optional[int] = None,
        lease_ttl_ms: Optional[int] = None,
    ) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        """Renew lease heartbeat and expiration for an actively held lock."""
        valid_res = validate_resource_name(resource)
        if not session_id or not str(session_id).strip():
            raise ValueError("session_id is required to renew lock")

        inst_id = instance_id or self.instance_id
        has_explicit_ttl = ttl_sec is not None or lease_ttl_ms is not None
        explicit_ttl = _normalize_ttl_sec(ttl_sec, lease_ttl_ms, DEFAULT_LEASE_TTL_SEC) if has_explicit_ttl else None

        with self._transaction():
            lock_dir = self._lock_dir(valid_res)
            if not lock_dir.exists():
                return False, "Refused: lock does not exist or has expired", None

            valid_meta, meta = self._read_metadata(lock_dir)
            if not valid_meta or not meta:
                return False, "Refused: resource is not in held state", None

            meta_sid = meta.get("session_id")
            meta_iid = meta.get("instance_id") or DEFAULT_INSTANCE_ID
            if inst_id != meta_iid:
                return (
                    False,
                    f"Refused: lock belongs to instance '{meta_iid}', not '{inst_id}'",
                    None,
                )
            if session_id != meta_sid:
                return (
                    False,
                    f"Refused: lock is held by session '{meta_sid}'",
                    None,
                )

            if token is not None:
                tok_str = str(token).strip()
                if not tok_str or tok_str != str(meta.get("token", "")).strip():
                    return False, "Refused: token mismatch", None

            if generation is not None:
                try:
                    gen_int = int(generation)
                except (ValueError, TypeError):
                    return False, "Refused: invalid generation format", None
                if gen_int != int(meta.get("generation", 0)):
                    return (
                        False,
                        f"Refused: generation mismatch (expected {meta.get('generation')}, got {gen_int})",
                        None,
                    )

            now_dt = _now_dt()
            now_iso = now_dt.isoformat()
            effective_ttl = (
                explicit_ttl
                if explicit_ttl is not None
                else _normalize_ttl_sec(meta.get("ttl_sec"), None, DEFAULT_LEASE_TTL_SEC)
            )
            if not meta.get("acquired_at"):
                meta["acquired_at"] = meta.get("created") or now_iso
            meta["last_heartbeat_at"] = now_iso
            meta["expires_at"] = (
                now_dt + datetime.timedelta(seconds=effective_ttl)
            ).isoformat()
            meta["ttl_sec"] = effective_ttl
            if "auto_release_on_idle" not in meta:
                meta["auto_release_on_idle"] = True

            self._write_metadata(lock_dir, meta)
            self._bump_revision()
            return True, "Lock lease renewed", meta

    def release_by_session(
        self,
        session_id: str,
        instance_id: Optional[str] = None,
        resource: Optional[str] = None,
        only_if_auto_release: bool = False,
    ) -> Tuple[bool, str, Dict[str, Any]]:
        """Release held locks owned by (session_id, instance_id), optionally filtering by auto_release_on_idle."""
        if not session_id or not str(session_id).strip():
            raise ValueError("session_id is required for release_by_session")

        target_res = validate_resource_name(resource) if resource else None
        inst_id = instance_id or self.instance_id

        with self._transaction():
            released: List[str] = []
            skipped: List[str] = []
            handoffs: List[Dict[str, Any]] = []

            if self.state_root.is_dir():
                for item in sorted(self.state_root.iterdir()):
                    if (
                        not item.is_dir()
                        or not item.name.endswith(".lock")
                        or item.name == ".txn.lock"
                    ):
                        continue
                    res_name = item.name[:-5]
                    if target_res and res_name != target_res:
                        continue
                    valid_meta, meta = self._read_metadata(item)
                    if not valid_meta or not meta:
                        continue
                    meta_sid = meta.get("session_id")
                    meta_iid = meta.get("instance_id") or DEFAULT_INSTANCE_ID
                    if meta_sid != session_id or meta_iid != inst_id:
                        continue

                    auto_rel = bool(meta.get("auto_release_on_idle", True))
                    if only_if_auto_release and not auto_rel:
                        skipped.append(res_name)
                        continue

                    try:
                        queue = self._read_queue(item)
                    except Exception:
                        skipped.append(res_name)
                        continue

                    if queue:
                        handoff_data = self._promote_next_waiter_locked(res_name, item, queue)
                        meta_file = self._metadata_path(item)
                        if meta_file.exists():
                            self._mark_mutated()
                            meta_file.unlink()
                        handoffs.append(handoff_data)
                    else:
                        self._clean_lock_dir(item)

                    released.append(res_name)

            if released:
                self._bump_revision()

            return (
                True,
                f"Released {len(released)} lock(s) for session '{session_id}'",
                {"released": released, "skipped": skipped, "handoffs": handoffs},
            )

    def force_release(
        self,
        resource: str,
        actor: Optional[Dict[str, Any]] = None,
        reason: Optional[str] = None,
    ) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        """Admin force release of a resource: clears held/handoff, bumps generation+revision, promotes next waiter."""
        valid_res = validate_resource_name(resource)
        audit_parts: List[str] = []
        if reason and str(reason).strip():
            audit_parts.append(str(reason).strip()[:500])
        if isinstance(actor, dict):
            a_name = actor.get("sessionName") or actor.get("sessionId")
            if a_name and str(a_name).strip():
                audit_parts.append(f"actor={str(a_name).strip()[:120]}")
        audit_note = "; ".join(audit_parts) if audit_parts else "admin force release"

        with self._transaction():
            lock_dir = self._lock_dir(valid_res)
            if not lock_dir.exists():
                return True, f"Resource '{valid_res}' is already free ({audit_note})", None

            try:
                queue = self._read_queue(lock_dir)
            except Exception as e:
                return (
                    False,
                    f"Refused: lock queue is corrupt ({e}), fail-closed to prevent queue loss",
                    None,
                )

            meta_file = self._metadata_path(lock_dir)
            h_file = self._handoff_path(lock_dir)
            if meta_file.exists():
                self._mark_mutated()
                meta_file.unlink()
            if h_file.exists():
                self._mark_mutated()
                h_file.unlink()

            if queue:
                handoff_data = self._promote_next_waiter_locked(valid_res, lock_dir, queue)
                self._bump_revision()
                return (
                    True,
                    f"Force-released '{valid_res}' ({audit_note}) and scheduled handoff for '{handoff_data['session_id']}'",
                    handoff_data,
                )
            else:
                self._next_generation()
                self._clean_lock_dir(lock_dir)
                self._bump_revision()
                return True, f"Force-released '{valid_res}' ({audit_note})", None

    def get_snapshot(self) -> Dict[str, Any]:
        """Produce full OdooLanSnapshot matching OdooLanSnapshot TypeScript interface under transaction protection."""
        with self._transaction():
            resources: List[Dict[str, Any]] = []
            if self.state_root.is_dir():
                for item in sorted(self.state_root.iterdir()):
                    if (
                        item.is_dir()
                        and item.name.endswith(".lock")
                        and item.name != ".txn.lock"
                    ):
                        res_name = item.name[:-5]
                        valid_meta, meta = self._read_metadata(item)
                        valid_h, handoff = self._read_handoff(item)
                        try:
                            queue = self._read_queue(item)
                        except Exception as q_err:
                            resources.append(
                                {
                                    "resource": res_name,
                                    "status": "unknown",
                                    "queue": [],
                                    "error": f"queue corrupt: {q_err}",
                                }
                            )
                            continue

                        queue_dtos = []
                        for q in queue:
                            queue_dtos.append(
                                {
                                    "sessionId": q.get("session_id", ""),
                                    "sessionName": q.get("title", ""),
                                    "ownerPid": q.get("owner_pid", 0),
                                    "sourceRoot": q.get("source_root"),
                                    "instanceId": q.get("instance_id", DEFAULT_INSTANCE_ID),
                                    "instanceLabel": q.get(
                                        "instance_label", DEFAULT_INSTANCE_LABEL
                                    ),
                                    "queueId": q.get("queue_id", ""),
                                    "sequence": q.get("sequence", 0),
                                    "resumeTask": q.get("resume_task", ""),
                                    "reason": q.get("reason"),
                                    "enqueuedAt": q.get("enqueued_at", ""),
                                }
                            )

                        if valid_meta and meta:
                            owner_dto: Dict[str, Any] = {
                                "sessionId": meta.get("session_id", ""),
                                "sessionName": meta.get("title", ""),
                                "ownerPid": meta.get("owner_pid", 0),
                                "sourceRoot": meta.get("source_root"),
                                "instanceId": meta.get("instance_id")
                                or DEFAULT_INSTANCE_ID,
                                "instanceLabel": meta.get("instance_label")
                                or DEFAULT_INSTANCE_LABEL,
                                "token": meta.get("token"),
                                "generation": meta.get("generation"),
                                "legacy": bool(
                                    meta.get("legacy", False)
                                    or not meta.get("instance_id")
                                    or not meta.get("token")
                                ),
                            }
                            if meta.get("acquired_at") or meta.get("created"):
                                owner_dto["acquiredAt"] = meta.get("acquired_at") or meta.get("created")
                            if meta.get("expires_at"):
                                owner_dto["expiresAt"] = meta.get("expires_at")
                            if meta.get("last_heartbeat_at"):
                                owner_dto["lastHeartbeatAt"] = meta.get("last_heartbeat_at")
                            if "auto_release_on_idle" in meta:
                                owner_dto["autoReleaseOnIdle"] = bool(meta.get("auto_release_on_idle"))
                            resources.append(
                                {
                                    "resource": res_name,
                                    "status": "held",
                                    "owner": owner_dto,
                                    "queue": queue_dtos,
                                }
                            )
                        elif valid_h and handoff:
                            handoff_dto: Dict[str, Any] = {
                                "sessionId": handoff.get("session_id", ""),
                                "sessionName": handoff.get("title", ""),
                                "ownerPid": handoff.get("owner_pid", 0),
                                "sourceRoot": handoff.get("source_root"),
                                "instanceId": handoff.get(
                                    "instance_id", DEFAULT_INSTANCE_ID
                                ),
                                "instanceLabel": handoff.get(
                                    "instance_label", DEFAULT_INSTANCE_LABEL
                                ),
                                "token": handoff.get("token", ""),
                                "generation": handoff.get("generation", 1),
                                "handoffId": handoff.get("handoff_id", ""),
                                "resumeTask": handoff.get("resume_task", ""),
                                "createdAt": handoff.get("created_at", ""),
                            }
                            if handoff.get("expires_at"):
                                handoff_dto["expiresAt"] = handoff.get("expires_at")
                            if "auto_release_on_idle" in handoff:
                                handoff_dto["autoReleaseOnIdle"] = bool(handoff.get("auto_release_on_idle"))
                            resources.append(
                                {
                                    "resource": res_name,
                                    "status": "handoff",
                                    "handoff": handoff_dto,
                                    "queue": queue_dtos,
                                }
                            )
                        else:
                            if (item / "metadata.json").exists() or (
                                item / "handoff.json"
                            ).exists():
                                resources.append(
                                    {
                                        "resource": res_name,
                                        "status": "unknown",
                                        "queue": queue_dtos,
                                        "error": "metadata or handoff file corrupt",
                                    }
                                )
                            elif queue:
                                resources.append(
                                    {
                                        "resource": res_name,
                                        "status": "unknown",
                                        "queue": queue_dtos,
                                        "error": "queue exists but neither owner nor handoff present",
                                    }
                                )

            return {
                "protocol": PROTOCOL_VERSION,
                "version": 1,
                "revision": self._get_revision(),
                "updatedAt": _now_iso(),
                "resources": resources,
            }

    def status(
        self, resource: Optional[str] = None, current_session: Optional[str] = None
    ) -> Dict[str, Any]:
        """Check status of a single resource or all active locks (legacy CLI view)."""
        with self._transaction():
            return self._status_locked(resource=resource, current_session=current_session)

    def _status_locked(
        self, resource: Optional[str] = None, current_session: Optional[str] = None
    ) -> Dict[str, Any]:
        if resource:
            valid_res = validate_resource_name(resource)
            lock_dir = self._lock_dir(valid_res)
            if not lock_dir.exists():
                return {
                    "resource": valid_res,
                    "status": "free",
                    "locked": False,
                }
            valid_meta, meta = self._read_metadata(lock_dir)
            valid_h, handoff = self._read_handoff(lock_dir)
            queue = self._read_queue(lock_dir)

            if valid_meta and meta:
                is_owner = (
                    (meta.get("session_id") == current_session)
                    if current_session
                    else False
                )
                return {
                    "resource": valid_res,
                    "status": "locked",
                    "locked": True,
                    "is_owner": is_owner,
                    "metadata": meta,
                    "queue_length": len(queue),
                }
            elif valid_h and handoff:
                return {
                    "resource": valid_res,
                    "status": "handoff",
                    "locked": True,
                    "handoff": handoff,
                    "queue_length": len(queue),
                }
            return {
                "resource": valid_res,
                "status": "unknown",
                "locked": True,
                "blocked": True,
                "error": "lock directory exists but metadata missing or corrupt",
            }

        results: List[Dict[str, Any]] = []
        if self.state_root.is_dir():
            for item in sorted(self.state_root.iterdir()):
                if (
                    item.is_dir()
                    and item.name.endswith(".lock")
                    and item.name != ".txn.lock"
                ):
                    res_name = item.name[:-5]
                    valid_meta, meta = self._read_metadata(item)
                    valid_h, handoff = self._read_handoff(item)
                    queue = self._read_queue(item)
                    if valid_meta and meta:
                        is_owner = (
                            (meta.get("session_id") == current_session)
                            if current_session
                            else False
                        )
                        results.append(
                            {
                                "resource": res_name,
                                "status": "locked",
                                "locked": True,
                                "is_owner": is_owner,
                                "metadata": meta,
                                "queue_length": len(queue),
                            }
                        )
                    elif valid_h and handoff:
                        results.append(
                            {
                                "resource": res_name,
                                "status": "handoff",
                                "locked": True,
                                "handoff": handoff,
                                "queue_length": len(queue),
                            }
                        )
                    else:
                        results.append(
                            {
                                "resource": res_name,
                                "status": "unknown",
                                "locked": True,
                                "blocked": True,
                                "error": "metadata missing or corrupt",
                            }
                        )
        return {
            "state_root": str(self.state_root),
            "locks": results,
            "total_locked": len(results),
        }


def _sanitize_instance_override(value: Any, fallback: str) -> str:
    if isinstance(value, str):
        cleaned = value.strip()
        if cleaned and len(cleaned) <= 128 and "\n" not in cleaned and "\r" not in cleaned:
            return cleaned
    return fallback


def _dispatch_rpc_command(
    manager: AddonLockManager,
    cmd: Dict[str, Any],
    allow_client_instance: bool = False,
    header_instance_id: Optional[str] = None,
    header_instance_label: Optional[str] = None,
) -> Tuple[bool, Any, Optional[str]]:
    """Shared RPC command dispatcher for stdio `serve` and HTTP `serve-http`.

    Returns:
        (ok, result_or_None, error_or_None)
    """
    action = cmd.get("action")
    actor = cmd.get("actor") or {}
    if not isinstance(actor, dict):
        return False, None, "actor must be an object"

    if allow_client_instance:
        raw_iid = cmd.get("instanceId") or actor.get("instanceId") or header_instance_id
        raw_lbl = cmd.get("instanceLabel") or actor.get("instanceLabel") or header_instance_label
        inst_id = _sanitize_instance_override(raw_iid, manager.instance_id)
        inst_lbl = _sanitize_instance_override(raw_lbl, manager.instance_label)
    else:
        inst_id = manager.instance_id
        inst_lbl = manager.instance_label

    sid = actor.get("sessionId")
    sname = actor.get("sessionName")
    pid = actor.get("ownerPid")
    sroot = actor.get("sourceRoot")

    if action == "status":
        snap = manager.get_snapshot()
        return True, snap, None
    elif action == "acquire":
        res = cmd.get("resource")
        if not res:
            raise ValueError("resource is required for acquire")
        if not sid:
            raise ValueError("actor.sessionId is required for acquire")
        auto_rel_raw = cmd.get("autoReleaseOnIdle")
        if auto_rel_raw is not None and not isinstance(auto_rel_raw, bool):
            raise ValueError("autoReleaseOnIdle must be boolean")
        auto_rel = True if auto_rel_raw is None else auto_rel_raw
        ttl_sec = cmd.get("leaseTtlSec") if cmd.get("leaseTtlSec") is not None else cmd.get("ttlSec")
        lease_ttl_ms = cmd.get("leaseTtlMs")

        status_val, msg_val, data_val = manager.acquire(
            resource=res,
            session_id=sid,
            title=sname,
            owner_pid=pid,
            source_root=sroot,
            instance_id=inst_id,
            instance_label=inst_lbl,
            resume_task=cmd.get("resumeTask") or DEFAULT_RESUME_TASK,
            reason=cmd.get("reason"),
            ttl_sec=ttl_sec,
            lease_ttl_ms=lease_ttl_ms,
            auto_release_on_idle=auto_rel,
        )
        snap = manager.get_snapshot()
        result_payload: Dict[str, Any] = {
            "status": status_val,
            "resource": res,
            "snapshot": snap,
        }
        if status_val == "acquired":
            result_payload["token"] = data_val.get("token")
            result_payload["generation"] = data_val.get("generation")
            result_payload["legacy"] = data_val.get("legacy", False)
            if data_val.get("expires_at"):
                result_payload["expiresAt"] = data_val.get("expires_at")
            if data_val.get("last_heartbeat_at"):
                result_payload["lastHeartbeatAt"] = data_val.get("last_heartbeat_at")
        elif status_val == "queued":
            result_payload["queueId"] = data_val.get("queue_id")
            result_payload["position"] = data_val.get("sequence")
        return True, result_payload, None
    elif action == "release":
        res = cmd.get("resource")
        if not res:
            raise ValueError("resource is required for release")
        if not sid:
            raise ValueError("actor.sessionId is required for release")
        ok, msg_val, h_data = manager.release(
            resource=res,
            session_id=sid,
            instance_id=inst_id,
            token=cmd.get("token"),
            generation=cmd.get("generation"),
        )
        if not ok:
            return False, None, msg_val
        snap = manager.get_snapshot()
        return True, {
            "status": "released",
            "resource": res,
            "snapshot": snap,
        }, None
    elif action == "ack":
        res = cmd.get("resource")
        if not res:
            raise ValueError("resource is required for ack")
        if not sid:
            raise ValueError("actor.sessionId is required for ack")
        hid = cmd.get("handoffId")
        tok = cmd.get("token")
        gen = cmd.get("generation")
        ok, msg_val, m_data = manager.ack(
            resource=res,
            session_id=sid,
            instance_id=inst_id,
            handoff_id=hid,
            token=tok,
            generation=gen,
        )
        if not ok:
            return False, None, msg_val
        snap = manager.get_snapshot()
        return True, {
            "status": "acknowledged",
            "resource": res,
            "token": m_data.get("token") if m_data else tok,
            "generation": m_data.get("generation") if m_data else gen,
            "snapshot": snap,
        }, None
    elif action == "cancel":
        res = cmd.get("resource")
        if not res:
            raise ValueError("resource is required for cancel")
        if not sid:
            raise ValueError("actor.sessionId is required for cancel")
        qid = cmd.get("queueId")
        hid = cmd.get("handoffId")
        ok, msg_val, c_data = manager.cancel(
            resource=res,
            session_id=sid,
            instance_id=inst_id,
            queue_id=qid,
            handoff_id=hid,
        )
        if not ok:
            return False, None, msg_val
        snap = manager.get_snapshot()
        return True, {
            "status": "cancelled",
            "resource": res,
            "queueId": qid or (c_data.get("queue_id") if c_data else None),
            "snapshot": snap,
        }, None
    elif action == "renew":
        res = cmd.get("resource")
        if not res:
            raise ValueError("resource is required for renew")
        if not sid:
            raise ValueError("actor.sessionId is required for renew")
        ttl_sec = cmd.get("leaseTtlSec") if cmd.get("leaseTtlSec") is not None else cmd.get("ttlSec")
        lease_ttl_ms = cmd.get("leaseTtlMs")
        ok, msg_val, m_data = manager.renew(
            resource=res,
            session_id=sid,
            instance_id=inst_id,
            token=cmd.get("token"),
            generation=cmd.get("generation"),
            ttl_sec=ttl_sec,
            lease_ttl_ms=lease_ttl_ms,
        )
        if not ok:
            return False, None, msg_val
        snap = manager.get_snapshot()
        return True, {
            "status": "renewed",
            "resource": res,
            "token": m_data.get("token") if m_data else cmd.get("token"),
            "generation": m_data.get("generation") if m_data else cmd.get("generation"),
            "expiresAt": m_data.get("expires_at") if m_data else None,
            "lastHeartbeatAt": m_data.get("last_heartbeat_at") if m_data else None,
            "snapshot": snap,
        }, None
    elif action == "release_by_session":
        if not sid:
            raise ValueError("actor.sessionId is required for release_by_session")
        only_if_auto = cmd.get("onlyIfAutoRelease")
        if only_if_auto is not None and not isinstance(only_if_auto, bool):
            raise ValueError("onlyIfAutoRelease must be boolean")
        ok, msg_val, info = manager.release_by_session(
            session_id=sid,
            instance_id=inst_id,
            resource=cmd.get("resource"),
            only_if_auto_release=bool(only_if_auto) if only_if_auto is not None else False,
        )
        if not ok:
            return False, None, msg_val
        snap = manager.get_snapshot()
        return True, {
            "status": "released",
            "resource": cmd.get("resource"),
            "released": info.get("released", []),
            "snapshot": snap,
        }, None
    elif action == "force_release":
        res = cmd.get("resource")
        if not res:
            raise ValueError("resource is required for force_release")
        ok, msg_val, _h_data = manager.force_release(
            resource=res,
            actor=actor if actor else None,
            reason=cmd.get("reason"),
        )
        if not ok:
            return False, None, msg_val
        snap = manager.get_snapshot()
        return True, {
            "status": "released",
            "resource": res,
            "forced": True,
            "snapshot": snap,
        }, None
    elif action == "reap_expired":
        reaped_count = manager.reap_expired()
        snap = manager.get_snapshot()
        return True, {
            "status": "reaped",
            "reaped": reaped_count,
            "snapshot": snap,
        }, None
    else:
        return False, None, f"Unknown action: '{action}'"


def run_serve(manager: AddonLockManager) -> None:
    """Run persistent JSON-lines stdio server."""
    out_lock = threading.Lock()

    def send_line(obj: Dict[str, Any]) -> None:
        raw = json.dumps(obj, ensure_ascii=False)
        data = (raw + "\n").encode("utf-8")
        if len(data) > FRAME_LIMIT_BYTES:
            err_resp = {
                "id": obj.get("id"),
                "ok": False,
                "error": "Frame size exceeds 1MiB limit",
            }
            data = (json.dumps(err_resp, ensure_ascii=False) + "\n").encode("utf-8")
        with out_lock:
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()

    last_rev = manager._get_revision()
    stop_event = threading.Event()

    def monitor_thread() -> None:
        nonlocal last_rev
        ticks = 0
        while not stop_event.is_set():
            time.sleep(0.15)
            ticks += 1
            try:
                if ticks % 4 == 0:
                    manager.reap_expired()
                curr_rev = manager._get_revision()
                if curr_rev != last_rev:
                    last_rev = curr_rev
                    snap = manager.get_snapshot()
                    send_line({"event": "changed", "snapshot": snap})
            except Exception:
                pass

    t = threading.Thread(target=monitor_thread, daemon=True)
    t.start()

    try:
        while True:
            line_bytes = sys.stdin.buffer.readline()
            if not line_bytes:
                break
            if len(line_bytes) > FRAME_LIMIT_BYTES:
                send_line(
                    {
                        "id": None,
                        "ok": False,
                        "error": "Incoming frame exceeds 1MiB limit",
                    }
                )
                continue
            line = line_bytes.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception as e:
                send_line({"id": None, "ok": False, "error": f"Invalid JSON line: {e}"})
                continue

            req_id = msg.get("id")
            cmd = msg.get("command") or {}
            if not isinstance(cmd, dict):
                send_line({"id": req_id, "ok": False, "error": "Invalid command object"})
                continue

            try:
                ok, result_payload, err_msg = _dispatch_rpc_command(
                    manager, cmd, allow_client_instance=False
                )
                if ok:
                    last_rev = manager._get_revision()
                    send_line({"id": req_id, "ok": True, "result": result_payload})
                else:
                    send_line({"id": req_id, "ok": False, "error": err_msg})
            except Exception as e:
                send_line({"id": req_id, "ok": False, "error": str(e)})
    finally:
        stop_event.set()


def _resolve_http_server_token(
    token: Optional[str] = None, token_file: Optional[str] = None
) -> Optional[str]:
    if token is not None and str(token).strip():
        return str(token).strip()
    if token_file is not None and str(token_file).strip():
        tf = Path(str(token_file).strip()).resolve()
        if not tf.is_file():
            raise ValueError(f"HTTP auth token file does not exist: '{tf}'")
        val = tf.read_text(encoding="utf-8").strip()
        if not val:
            raise ValueError(f"HTTP auth token file is empty: '{tf}'")
        return val
    return None


def run_serve_http(
    manager: AddonLockManager,
    host: str = DEFAULT_HTTP_HOST,
    port: int = DEFAULT_HTTP_PORT,
    auth_token: Optional[str] = None,
) -> None:
    """Run stdlib HTTP authority server (no third-party dependencies)."""
    stop_event = threading.Event()

    class ReusableThreadingHTTPServer(ThreadingHTTPServer):
        allow_reuse_address = True
        daemon_threads = True

    class AuthorityHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Suppress noisy default stderr access logs per request
            return

        def _send_json(self, status_code: int, payload: Any) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _check_auth(self) -> bool:
            if not auth_token:
                return True
            auth_hdr = self.headers.get("Authorization") or ""
            if not auth_hdr.startswith("Bearer "):
                self._send_json(401, {"ok": False, "error": "Unauthorized"})
                return False
            provided = auth_hdr[7:].strip()
            if not provided or not hmac.compare_digest(
                provided.encode("utf-8"), auth_token.encode("utf-8")
            ):
                self._send_json(401, {"ok": False, "error": "Unauthorized"})
                return False
            return True

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path == "/health":
                self._send_json(
                    200,
                    {"ok": True, "protocol": PROTOCOL_VERSION},
                )
                return

            if parsed.path == "/snapshot":
                if not self._check_auth():
                    return
                try:
                    snap = manager.get_snapshot()
                    self._send_json(200, snap)
                except Exception as e:
                    self._send_json(500, {"ok": False, "error": str(e)})
                return

            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/command":
                self._send_json(404, {"ok": False, "error": "Not found"})
                return

            if not self._check_auth():
                return

            cl_hdr = self.headers.get("Content-Length")
            if cl_hdr is None:
                self._send_json(411, {"ok": False, "error": "Content-Length is required"})
                return
            try:
                content_len = int(cl_hdr)
            except (ValueError, TypeError):
                self._send_json(400, {"ok": False, "error": "Invalid Content-Length"})
                return
            if content_len < 0:
                self._send_json(400, {"ok": False, "error": "Invalid Content-Length"})
                return
            if content_len > FRAME_LIMIT_BYTES:
                self._send_json(
                    413, {"ok": False, "error": "Incoming frame exceeds 1MiB limit"}
                )
                return

            raw_body = self.rfile.read(content_len)
            if len(raw_body) > FRAME_LIMIT_BYTES:
                self._send_json(
                    413, {"ok": False, "error": "Incoming frame exceeds 1MiB limit"}
                )
                return

            try:
                body = json.loads(raw_body.decode("utf-8"))
            except Exception as e:
                self._send_json(400, {"ok": False, "error": f"Invalid JSON body: {e}"})
                return

            if not isinstance(body, dict):
                self._send_json(400, {"ok": False, "error": "Request body must be a JSON object"})
                return

            cmd = body if "action" in body else body.get("command")
            if not isinstance(cmd, dict) or not cmd.get("action"):
                self._send_json(400, {"ok": False, "error": "Command action is required"})
                return

            hdr_iid = self.headers.get("X-Odoo-Instance-Id")
            hdr_lbl = self.headers.get("X-Odoo-Instance-Label")

            try:
                ok, result_payload, err_msg = _dispatch_rpc_command(
                    manager,
                    cmd,
                    allow_client_instance=True,
                    header_instance_id=hdr_iid,
                    header_instance_label=hdr_lbl,
                )
                if ok:
                    self._send_json(200, {"ok": True, "result": result_payload})
                else:
                    self._send_json(400, {"ok": False, "error": err_msg})
            except ValueError as e:
                self._send_json(400, {"ok": False, "error": str(e)})
            except Exception as e:
                self._send_json(500, {"ok": False, "error": str(e)})

    server = ReusableThreadingHTTPServer((host, port), AuthorityHandler)
    actual_host, actual_port = server.server_address[:2]

    def reaper_loop() -> None:
        while not stop_event.is_set():
            time.sleep(0.5)
            try:
                manager.reap_expired()
            except Exception:
                pass

    reaper = threading.Thread(target=reaper_loop, daemon=True)
    reaper.start()

    def _request_shutdown(_signum: int, _frame: Any) -> None:
        stop_event.set()
        threading.Thread(target=server.shutdown, daemon=True).start()

    prev_sigint = None
    prev_sigterm = None
    if threading.current_thread() is threading.main_thread():
        prev_sigint = signal.getsignal(signal.SIGINT)
        prev_sigterm = signal.getsignal(signal.SIGTERM)
        signal.signal(signal.SIGINT, _request_shutdown)
        signal.signal(signal.SIGTERM, _request_shutdown)

    print(
        json.dumps(
            {
                "event": "listening",
                "host": actual_host,
                "port": actual_port,
                "stateRoot": str(manager.state_root),
            },
            ensure_ascii=False,
        ),
        flush=True,
    )

    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        server.server_close()
        if threading.current_thread() is threading.main_thread():
            if prev_sigint is not None:
                signal.signal(signal.SIGINT, prev_sigint)
            if prev_sigterm is not None:
                signal.signal(signal.SIGTERM, prev_sigterm)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Cooperative lock CLI for Odoo addon source writing and deployments"
    )
    parser.add_argument(
        "--state-root",
        dest="state_root",
        default=None,
        help="Custom state root directory for addon locks",
    )
    parser.add_argument(
        "--session",
        dest="session_id",
        default=None,
        help="Session ID (defaults to PI_SESSION_ID env)",
    )
    parser.add_argument(
        "--instance-id",
        dest="instance_id",
        default=DEFAULT_INSTANCE_ID,
        help="Instance identity (e.g. synology:30141)",
    )
    parser.add_argument(
        "--instance-label",
        dest="instance_label",
        default=DEFAULT_INSTANCE_LABEL,
        help="Human-readable instance label (e.g. 群晖30141)",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output in JSON format",
    )

    subparsers = parser.add_subparsers(dest="command", required=True)

    # status
    p_status = subparsers.add_parser("status", help="Query lock status")
    p_status.add_argument(
        "resource", nargs="?", help="Resource or addon name (optional)"
    )
    p_status.add_argument("--json", action="store_true", help="Output in JSON format")

    # acquire
    p_acquire = subparsers.add_parser("acquire", help="Acquire a lock atomically")
    p_acquire.add_argument(
        "resource", help="Resource or addon name (e.g., kx_srm, test-deployment)"
    )
    p_acquire.add_argument("--title", help="Human readable session title")
    p_acquire.add_argument("--pid", type=int, help="Owner PID")
    p_acquire.add_argument("--host", help="Hostname")
    p_acquire.add_argument("--source-root", help="Odoo addon source root directory")
    p_acquire.add_argument("--resume-task", help="Resume task description on handoff")
    p_acquire.add_argument("--reason", help="Acquire or queue reason")
    p_acquire.add_argument("--ttl-sec", type=int, default=None, help="Lease TTL in seconds (5..14400)")
    p_acquire.add_argument(
        "--no-auto-release-on-idle",
        dest="auto_release_on_idle",
        action="store_false",
        default=True,
        help="Disable automatic idle release after agent turn settles",
    )
    p_acquire.add_argument("--json", action="store_true", help="Output in JSON format")

    # release
    p_release = subparsers.add_parser("release", help="Release an existing lock")
    p_release.add_argument("resource", help="Resource or addon name")
    p_release.add_argument("--token", help="Lock token")
    p_release.add_argument("--generation", type=int, help="Lock generation")
    p_release.add_argument("--json", action="store_true", help="Output in JSON format")

    # ack
    p_ack = subparsers.add_parser("ack", help="Acknowledge handoff to held")
    p_ack.add_argument("resource", help="Resource or addon name")
    p_ack.add_argument("--handoff-id", help="Handoff ID")
    p_ack.add_argument("--token", help="Handoff token")
    p_ack.add_argument("--generation", type=int, help="Handoff generation")
    p_ack.add_argument("--json", action="store_true", help="Output in JSON format")

    # cancel
    p_cancel = subparsers.add_parser("cancel", help="Cancel queue wait or handoff")
    p_cancel.add_argument("resource", help="Resource or addon name")
    p_cancel.add_argument("--queue-id", help="Queue entry ID")
    p_cancel.add_argument("--handoff-id", help="Handoff ID")
    p_cancel.add_argument("--json", action="store_true", help="Output in JSON format")

    # serve
    p_serve = subparsers.add_parser("serve", help="Run persistent stdio server")
    p_serve.add_argument(
        "--instance-id",
        dest="instance_id",
        default=argparse.SUPPRESS,
        help="Override instance id",
    )
    p_serve.add_argument(
        "--instance-label",
        dest="instance_label",
        default=argparse.SUPPRESS,
        help="Override instance label",
    )
    p_serve.add_argument(
        "--state-root",
        dest="state_root",
        default=argparse.SUPPRESS,
        help="Override state root",
    )

    # renew
    p_renew = subparsers.add_parser("renew", help="Renew an active held lock lease")
    p_renew.add_argument("resource", help="Resource or addon name")
    p_renew.add_argument("--token", help="Lock token (optional)")
    p_renew.add_argument("--generation", type=int, help="Lock generation (optional)")
    p_renew.add_argument("--ttl-sec", type=int, default=None, help="New lease TTL in seconds (5..14400)")
    p_renew.add_argument("--json", action="store_true", help="Output in JSON format")

    # release-by-session
    p_rel_sess = subparsers.add_parser(
        "release-by-session",
        aliases=["release_by_session"],
        help="Release held locks owned by current session",
    )
    p_rel_sess.add_argument("resource", nargs="?", default=None, help="Optional specific resource")
    p_rel_sess.add_argument(
        "--only-if-auto-release",
        action="store_true",
        default=False,
        help="Only release locks with autoReleaseOnIdle=true",
    )
    p_rel_sess.add_argument("--json", action="store_true", help="Output in JSON format")

    # force-release
    p_force = subparsers.add_parser(
        "force-release",
        aliases=["force_release"],
        help="Admin force-release a resource and promote next queued waiter",
    )
    p_force.add_argument("resource", help="Resource or addon name")
    p_force.add_argument("--reason", help="Audit reason for force release")
    p_force.add_argument("--json", action="store_true", help="Output in JSON format")

    # serve-http
    p_serve_http = subparsers.add_parser("serve-http", help="Run stdlib HTTP authority server")
    p_serve_http.add_argument("--host", default=DEFAULT_HTTP_HOST, help="Bind host (default 127.0.0.1)")
    p_serve_http.add_argument("--port", type=int, default=DEFAULT_HTTP_PORT, help="Bind port (default 19325, 0=ephemeral)")
    p_serve_http.add_argument(
        "--instance-id",
        dest="instance_id",
        default=argparse.SUPPRESS,
        help="Override instance id",
    )
    p_serve_http.add_argument(
        "--instance-label",
        dest="instance_label",
        default=argparse.SUPPRESS,
        help="Override instance label",
    )
    p_serve_http.add_argument(
        "--state-root",
        dest="state_root",
        default=argparse.SUPPRESS,
        help="Override state root",
    )
    p_serve_http.add_argument("--token", default=None, help="Bearer auth token")
    p_serve_http.add_argument("--token-file", default=None, help="File containing Bearer auth token")

    return parser


def run_client_cli_via_ssh(
    lan_config: Dict[str, Any], command: str, args: Any, session_id: Optional[str]
) -> int:
    """Execute a single CLI command through SSH stdio to the authoritative instance."""
    ssh_cfg = lan_config.get("ssh") or {}
    port = str(ssh_cfg.get("port", 22))
    identity_file = ssh_cfg.get("identityFile", "")
    user = ssh_cfg.get("user", "")
    host = ssh_cfg.get("host", "")
    container = ssh_cfg.get("container", "")
    authority_script = lan_config.get("authorityScript", "")

    inst_id = lan_config.get("instanceId", DEFAULT_INSTANCE_ID)
    inst_lbl = lan_config.get("instanceLabel", DEFAULT_INSTANCE_LABEL)

    ssh_bin = os.environ.get("ODOO_LAN_SSH_BIN", "ssh")

    ssh_cmd = [
        ssh_bin,
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=8",
        "-p",
        port,
        "-i",
        identity_file,
        f"{user}@{host}",
        "/usr/local/bin/docker",
        "exec",
        "-i",
        container,
        "python3",
        authority_script,
        "serve",
        "--instance-id",
        inst_id,
        "--instance-label",
        inst_lbl,
    ]

    if lan_config.get("stateRoot"):
        ssh_cmd.extend(["--state-root", str(lan_config["stateRoot"])])
    cmd_payload: Dict[str, Any] = {"action": command}
    if command == "status":
        if getattr(args, "resource", None):
            cmd_payload["resource"] = args.resource
    elif command == "acquire":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {
            "sessionId": session_id,
            "sessionName": resolve_session_title(
                session_id, getattr(args, "title", None)
            ),
            "ownerPid": resolve_owner_pid(getattr(args, "pid", None)),
            "sourceRoot": getattr(args, "source_root", None) or "/workspace/odoo",
        }
        if getattr(args, "resume_task", None):
            cmd_payload["resumeTask"] = args.resume_task
        if getattr(args, "reason", None):
            cmd_payload["reason"] = args.reason
    elif command == "release":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "token", None):
            cmd_payload["token"] = args.token
        if getattr(args, "generation", None) is not None:
            cmd_payload["generation"] = args.generation
    elif command == "ack":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "handoff_id", None):
            cmd_payload["handoffId"] = args.handoff_id
        if getattr(args, "token", None):
            cmd_payload["token"] = args.token
        if getattr(args, "generation", None) is not None:
            cmd_payload["generation"] = args.generation
    elif command == "cancel":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "queue_id", None):
            cmd_payload["queueId"] = args.queue_id
        if getattr(args, "handoff_id", None):
            cmd_payload["handoffId"] = args.handoff_id

    req_msg = {"id": "cli-rpc-1", "command": cmd_payload}
    raw_req = json.dumps(req_msg, ensure_ascii=False) + "\n"

    try:
        proc = subprocess.Popen(
            ssh_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
    except Exception as e:
        err_msg = f"Failed to execute SSH gateway transport ({ssh_bin}): {e}"
        if getattr(args, "json", False):
            print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
        else:
            print(f"[error] {err_msg}", file=sys.stderr)
        return 1

    try:
        proc.stdin.write(raw_req)
        proc.stdin.flush()
    except Exception as e:
        proc.kill()
        err_msg = f"Failed to send request to authoritative instance: {e}"
        if getattr(args, "json", False):
            print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
        else:
            print(f"[error] {err_msg}", file=sys.stderr)
        return 1

    resp_obj = None
    while True:
        line = proc.stdout.readline()
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            parsed = json.loads(line)
            if parsed.get("id") == "cli-rpc-1":
                resp_obj = parsed
                break
        except Exception:
            continue

    try:
        proc.stdin.close()
        proc.terminate()
        proc.wait(timeout=2)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass

    is_json = getattr(args, "json", False)

    if not resp_obj:
        stderr_out = proc.stderr.read()
        err_msg = f"No response received from authoritative instance: {stderr_out.strip() or 'transport closed'}"
        if is_json:
            print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
        else:
            print(f"[error] {err_msg}", file=sys.stderr)
        return 1

    if not resp_obj.get("ok"):
        err_text = resp_obj.get("error", "Unknown command error")
        if is_json:
            print(json.dumps({"success": False, "error": err_text}, ensure_ascii=False))
        else:
            print(f"[REFUSED] {err_text}", file=sys.stderr)
        return 1

    result = resp_obj.get("result", {})
    if command == "acquire":
        status_val = result.get("status")
        if status_val == "acquired":
            if is_json:
                print(
                    json.dumps(
                        {
                            "success": True,
                            "message": "Lock acquired via LAN authority",
                            "metadata": result,
                        },
                        ensure_ascii=False,
                        indent=2,
                    )
                )
            else:
                print(f"[OK] Lock acquired via LAN authority -> {args.resource}")
                if result.get("token"):
                    print(f"Release credentials (own grant): token={result['token']} generation={result['generation']}")
            return 0
        elif status_val == "queued":
            if is_json:
                print(
                    json.dumps(
                        {
                            "success": False,
                            "queued": True,
                            "message": f"Contended: enqueued at position {result.get('position')}",
                            "queue": result,
                        },
                        ensure_ascii=False,
                        indent=2,
                    )
                )
            else:
                print(
                    f"[QUEUED] Contended: enqueued at position {result.get('position')} -> {args.resource} (queueId: {result.get('queueId')})",
                    file=sys.stderr,
                )
            return 75
        else:
            if is_json:
                print(
                    json.dumps(
                        {"success": False, "error": "Unexpected acquire status"},
                        ensure_ascii=False,
                    )
                )
            else:
                print("[BLOCKED] Unexpected acquire status", file=sys.stderr)
            return 1

    elif command == "release":
        if is_json:
            print(
                json.dumps(
                    {
                        "success": True,
                        "message": "Lock released via LAN authority",
                        "result": result,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
        else:
            print(f"[OK] Lock released via LAN authority -> {args.resource}")
        return 0

    elif command == "ack":
        if is_json:
            print(
                json.dumps(
                    {
                        "success": True,
                        "message": "Handoff acknowledged via LAN authority",
                        "metadata": result,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
        else:
            print(f"[OK] Handoff acknowledged via LAN authority -> {args.resource}")
        return 0

    elif command == "cancel":
        if is_json:
            print(
                json.dumps(
                    {
                        "success": True,
                        "message": "Cancelled via LAN authority",
                        "data": result,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
        else:
            print(f"[OK] Cancelled via LAN authority -> {args.resource}")
        return 0

    elif command == "status":
        if is_json:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            snap = (
                result
                if result.get("protocol") == PROTOCOL_VERSION
                else result.get("snapshot", {})
            )
            res_list = snap.get("resources", [])
            if getattr(args, "resource", None):
                target_r = next(
                    (r for r in res_list if r.get("resource") == args.resource), None
                )
                if not target_r:
                    print(f"[FREE] Resource '{args.resource}' is available.")
                else:
                    st = target_r.get("status")
                    if st == "held":
                        owner = target_r.get("owner", {})
                        owner_tag = (
                            " (current session)"
                            if session_id and owner.get("sessionId") == session_id
                            else ""
                        )
                        print(
                            f"[LOCKED] Resource '{args.resource}' is locked by {owner.get('sessionId')}{owner_tag}"
                        )
                        print(
                            f"         Instance: {owner.get('instanceLabel')} ({owner.get('instanceId')})"
                        )
                        print(f"         Title: {owner.get('sessionName')}")
                    elif st == "handoff":
                        h = target_r.get("handoff", {})
                        print(
                            f"[HANDOFF] Resource '{args.resource}' is in handoff for {h.get('sessionId')}"
                        )
                    else:
                        print(
                            f"[UNKNOWN/BLOCKED] Resource '{args.resource}' error: {target_r.get('error')}"
                        )
            else:
                print(
                    f"Active addon locks via LAN authority ({lan_config.get('instanceId')}): {len(res_list)}"
                )
                for r in res_list:
                    owner = r.get("owner") or r.get("handoff") or {}
                    owner_tag = (
                        " (you)"
                        if session_id and owner.get("sessionId") == session_id
                        else ""
                    )
                    print(
                        f" - {r.get('resource')}: status={r.get('status')} owner='{owner.get('sessionName') or '未命名会话'}'{owner_tag}"
                    )
        return 0

    return 0


def _build_cli_command_payload(
    lan_config: Dict[str, Any], command: str, args: Any, session_id: Optional[str]
) -> Dict[str, Any]:
    norm_cmd = command.replace("-", "_")
    cmd_payload: Dict[str, Any] = {
        "action": norm_cmd,
        "instanceId": lan_config.get("instanceId", DEFAULT_INSTANCE_ID),
        "instanceLabel": lan_config.get("instanceLabel", DEFAULT_INSTANCE_LABEL),
    }
    if norm_cmd == "status":
        if getattr(args, "resource", None):
            cmd_payload["resource"] = args.resource
    elif norm_cmd == "acquire":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {
            "sessionId": session_id,
            "sessionName": resolve_session_title(session_id, getattr(args, "title", None)),
            "ownerPid": resolve_owner_pid(getattr(args, "pid", None)),
            "sourceRoot": getattr(args, "source_root", None) or "/workspace/odoo",
        }
        if getattr(args, "resume_task", None):
            cmd_payload["resumeTask"] = args.resume_task
        if getattr(args, "reason", None):
            cmd_payload["reason"] = args.reason
        if getattr(args, "ttl_sec", None) is not None:
            cmd_payload["leaseTtlSec"] = args.ttl_sec
        cmd_payload["autoReleaseOnIdle"] = bool(getattr(args, "auto_release_on_idle", True))
    elif norm_cmd == "release":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "token", None):
            cmd_payload["token"] = args.token
        if getattr(args, "generation", None) is not None:
            cmd_payload["generation"] = args.generation
    elif norm_cmd == "ack":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "handoff_id", None):
            cmd_payload["handoffId"] = args.handoff_id
        if getattr(args, "token", None):
            cmd_payload["token"] = args.token
        if getattr(args, "generation", None) is not None:
            cmd_payload["generation"] = args.generation
    elif norm_cmd == "cancel":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "queue_id", None):
            cmd_payload["queueId"] = args.queue_id
        if getattr(args, "handoff_id", None):
            cmd_payload["handoffId"] = args.handoff_id
    elif norm_cmd == "renew":
        cmd_payload["resource"] = args.resource
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "token", None):
            cmd_payload["token"] = args.token
        if getattr(args, "generation", None) is not None:
            cmd_payload["generation"] = args.generation
        if getattr(args, "ttl_sec", None) is not None:
            cmd_payload["leaseTtlSec"] = args.ttl_sec
    elif norm_cmd == "release_by_session":
        cmd_payload["actor"] = {"sessionId": session_id}
        if getattr(args, "resource", None):
            cmd_payload["resource"] = args.resource
        cmd_payload["onlyIfAutoRelease"] = bool(getattr(args, "only_if_auto_release", False))
    elif norm_cmd == "force_release":
        cmd_payload["resource"] = args.resource
        if getattr(args, "reason", None):
            cmd_payload["reason"] = args.reason
    return cmd_payload


def run_client_cli_via_http(
    lan_config: Dict[str, Any], command: str, args: Any, session_id: Optional[str]
) -> int:
    """Execute a single CLI command over HTTP to the authoritative serve-http instance."""
    http_cfg = lan_config.get("http") or {}
    base_url = str(http_cfg.get("url", "")).rstrip("/")
    token = http_cfg.get("token")
    if not token and http_cfg.get("tokenFile"):
        tf = Path(str(http_cfg["tokenFile"])).resolve()
        if not tf.is_file():
            err_msg = f"HTTP auth token file not found: '{tf}'"
            if getattr(args, "json", False):
                print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
            else:
                print(f"[error] {err_msg}", file=sys.stderr)
            return 1
        token = tf.read_text(encoding="utf-8").strip()

    headers: Dict[str, str] = {"Content-Type": "application/json; charset=utf-8"}
    if token:
        headers["Authorization"] = f"Bearer {str(token).strip()}"

    cmd_payload = _build_cli_command_payload(lan_config, command, args, session_id)
    req_data = json.dumps(cmd_payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"{base_url}/command", data=req_data, headers=headers, method="POST"
    )
    # Bypass HTTP_PROXY for LAN/loopback HTTP calls
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    is_json = getattr(args, "json", False)

    try:
        with opener.open(req, timeout=10) as resp:
            resp_obj = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw_err = e.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(raw_err)
            err_text = err_json.get("error") or raw_err
        except Exception:
            err_text = raw_err or str(e)
        if is_json:
            print(json.dumps({"success": False, "error": err_text}, ensure_ascii=False))
        else:
            print(f"[REFUSED] {err_text}", file=sys.stderr)
        return 1
    except Exception as e:
        err_msg = f"Failed to contact HTTP authority: {e}"
        if is_json:
            print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
        else:
            print(f"[error] {err_msg}", file=sys.stderr)
        return 1

    if not resp_obj.get("ok"):
        err_text = resp_obj.get("error", "Unknown command error")
        if is_json:
            print(json.dumps({"success": False, "error": err_text}, ensure_ascii=False))
        else:
            print(f"[REFUSED] {err_text}", file=sys.stderr)
        return 1

    result = resp_obj.get("result", {})
    norm_cmd = command.replace("-", "_")
    if norm_cmd == "acquire" and result.get("status") == "queued":
        if is_json:
            print(
                json.dumps(
                    {
                        "success": False,
                        "queued": True,
                        "message": f"Contended: enqueued at position {result.get('position')}",
                        "queue": result,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
        else:
            print(
                f"[QUEUED] Contended: enqueued at position {result.get('position')} -> {args.resource}",
                file=sys.stderr,
            )
        return 75

    if is_json:
        print(json.dumps({"success": True, "result": result}, ensure_ascii=False, indent=2))
    else:
        print(f"[OK] {norm_cmd} succeeded via HTTP authority")
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    # 1. 尝试加载 LAN 配置
    try:
        lan_config = load_lan_config()
    except ValueError as e:
        print(f"[error] {e}", file=sys.stderr)
        return 1

    # 2. 检查 LAN 启用时禁止 --state-root 或 ODOO_ADDON_LOCKS_DIR 旁路本地
    if lan_config and lan_config.get("enabled") is True:
        if args.command not in ("serve", "serve-http"):
            if (
                getattr(args, "state_root", None) is not None
                or os.environ.get("ODOO_ADDON_LOCKS_DIR")
            ):
                print(
                    "[error] LAN collaboration is enabled: overriding --state-root or ODOO_ADDON_LOCKS_DIR is prohibited to prevent local bypass",
                    file=sys.stderr,
                )
                return 1

    session_id = resolve_session_id(getattr(args, "session_id", None))

    # A legacy command-line retry must not silently override a persisted user Stop.
    # The native tool reconciles the old queue/handoff before clearing captured epochs.
    if lan_config and lan_config.get("enabled") and args.command == "acquire" and session_id:
        stop_dir = _default_agent_dir() / "state" / "odoo-lan-cancelled" / hashlib.sha256(session_id.encode()).hexdigest()
        try:
            if stop_dir.is_dir() and any(stop_dir.iterdir()):
                print("[error] 原会话停止意图仍有效；请使用内置odoo_addon_lock重新申请并核验旧排队，本次未写锁。", file=sys.stderr)
                return 1
        except OSError:
            pass

    # 3. 如果启用 LAN 且当前不是 serve / serve-http 命令，按 transport 路由
    transport = (lan_config.get("transport") if lan_config else None)
    if (
        lan_config
        and lan_config.get("enabled") is True
        and args.command not in ("serve", "serve-http")
    ):
        if transport == "http":
            return run_client_cli_via_http(lan_config, args.command, args, session_id)
        elif transport != "shared-dir" and lan_config.get("role") == "client":
            return run_client_cli_via_ssh(lan_config, args.command, args, session_id)

    # 4. 本地 Authority / shared-dir 模式 或 未配置/Disabled 模式
    cfg_state_root = (
        (lan_config.get("sharedStateRoot") if transport == "shared-dir" else lan_config.get("stateRoot"))
        if (lan_config and lan_config.get("enabled"))
        else None
    )
    cli_state_root = getattr(args, "state_root", None) or cfg_state_root
    state_root = get_state_root(cli_state_root)

    instance_id = getattr(args, "instance_id", None)
    if not instance_id or instance_id == DEFAULT_INSTANCE_ID:
        if lan_config and lan_config.get("instanceId"):
            instance_id = lan_config["instanceId"]
        else:
            instance_id = DEFAULT_INSTANCE_ID

    instance_label = getattr(args, "instance_label", None)
    if not instance_label or instance_label == DEFAULT_INSTANCE_LABEL:
        if lan_config and lan_config.get("instanceLabel"):
            instance_label = lan_config["instanceLabel"]
        else:
            instance_label = DEFAULT_INSTANCE_LABEL

    manager = AddonLockManager(
        state_root=state_root,
        instance_id=instance_id,
        instance_label=instance_label,
    )
    session_id = resolve_session_id(getattr(args, "session_id", None))

    if args.command == "serve":
        run_serve(manager)
        return 0

    elif args.command == "serve-http":
        try:
            http_token = _resolve_http_server_token(
                getattr(args, "token", None),
                getattr(args, "token_file", None),
            )
        except ValueError as e:
            print(f"[error] {e}", file=sys.stderr)
            return 1
        run_serve_http(
            manager,
            host=getattr(args, "host", DEFAULT_HTTP_HOST),
            port=getattr(args, "port", DEFAULT_HTTP_PORT),
            auth_token=http_token,
        )
        return 0

    elif args.command == "status":
        try:
            res_status = manager.status(args.resource, current_session=session_id)
            if args.json:
                print(json.dumps(res_status, ensure_ascii=False, indent=2))
            else:
                if args.resource:
                    status_text = res_status.get("status", "unknown")
                    if status_text == "free":
                        print(f"[FREE] Resource '{args.resource}' is available.")
                    elif status_text == "locked":
                        meta = res_status.get("metadata", {})
                        owner_tag = (
                            " (current session)" if res_status.get("is_owner") else ""
                        )
                        print(
                            f"[LOCKED] Resource '{args.resource}' is locked by {meta.get('session_id')}{owner_tag}"
                        )
                        print(f"         Title: {meta.get('title')}")
                        print(
                            f"         Host: {meta.get('host')} | PID: {meta.get('owner_pid')}"
                        )
                        print(f"         Created: {meta.get('created')}")
                        if res_status.get("queue_length", 0) > 0:
                            print(f"         Waiters: {res_status.get('queue_length')}")
                    elif status_text == "handoff":
                        h = res_status.get("handoff", {})
                        print(
                            f"[HANDOFF] Resource '{args.resource}' is in handoff for {h.get('session_id')}"
                        )
                        print(f"         Title: {h.get('title')}")
                        print(f"         Resume: {h.get('resume_task')}")
                    else:
                        print(
                            f"[UNKNOWN/BLOCKED] Resource '{args.resource}' has corrupt/missing metadata."
                        )
                else:
                    locks = res_status.get("locks", [])
                    print(f"Active addon locks in {state_root}: {len(locks)}")
                    for lock in locks:
                        meta = lock.get("metadata") or lock.get("handoff") or {}
                        owner_tag = " (you)" if lock.get("is_owner") else ""
                        print(
                            f" - {lock.get('resource')}: status={lock.get('status')} owner='{meta.get('title') or '未命名会话（标题尚未生成）'}'{owner_tag}"
                        )
            return 0
        except ValueError as e:
            if args.json:
                print(json.dumps({"error": str(e)}, ensure_ascii=False))
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    elif args.command == "acquire":
        if not session_id:
            err_msg = (
                "Cannot acquire: session ID is required (--session or PI_SESSION_ID)"
            )
            if args.json:
                print(
                    json.dumps({"success": False, "error": err_msg}, ensure_ascii=False)
                )
            else:
                print(f"[error] {err_msg}", file=sys.stderr)
            return 1

        try:
            status_val, msg, data = manager.acquire(
                resource=args.resource,
                session_id=session_id,
                title=args.title,
                owner_pid=args.pid,
                host=args.host,
                source_root=args.source_root,
                instance_id=instance_id,
                instance_label=instance_label,
                resume_task=getattr(args, "resume_task", None) or DEFAULT_RESUME_TASK,
                reason=getattr(args, "reason", None),
                ttl_sec=getattr(args, "ttl_sec", None),
                auto_release_on_idle=bool(getattr(args, "auto_release_on_idle", True)),
            )
            if status_val == "acquired":
                if args.json:
                    print(
                        json.dumps(
                            {"success": True, "message": msg, "metadata": data},
                            ensure_ascii=False,
                            indent=2,
                        )
                    )
                else:
                    print(f"[OK] {msg} -> {args.resource}")
                    if data.get("token"):
                        print(f"Release credentials (own grant): token={data['token']} generation={data['generation']}")
                return 0
            elif status_val == "queued":
                # Non-zero queued exit code (75) to prevent `acquire && edit`
                if args.json:
                    print(
                        json.dumps(
                            {
                                "success": False,
                                "queued": True,
                                "message": msg,
                                "queue": data,
                            },
                            ensure_ascii=False,
                            indent=2,
                        )
                    )
                else:
                    print(
                        f"[QUEUED] {msg} -> {args.resource} (queueId: {data.get('queue_id')})",
                        file=sys.stderr,
                    )
                return 75
            else:
                if args.json:
                    print(
                        json.dumps({"success": False, "error": msg}, ensure_ascii=False)
                    )
                else:
                    print(f"[BLOCKED] {msg}", file=sys.stderr)
                return 1
        except ValueError as e:
            if args.json:
                print(
                    json.dumps({"success": False, "error": str(e)}, ensure_ascii=False)
                )
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    elif args.command == "release":
        if not session_id:
            err_msg = (
                "Cannot release: session ID is required (--session or PI_SESSION_ID)"
            )
            if args.json:
                print(
                    json.dumps({"success": False, "error": err_msg}, ensure_ascii=False)
                )
            else:
                print(f"[error] {err_msg}", file=sys.stderr)
            return 1

        try:
            ok, msg, h_data = manager.release(
                args.resource,
                session_id=session_id,
                instance_id=instance_id,
                token=getattr(args, "token", None),
                generation=getattr(args, "generation", None),
            )
            if args.json:
                out_payload: Dict[str, Any] = {"success": ok, "message": msg}
                if h_data:
                    out_payload["handoff"] = h_data
                print(json.dumps(out_payload, ensure_ascii=False, indent=2))
            else:
                if ok:
                    print(f"[OK] {msg} -> {args.resource}")
                else:
                    print(f"[REFUSED] {msg}", file=sys.stderr)
            return 0 if ok else 1
        except ValueError as e:
            if args.json:
                print(
                    json.dumps({"success": False, "error": str(e)}, ensure_ascii=False)
                )
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    elif args.command == "ack":
        if not session_id:
            err_msg = "Cannot ack: session ID is required (--session or PI_SESSION_ID)"
            if args.json:
                print(
                    json.dumps({"success": False, "error": err_msg}, ensure_ascii=False)
                )
            else:
                print(f"[error] {err_msg}", file=sys.stderr)
            return 1

        try:
            ok, msg, meta = manager.ack(
                args.resource,
                session_id=session_id,
                instance_id=instance_id,
                handoff_id=getattr(args, "handoff_id", None),
                token=getattr(args, "token", None),
                generation=getattr(args, "generation", None),
            )
            if args.json:
                print(
                    json.dumps(
                        {"success": ok, "message": msg, "metadata": meta},
                        ensure_ascii=False,
                        indent=2,
                    )
                )
            else:
                if ok:
                    print(f"[OK] {msg} -> {args.resource}")
                else:
                    print(f"[REFUSED] {msg}", file=sys.stderr)
            return 0 if ok else 1
        except ValueError as e:
            if args.json:
                print(
                    json.dumps({"success": False, "error": str(e)}, ensure_ascii=False)
                )
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    elif args.command == "cancel":
        if not session_id:
            err_msg = (
                "Cannot cancel: session ID is required (--session or PI_SESSION_ID)"
            )
            if args.json:
                print(
                    json.dumps({"success": False, "error": err_msg}, ensure_ascii=False)
                )
            else:
                print(f"[error] {err_msg}", file=sys.stderr)
            return 1

        try:
            ok, msg, c_data = manager.cancel(
                args.resource,
                session_id=session_id,
                instance_id=instance_id,
                queue_id=getattr(args, "queue_id", None),
                handoff_id=getattr(args, "handoff_id", None),
            )
            if args.json:
                print(
                    json.dumps(
                        {"success": ok, "message": msg, "data": c_data},
                        ensure_ascii=False,
                        indent=2,
                    )
                )
            else:
                if ok:
                    print(f"[OK] {msg} -> {args.resource}")
                else:
                    print(f"[REFUSED] {msg}", file=sys.stderr)
            return 0 if ok else 1
        except ValueError as e:
            if args.json:
                print(
                    json.dumps({"success": False, "error": str(e)}, ensure_ascii=False)
                )
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    elif args.command == "renew":
        if not session_id:
            err_msg = "Cannot renew: session ID is required (--session or PI_SESSION_ID)"
            if args.json:
                print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
            else:
                print(f"[error] {err_msg}", file=sys.stderr)
            return 1
        try:
            ok, msg, meta = manager.renew(
                args.resource,
                session_id=session_id,
                instance_id=instance_id,
                token=getattr(args, "token", None),
                generation=getattr(args, "generation", None),
                ttl_sec=getattr(args, "ttl_sec", None),
            )
            if args.json:
                print(json.dumps({"success": ok, "message": msg, "metadata": meta}, ensure_ascii=False, indent=2))
            else:
                if ok:
                    print(f"[OK] {msg} -> {args.resource}")
                else:
                    print(f"[REFUSED] {msg}", file=sys.stderr)
            return 0 if ok else 1
        except ValueError as e:
            if args.json:
                print(json.dumps({"success": False, "error": str(e)}, ensure_ascii=False))
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    elif args.command in ("release-by-session", "release_by_session"):
        if not session_id:
            err_msg = "Cannot release-by-session: session ID is required (--session or PI_SESSION_ID)"
            if args.json:
                print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
            else:
                print(f"[error] {err_msg}", file=sys.stderr)
            return 1
        try:
            ok, msg, info = manager.release_by_session(
                session_id=session_id,
                instance_id=instance_id,
                resource=getattr(args, "resource", None),
                only_if_auto_release=bool(getattr(args, "only_if_auto_release", False)),
            )
            if args.json:
                print(json.dumps({"success": ok, "message": msg, "result": info}, ensure_ascii=False, indent=2))
            else:
                print(f"[OK] {msg}")
            return 0 if ok else 1
        except ValueError as e:
            if args.json:
                print(json.dumps({"success": False, "error": str(e)}, ensure_ascii=False))
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    elif args.command in ("force-release", "force_release"):
        try:
            actor_info = {"sessionId": session_id} if session_id else None
            ok, msg, h_data = manager.force_release(
                args.resource,
                actor=actor_info,
                reason=getattr(args, "reason", None),
            )
            if args.json:
                out_payload: Dict[str, Any] = {"success": ok, "message": msg}
                if h_data:
                    out_payload["handoff"] = h_data
                print(json.dumps(out_payload, ensure_ascii=False, indent=2))
            else:
                if ok:
                    print(f"[OK] {msg}")
                else:
                    print(f"[REFUSED] {msg}", file=sys.stderr)
            return 0 if ok else 1
        except ValueError as e:
            if args.json:
                print(json.dumps({"success": False, "error": str(e)}, ensure_ascii=False))
            else:
                print(f"[error] {e}", file=sys.stderr)
            return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
