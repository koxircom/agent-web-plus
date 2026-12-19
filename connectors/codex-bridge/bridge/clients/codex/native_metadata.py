"""Native metadata is authoritative; the bridge never writes the Codex database."""

import time
from contextlib import nullcontext
from pathlib import Path

from bridge.features.sessions.model import async_requests

PINNED_SECTION_ID = "01984de2-8f74-7c91-a3b2-5c5e937cf318"


def _store(bridge, entry):
    store = (
        bridge.history
        if entry.get("runtime") == "history"
        else getattr(bridge, "web_history", None)
    )
    if store is None:
        raise ValueError("原生状态读取不可用，尚未修改会话")
    return store


def _read(bridge, identifier, entry):
    meta = _store(bridge, entry).get(identifier)
    if Path(meta["cwd"]).resolve(strict=True) != Path(entry["cwd"]).resolve(
        strict=True
    ):
        raise PermissionError("原生会话目录与已授权目录不一致")
    return meta


def build_session_metadata(bridge, thread_id, entry=None):
    entry = entry or bridge._scoped_record(thread_id)
    meta = _read(bridge, thread_id, entry)
    store = _store(bridge, entry)
    project = store.workspace(meta["cwd"])
    if project is None:
        raise PermissionError("会话目录不在此入口的项目范围内")
    updated = meta.get("updated_at", 0)
    title = meta.get("name") or meta.get("title") or "未命名聊天"
    chat = bridge.live.get(thread_id)
    unread = bool(meta.get("read_first_unread_turn"))
    return {
        "id": thread_id,
        "title": title,
        "name": title,
        "cwd": meta["cwd"],
        "host": "local",
        "hostLabel": "WSL Codex",
        "projectName": project["name"],
        "projectKey": project["key"],
        "recency": meta.get("recency_at_ms")
        or (meta.get("recency_at") or updated) * 1000,
        "updatedAt": updated,
        "path": store.rollout_path(meta),
        "connected": bool(chat and chat.connected),
        "archived": bool(meta.get("archived")),
        "pinned": meta.get("thread_section_id") == PINNED_SECTION_ID,
        "unread": unread,
        "readState": {
            "unread": unread,
            "firstUnreadTurn": meta.get("read_first_unread_turn"),
            "revision": meta.get("read_revision"),
        },
        "nativeMetadata": {
            "desktopShared": entry.get("runtime") == "history",
            "pinningSupported": "thread_section_id" in meta,
        },
    }


def _archive_guard(bridge, identifier, entry, chat, backend):
    submissions = chat.submissions if chat else entry.get("submissions", {})
    if any(row.get("status") in ("queued", "unknown") for row in submissions.values()):
        raise ValueError("会话还有待发送或待确认的消息，请处理队列后再归档")
    if chat and (chat.state.get("requests") or async_requests(chat.state)):
        raise ValueError("会话正在等待回复，请处理当前问题后再归档")
    # Desktop may own a running thread even when this web process has no live Chat.
    # Use read-only thread/read (supports idle & notLoaded without resuming provider).
    thread = backend.request(
        "thread/read", {"threadId": identifier, "includeTurns": False}, timeout=10
    )["thread"]
    if Path(thread.get("cwd", "")).resolve() != Path(entry["cwd"]).resolve():
        raise PermissionError("运行时返回的项目目录与已授权目录不一致")
    status = thread.get("status")
    status_type = status.get("type") if isinstance(status, dict) else status
    if status_type not in ("idle", "notLoaded"):
        raise ValueError("会话正在执行任务或等待回复，请结束当前任务后再归档")
    queued = backend.request("thread/queue/list", {"threadId": identifier}, timeout=5)
    if (
        not isinstance(queued.get("data"), list)
        or queued["data"]
        or queued.get("nextCursor") is not None
    ):
        raise ValueError("会话还有待发送消息或队列状态未确认，请处理队列后再归档")


def _operate(bridge, identifier, action, *, title=None, timeout=10.0, verify_timeout=2.0):
    if action == "rename":
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
            raise ValueError("请输入 1–120 字的聊天名称")
        title = title.strip()
    state_provider = getattr(bridge, "_shared_owner_state", None)
    owner_state = state_provider(identifier) if callable(state_provider) else None
    session_lock = owner_state.session if owner_state is not None else nullcontext()
    with session_lock:
        with bridge.lock:
            chat = bridge.live.get(identifier)
        # Lock order matches reconnect/adoption: session -> actions -> gate -> bridge.
        with chat.actions if chat else nullcontext():
            with bridge.lock:
                if bridge.live.get(identifier) is not chat:
                    raise ValueError("会话状态已变化，请刷新后重试")
            if chat and getattr(chat, "shared", False):
                chat.require_current_shared_owner()
            return _operate_current(
                bridge, identifier, action, chat,
                title=title, timeout=timeout, verify_timeout=verify_timeout,
            )


def _operate_current(bridge, identifier, action, chat, *, title, timeout, verify_timeout):
    entry = bridge._scoped_record(identifier)
    before = _read(bridge, identifier, entry)
    if action in ("read", "unread"):
        backend = (
            chat.backend
            if chat
            else (
                bridge._history_backend()
                if entry.get("runtime") == "history"
                else bridge.runtime
            )
        )
        read_resp = backend.request(
            "thread/read", {"threadId": identifier, "includeTurns": False}, timeout=timeout
        )
        thread = read_resp.get("thread") if isinstance(read_resp, dict) else None
        if not isinstance(thread, dict) or thread.get("id") != identifier:
            raise ValueError("无法读取会话原生已读状态")
        if Path(thread.get("cwd", "")).resolve() != Path(entry["cwd"]).resolve():
            raise PermissionError("运行时返回的项目目录与已授权目录不一致")
        read_state = read_resp.get("readState")
        if not isinstance(read_state, dict) or not isinstance(read_state.get("revision"), str) or not read_state["revision"]:
            raise ValueError("当前会话不支持原生已读状态同步")
        want_unread = (action == "unread")
        currently_unread = read_state.get("firstUnread") is not None
        updated_state = read_state
        if currently_unread != want_unread:
            updated_resp = backend.request(
                "thread/readState/update",
                {
                    "threadId": identifier,
                    "expectedRevision": read_state["revision"],
                    "operation": {"type": action},
                },
                timeout=timeout,
            )
            updated_state = updated_resp.get("readState") if isinstance(updated_resp, dict) else None
            if not isinstance(updated_state, dict) or (updated_state.get("firstUnread") is not None) != want_unread:
                raise ValueError("执行端未确认已读状态变更，请刷新核对；不会自动重复操作")
            deadline = time.monotonic() + min(verify_timeout, 1.0)
            while True:
                current = _read(bridge, identifier, entry)
                if "read_first_unread_turn" in current and bool(current.get("read_first_unread_turn")) == want_unread:
                    break
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                time.sleep(min(0.05, remaining))
        session_meta = build_session_metadata(bridge, identifier, entry)
        session_meta["unread"] = want_unread
        session_meta["readState"] = {
            "unread": want_unread,
            "firstUnreadTurn": (updated_state.get("firstUnread") or {}).get("turnId") if isinstance(updated_state.get("firstUnread"), dict) else None,
            "revision": updated_state.get("revision"),
        }
        return {"ok": True, "session": session_meta}

    if action in ("pin", "unpin"):
        if "thread_section_id" not in before:
            raise ValueError("当前 Codex 版本不支持原生置顶")
        field, target = (
            "thread_section_id",
            PINNED_SECTION_ID if action == "pin" else None,
        )
        method = "thread/section/move"
        params = {
            "threadId": identifier,
            "sectionId": target,
            "beforeThreadId": None,
        }
        label = "置顶状态"
    elif action in ("archive", "unarchive"):
        field, target = "archived", int(action == "archive")
        method, params, label = (
            "thread/" + action,
            {"threadId": identifier},
            "归档状态",
        )
    else:
        field, target = "name", title
        method, params, label = (
            "thread/name/set",
            {"threadId": identifier, "name": title},
            "名称",
        )
    before_value = (before.get('name') or before.get('title')) if action == 'rename' else before.get(field)
    if before_value != target:
        backend = (
            chat.backend
            if chat
            else (
                bridge._history_backend()
                if entry.get("runtime") == "history"
                else bridge.runtime
            )
        )
        if action == "archive":
            _archive_guard(bridge, identifier, entry, chat, backend)
        # Archived threads intentionally cannot be resumed. Restoration is
        # the native unarchive operation itself, not a pre-resume.
        # A transport timeout is unknown, not permission to resend. Readback
        # polling below never repeats a write or changes another state owner.
        backend.request(method, params, timeout=timeout)
        deadline = time.monotonic() + verify_timeout
        while True:
            current = _read(bridge, identifier, entry)
            current_value = (current.get('name') or current.get('title')) if action == 'rename' else current.get(field)
            if current_value == target:
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError(
                    f"执行端未确认{label}变更，请刷新核对；不会自动重复操作"
                )
            time.sleep(min(0.05, remaining))
    if action == "rename":
        with bridge.registry_lock:
            # Legacy overrides are retained until explicit successful rename;
            # never bulk-migrate real user data on startup/listing.
            bridge.records["titleOverrides"].pop(identifier, None)
            if identifier in bridge.records["threads"]:
                bridge.records["threads"][identifier]["title"] = title
            bridge.save()
        if chat:
            with chat.condition:
                chat.state["name"] = title
                chat.state["title"] = title
                chat.changed()
    return {
        "ok": True,
        "session": build_session_metadata(bridge, identifier, entry),
    }


def execute_pin_action(
    bridge, thread_id, action, entry, timeout=10.0, verify_timeout=2.0
):
    return _operate(
        bridge, thread_id, action, timeout=timeout, verify_timeout=verify_timeout
    )


def execute_archive_action(
    bridge, thread_id, action, entry, timeout=10.0, verify_timeout=2.0
):
    return _operate(
        bridge, thread_id, action, timeout=timeout, verify_timeout=verify_timeout
    )


def execute_read_state_action(
    bridge, thread_id, action, entry, timeout=10.0, verify_timeout=2.0
):
    return _operate(
        bridge, thread_id, action, timeout=timeout, verify_timeout=verify_timeout
    )


def execute_rename(bridge, thread_id, title, entry, timeout=10.0, verify_timeout=2.0):
    _operate(
        bridge,
        thread_id,
        "rename",
        title=title,
        timeout=timeout,
        verify_timeout=verify_timeout,
    )
    return bridge.view(thread_id)
