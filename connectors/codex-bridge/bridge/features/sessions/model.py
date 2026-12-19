"""Normalize desktop state without changing the native thread or provider."""
import base64
import binascii
import copy
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit
from urllib.request import url2pathname
import ntpath

from bridge.features.workspace.uploads import image_type


MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024
MAX_INLINE_IMAGE_BASE64_CHARS = 4 * ((MAX_INLINE_IMAGE_BYTES + 2) // 3)
MAX_INLINE_IMAGE_URL_CHARS = MAX_INLINE_IMAGE_BASE64_CHARS + 64
MAX_INLINE_ROLLOUT_LINE_BYTES = 64 * 1024 * 1024
INLINE_IMAGE_MIMES = frozenset(("image/png", "image/jpeg", "image/gif", "image/webp"))
INLINE_IMAGE_ID = re.compile(r"^[0-9a-f]{64}$")
INLINE_IMAGE_URL = re.compile(
    r"^data:(image/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$"
)


def decode_inline_image_block(block):
    """Decode a supported Codex user image without accepting external sources."""
    if not isinstance(block, dict) or block.get("type") not in ("image", "input_image"):
        return None
    data_url = block.get("image_url")
    if data_url is None and block.get("type") == "image":
        data_url = block.get("url")
    if not isinstance(data_url, str) or len(data_url) > MAX_INLINE_IMAGE_URL_CHARS:
        return None
    match = INLINE_IMAGE_URL.fullmatch(data_url)
    if not match:
        return None
    mime, encoded = match.groups()
    if len(encoded) % 4:
        return None
    padding = 2 if encoded.endswith("==") else 1 if encoded.endswith("=") else 0
    if (len(encoded) // 4) * 3 - padding > MAX_INLINE_IMAGE_BYTES:
        return None
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        return None
    if (not data or len(data) > MAX_INLINE_IMAGE_BYTES
            or base64.b64encode(data).decode("ascii") != encoded
            or image_type(data) != mime):
        return None
    return data, mime


def inline_image_attachment(block):
    """Return a small, browser-safe reference for a native inline image block."""
    if not isinstance(block, dict) or block.get("type") not in ("image", "input_image"):
        return None
    existing_id = block.get("inlineId")
    existing_mime = block.get("mime")
    if (isinstance(existing_id, str) and INLINE_IMAGE_ID.fullmatch(existing_id)
            and isinstance(existing_mime, str) and existing_mime in INLINE_IMAGE_MIMES):
        return {"type": "image", "inlineId": existing_id, "mime": existing_mime}
    decoded = decode_inline_image_block(block)
    if decoded:
        data, mime = decoded
        return {"type": "image", "inlineId": hashlib.sha256(data).hexdigest(), "mime": mime}
    # Do not let data URLs, remote URLs, nested sources, or inline bytes cross
    # into timeline metadata when the input is unsupported or malformed.
    if (block.get("type") == "input_image"
            or any(key in block for key in ("image_url", "url", "source", "data"))):
        return {"type": "image"}
    return None


def inline_image_from_state(state, expected_id):
    """Find a verified inline image only in user content for this state."""
    if not isinstance(state, dict) or not isinstance(expected_id, str) or not INLINE_IMAGE_ID.fullmatch(expected_id):
        return None
    for turn in ordered_turns(state):
        for item in items_array(turn.get("items", [])):
            if item.get("type") not in ("userMessage", "steeringUserMessage"):
                continue
            content = item.get("content") or item.get("input") or []
            if not isinstance(content, list):
                continue
            for block in content:
                decoded = decode_inline_image_block(block)
                if decoded and hashlib.sha256(decoded[0]).hexdigest() == expected_id:
                    return decoded
    return None


def inline_image_from_rollout(stream, expected_id, *, max_line_bytes=MAX_INLINE_ROLLOUT_LINE_BYTES,
                              include_source=False):
    """Find a target image in bounded JSONL user records without loading a rollout."""
    if (not isinstance(expected_id, str) or not INLINE_IMAGE_ID.fullmatch(expected_id)
            or not isinstance(max_line_bytes, int) or isinstance(max_line_bytes, bool)
            or max_line_bytes <= 0):
        return None
    while True:
        try:
            record_offset = stream.tell()
        except (AttributeError, OSError):
            record_offset = None
        line = stream.readline(max_line_bytes + 1)
        if not line:
            return None
        if len(line) > max_line_bytes:
            # Drain one oversized record in fixed-size reads, then continue at
            # the next JSONL boundary without retaining its contents.
            while line and not line.endswith(b"\n"):
                line = stream.readline(65536)
            continue
        try:
            record = json.loads(line)
        except (UnicodeDecodeError, ValueError, TypeError):
            continue
        if not isinstance(record, dict):
            continue
        payload = record.get("payload", {})
        content = None
        if (record.get("type") == "response_item" and isinstance(payload, dict)
                and payload.get("type") == "message" and payload.get("role") == "user"):
            content = payload.get("content")
        elif (record.get("type") == "event_msg" and isinstance(payload, dict)
                and payload.get("type") == "item_completed"):
            item = payload.get("item")
            if isinstance(item, dict) and item.get("type") in (
                    "UserMessage", "userMessage", "SteeringUserMessage", "steeringUserMessage"):
                content = item.get("content", item.get("input"))
        if not isinstance(content, list):
            continue
        for block in content:
            decoded = decode_inline_image_block(block)
            if decoded and hashlib.sha256(decoded[0]).hexdigest() == expected_id:
                if include_source:
                    if record_offset is None:
                        return None
                    return (*decoded, (record_offset, len(line), hashlib.sha256(line).digest(), line.endswith(b"\n")))
                return decoded


def normalize_timestamp(value):
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if not math.isfinite(value) or value <= 0:
            return None
        val = int(value)
        return val * 1000 if val < 100_000_000_000 else val
    if isinstance(value, str):
        val_str = value.strip()
        if not val_str:
            return None
        if val_str.isdigit():
            val = int(val_str)
            if val <= 0:
                return None
            return val * 1000 if val < 100_000_000_000 else val
        try:
            parsed = datetime.fromisoformat(val_str.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            val = int(parsed.timestamp() * 1000)
            return val if val > 0 else None
        except (ValueError, OverflowError, OSError):
            return None
    return None




def apply_patches(state, patches):
    for patch in patches:
        path = patch.get("path", [])
        if isinstance(path, str):
            path = [p.replace("~1", "/").replace("~0", "~") for p in path.split("/")[1:]]
        if not path:
            if patch["op"] != "replace":
                raise ValueError("Unsupported root patch")
            state = copy.deepcopy(patch["value"])
            continue
        target = state
        for key in path[:-1]:
            target = target[int(key)] if isinstance(target, list) else target[key]
        key = path[-1]
        operation = patch["op"]
        if isinstance(target, list):
            index = len(target) if key == "-" else int(key)
            if operation == "add":
                target.insert(index, copy.deepcopy(patch["value"]))
            elif operation == "remove":
                target.pop(index)
            elif operation == "replace":
                target[index] = copy.deepcopy(patch["value"])
            else:
                raise ValueError("Unsupported list patch")
        elif operation == "remove":
            del target[key]
        elif operation in ("replace", "add"):
            target[key] = copy.deepcopy(patch["value"])
        else:
            raise ValueError("Unsupported patch")
    return state


def ordered_turns(state):
    history = state.get("turnHistory", {})
    if history.get("kind") != "canonical":
        return state.get("turns", [])
    history = history.get("history", {})
    entities = history.get("entitiesByKey", {})
    turns, seen = [], set()
    for island in history.get("islands", []):
        for entry in island.get("entries", []):
            key = entry.get("value")
            if key in entities and key not in seen:
                seen.add(key)
                turns.append(entities[key])
    return turns


def text_content(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(x.get("text", "")) for x in content if isinstance(x, dict) and x.get("type") in ("text", "input_text", "output_text", "inputText"))
    return ""


def items_array(items):
    if isinstance(items, list):
        return items
    if isinstance(items, dict):
        entities = items.get("entitiesByKey", {})
        if entities:
            return [entities[e["value"]] for island in items.get("islands", []) for e in island.get("entries", []) if e.get("value") in entities]
        return list(items.get("items", []))
    return []


def merge_turn_items(snapshot, observed):
    """Update native IDs without moving observed-only entries past the answer.

    Completion snapshots may omit steering inputs and tools. Keep each omitted
    run after its preceding shared anchor, before newly backfilled items. The
    snapshot owns shared item contents and their relative order; text is never
    an identity, and neither input is mutated.
    """
    known = {item['id'] for item in snapshot}
    prefix, after = [], {}
    bucket = prefix
    for item in observed:
        if item['id'] in known:
            bucket = after.setdefault(item['id'], [])
        else:
            bucket.append(item)
    merged = list(prefix)
    for item in snapshot:
        merged.append(item)
        merged.extend(after.get(item['id'], []))
    return copy.deepcopy(merged)


def request_id(item):
    """Return the bridge submission id attached to a desktop user message."""
    return item.get("clientId") or item.get("clientUserMessageId") or item.get("client_id")


def user_display_text(text):
    """Project native user envelopes for display; never change the send ledger."""
    if not isinstance(text, str):
        return text
    if "# Files mentioned by the user:" in text:
        marker = "\n## My request:\n"
        header = text.find("# Files mentioned by the user:")
        boundary = text.rfind(marker)
        if boundary > header:
            text = text[boundary + len(marker):].strip("\r\n") or text
    replies = question_replies(text)
    if replies and all(isinstance(r.get("question"), str) and isinstance(r.get("answer"), str) for r in replies):
        return "\n\n".join("问题：" + r["question"] + "\n回答：" + r["answer"] for r in replies)
    return text


def normalize_item(item):
    kind = item.get("type", "unknown")
    row = {"id": item.get("id"), "kind": kind, "status": item.get("status")}
    ts = normalize_timestamp(item.get("timestamp") or item.get("createdAt") or item.get("created_at") or item.get("time"))
    if ts is not None:
        row["timestamp"] = ts
    if kind in ("userMessage", "steeringUserMessage"):
        if kind == "steeringUserMessage":
            item = {**item, "content": item.get("input", [])}
        submission_request_id = request_id(item)
        if submission_request_id:
            row["requestId"] = str(submission_request_id)
        text = user_display_text(text_content(item.get("content", [])))
        row.update(role="user", text=text)
    elif kind in ("agentMessage", "assistantMessage"):
        row.update(role="assistant", text=item.get("text", ""), phase=item.get("phase"))
    elif kind in ("ImageView", "imageView"):
        raw = item.get("path", "")
        path = raw
        try:
            parsed = urlsplit(raw)
            if parsed.scheme == "file" and parsed.netloc in ("", "localhost"):
                file_path = unquote(parsed.path)
                # file:///D:/... has a leading slash on Windows too.
                if re.fullmatch(r"/[A-Za-z]:[\\/].+", file_path):
                    file_path = file_path[1:]
                path = url2pathname(file_path)
        except ValueError:
            path = raw
        row.update(role="activity", title="图片预览", text="", phase="commentary")
        if path:
            row["attachments"] = [{"type": "localImage", "path": path, "name": Path(path).name}]
    elif kind == "reasoning":
        row.update(role="activity", title="思考摘要", text="\n".join(item.get("summary", [])))
    elif kind == "commandExecution":
        row.update(role="activity", title="执行命令", text=item.get("command", ""), output=item.get("aggregatedOutput", ""), exitCode=item.get("exitCode"))
    elif kind == "fileChange":
        row.update(role="activity", title="文件变更", text="\n\n".join(str(c.get("path", "")) + "\n" + str(c.get("diff", "")) for c in item.get("changes", [])))
    elif kind in ("mcpToolCall", "dynamicToolCall"):
        row.update(role="activity", title=" · ".join(str(x) for x in (item.get("server"), item.get("tool", item.get("toolName"))) if x), text=json.dumps(item.get("arguments", {}), ensure_ascii=False, indent=2), output=json.dumps(item.get("result", item.get("contentItems", item.get("error", ""))), ensure_ascii=False, indent=2))
    elif kind == "error":
        row.update(role="error", text=item.get("message", "执行失败"))
    elif kind == "planImplementation":
        row.update(role="assistant", title="计划", text=item.get("planContent", ""))
    else:
        row.update(role="activity", title=kind, text=json.dumps(item, ensure_ascii=False, indent=2))
    # Preserve non-text descriptors, but replace Codex inline image payloads
    # with a content hash before the timeline can retain or serialize them.
    attachments = []
    if isinstance(item.get("content"), list):
        for part in item["content"]:
            if not isinstance(part, dict) or part.get("type") in ("text", "input_text", "output_text", "inputText"):
                continue
            normalized_image = inline_image_attachment(part)
            attachments.append(normalized_image if normalized_image is not None else part)
    if attachments:
        row["attachments"] = attachments
    return row


def permission_mode(state, *, legacy_reviewer=False):
    turns = ordered_turns(state)
    latest = state.get('latestThreadSettings') or {}
    params = (turns[-1].get('params') or {}) if turns else {}
    current = state.get('currentPermissions') or {}
    values = {**current, **params, **latest}
    profile = values.get('activePermissionProfile') or {}
    profile_id = values.get('permissions') or profile.get('id')
    policy = values.get('sandboxPolicy') or {}
    if profile_id == ':danger-full-access' or (not profile_id and policy.get('type') == 'dangerFullAccess'):
        return 'full-access' if values.get('approvalPolicy') == 'never' else 'custom'
    if profile_id == ':workspace' or (not profile_id and policy.get('type') == 'workspaceWrite'):
        if values.get('approvalPolicy') == 'on-request':
            reviewer = values.get('approvalsReviewer')
            return 'auto-review' if reviewer == 'auto_review' or (legacy_reviewer and reviewer == 'guardian_subagent') else 'ask'
    return 'custom'


def context_usage(state):
    """Last request occupancy, never the cumulative thread billing counter."""
    info = state.get('latestTokenUsageInfo')
    if not isinstance(info, dict): return None
    last = info.get('last')
    if not isinstance(last, dict): return None
    used, window = last.get('totalTokens'), info.get('modelContextWindow')
    if type(used) is not int or used < 0: return None
    return {'usedTokens': used,
            'contextWindow': window if type(window) is int and window > 0 else None,
            'cached': state.get('tokenUsageFromHistory') is True}


def token_usage(state):
    """Cumulative thread token counts, when Codex provides a complete total."""
    info = state.get('latestTokenUsageInfo')
    total = info.get('total') if isinstance(info, dict) else None
    if not isinstance(total, dict): return None
    input_tokens, output_tokens, total_tokens = (total.get(key) for key in
                                                 ('inputTokens', 'outputTokens', 'totalTokens'))
    if any(type(value) is not int or value < 0 for value in
           (input_tokens, output_tokens, total_tokens)):
        return None
    cached = total.get('cachedInputTokens', 0)
    reasoning = total.get('reasoningOutputTokens', 0)
    if (type(cached) is not int or cached < 0 or type(reasoning) is not int or reasoning < 0
            or cached > input_tokens):
        return None
    return {'inputTokens': input_tokens, 'cachedInputTokens': cached,
            'outputTokens': output_tokens, 'reasoningOutputTokens': reasoning,
            'totalTokens': total_tokens}


def native_task_timing(state, turns):
    """Keep the native turn clock; observing a thread never starts a task."""
    if not isinstance(state.get("threadRuntimeStatus"), dict) or state["threadRuntimeStatus"].get("type") != "active" or not turns:
        return None
    turn = turns[-1]
    identifier = turn.get("turnId") or turn.get("id")
    started = normalize_timestamp(turn.get("turnStartedAtMs") or turn.get("startedAt"))
    if turn.get("status") != "inProgress" or not isinstance(identifier, str) or not identifier.strip() or started is None:
        return None
    return {"taskId": identifier, "startedAt": started}


def snapshot_effort(state):
    """Current native settings only; explicit null never borrows an old turn."""
    settings = state.get("latestThreadSettings") or {}
    collaboration = state.get("latestCollaborationMode") or {}
    mode = collaboration.get("settings") or {} if isinstance(collaboration, dict) else {}
    for obj, keys in ((state, ("latestReasoningEffort",)),
                      (settings, ("effort", "reasoningEffort", "reasoning_effort")),
                      (mode, ("reasoning_effort", "effort", "reasoningEffort"))):
        if not isinstance(obj, dict):
            continue
        for key in keys:
            if key in obj:
                value = obj[key]
                return value if isinstance(value, str) and value.strip() else None
    return None


def normalize_state(state, connected=True, *, include_turns=True):
    turns = ordered_turns(state)
    result = []
    for ordinal, turn in enumerate(turns if include_turns else []):
        items = items_array(turn.get("items", []))
        messages, calls = [], {}
        for item in items:
            kind = item.get('type')
            if kind in ('function_call', 'custom_tool_call'):
                message = {'id': item.get('call_id', item.get('id')), 'kind': 'storedToolEvent',
                           'role': 'activity', 'title': item.get('name') or '工具调用',
                           'text': str(item.get('arguments', item.get('input', '')))}
                ts = normalize_timestamp(item.get('timestamp') or item.get('createdAt') or item.get('created_at') or item.get('time'))
                if ts is not None:
                    message['timestamp'] = ts
                calls[message['id']] = message
                messages.append(message)
            elif kind in ('function_call_output', 'custom_tool_call_output') and item.get('call_id') in calls:
                output = item.get('output', '')
                calls[item['call_id']]['output'] = output if isinstance(output, str) else json.dumps(output, ensure_ascii=False)
                ts = normalize_timestamp(item.get('timestamp') or item.get('createdAt') or item.get('created_at') or item.get('time'))
                if ts is not None and 'timestamp' not in calls[item['call_id']]:
                    calls[item['call_id']]['timestamp'] = ts
            else:
                messages.append(normalize_item(item))
        if not any(x.get("role") == "user" for x in messages):
            opening = text_content(turn.get("params", {}).get("input", []))
            if opening:
                opening_row = {"id": "opening-" + str(turn.get("turnId", ordinal)), "role": "user", "kind": "userMessage", "text": opening}
                opening_ts = normalize_timestamp(turn.get("params", {}).get("timestamp") or (turn.get("params") or {}).get("createdAt"))
                if opening_ts is not None:
                    opening_row["timestamp"] = opening_ts
                messages.insert(0, opening_row)
        params = turn.get('params') or {}
        settings = (params.get('collaborationMode') or {}).get('settings') or {}
        model = params.get('model') or settings.get('model') or turn.get('model')
        effort = params.get('effort') or params.get('reasoningEffort') or settings.get('reasoning_effort') or turn.get('reasoningEffort')
        turn_started = normalize_timestamp(turn.get("turnStartedAtMs") or turn.get("startedAt"))
        result.append({"model": model, "effort": effort, "id": turn.get("turnId") or str(ordinal), "status": turn.get("status"),
                       "startedAt": turn_started, "messages": messages,
                       "actionable": bool(turn.get("turnId")) and turn.get("turnId") != "history",
                       "error": turn.get("error"), "diff": turn.get("diff")})
    history = state.get("turnHistory", {}).get("history", {})
    settings = state.get('latestThreadSettings') or {}
    tier = settings if 'serviceTier' in settings else (turns[-1].get('params') or {}) if turns else {}
    return {"id": state.get("id", state.get("sessionId")), "title": state.get("title") or "未命名聊天",
            "cwd": state.get("cwd"), "model": state.get("latestModel"), "provider": state.get("modelProvider"), "effort": snapshot_effort(state),
            "connected": connected, "status": state["threadRuntimeStatus"].get("type", "unknown") if isinstance(state.get("threadRuntimeStatus"), dict) else "unknown",
            "taskTiming": native_task_timing(state, turns),
            "permissionMode": permission_mode(state),
            "contextUsage": context_usage(state),
            "tokenUsage": token_usage(state),
            "collaborationMode": (state.get("latestCollaborationMode") or {}).get("mode"),
            **({'serviceTier': tier['serviceTier']} if 'serviceTier' in tier else {}),
            "goal": copy.deepcopy(state.get("threadGoal") or state.get("completedThreadGoal")),
            "turns": result, "requests": pending_requests(state),
            "historyComplete": history.get("isComplete", state.get("turnsPagination", {}).get("hasLoadedOldest", True))}


def pending_requests(state):
    turns = ordered_turns(state)
    requests = []
    for request in state.get("requests", []):
        normalized = normalize_request(request)
        item_id = request.get("params", {}).get("itemId")
        related = next((item for turn in turns for item in items_array(turn.get("items")) if item.get("id") == item_id), None) if item_id else None
        if related and normalized["supported"]:
            if request.get("method") == "item/fileChange/requestApproval":
                normalized["params"]["changes"] = copy.deepcopy(related.get("changes", []))
            elif request.get("method") == "item/commandExecution/requestApproval" and not normalized["params"].get("command"):
                normalized["params"]["command"] = related.get("command", "")
        requests.append(normalized)
    return requests + async_requests(state)


def computer_use_approval(params):
    """Expose only the scope choices present in the live desktop approval."""
    meta = params.get('_meta') or {}
    if not isinstance(meta, dict) or meta.get('codex_approval_kind') != 'mcp_tool_call':
        return None
    connector = re.sub(r'[^a-z0-9]+', '-', str(meta.get('connector_id', '')).lower()).strip('-')
    tool = meta.get('tool_params') or {}
    app = tool.get('app') if isinstance(tool, dict) else None
    schema = params.get('requestedSchema') or {}
    if (params.get('mode', 'form') != 'form' or not (connector == 'computer-use' or connector.startswith('computer-use-'))
            or not isinstance(app, str) or not app.strip() or schema.get('properties') or schema.get('required')):
        return None
    modes = meta.get('persist', [])
    if isinstance(modes, str):
        modes = [modes]
    if not isinstance(modes, list):
        modes = []
    return {'app': app, 'persistModes': [mode for mode in ('session', 'always') if mode in modes]}


def normalize_request(request):
    result = {"id": request.get("id"), "method": request.get("method"), "params": {}}
    params = request.get("params", {})
    method = request.get("method")
    fields = {
        "item/commandExecution/requestApproval": ("command", "cwd", "reason", "availableDecisions", "networkApprovalContext"),
        "item/fileChange/requestApproval": ("reason", "grantRoot", "changes"),
        "item/permissions/requestApproval": ("reason", "permissions"),
        "item/tool/requestUserInput": ("questions",),
        "tool/requestUserInput": ("questions",),
        "item/plan/requestImplementation": ("turnId", "planContent"),
        "mcpServer/elicitation/request": ("serverName", "message", "mode", "requestedSchema"),
    }
    # Identity verification is intentionally desktop-only, including its challenge data.
    verification = "openai/userVerification" in json.dumps(params.get("_meta", {})) or "openai/userVerification" in params
    result["supported"] = method in fields and not verification
    if method == "mcpServer/elicitation/request" and (params.get("mode", "form") != "form" or not form_supported(params.get("requestedSchema", {}))):
        result["supported"] = False
    if result["supported"]:
        result["params"] = {k: copy.deepcopy(params[k]) for k in fields[method] if k in params}
        if method == 'mcpServer/elicitation/request':
            computer = computer_use_approval(params)
            if computer:
                result['params']['computerUse'] = computer
    else:
        result["params"] = {"message": "请在桌面 App 处理此请求"}
    return result


def form_supported(schema):
    if schema.get("type") != "object" or set(schema) - {"type", "properties", "required", "title", "description", "$schema", "additionalProperties"}:
        return False
    allowed = {"type", "title", "description", "enum", "enumNames", "default", "minLength", "maxLength", "minimum", "maximum"}
    return all(isinstance(field, dict) and not set(field) - allowed and field.get("type", "string") in ("string", "number", "integer", "boolean") for field in schema.get("properties", {}).values())


def question_replies(text):
    prefix, suffix = "<send_user_message_question_reply>", "</send_user_message_question_reply>"
    if not text.strip().startswith(prefix) or not text.strip().endswith(suffix):
        return []
    try:
        value = json.loads(text.strip()[len(prefix):-len(suffix)])
        return value if isinstance(value, list) and all(isinstance(r, dict) for r in value) else []
    except ValueError:
        return []


def async_requests(state):
    result = []
    turns = ordered_turns(state)
    for turn in turns[-1:]:
        if turn.get("status") not in ("inProgress", "completed"):
            continue
        items = items_array(turn.get("items"))
        answered = set()
        for item in items:
            if item.get("type") == "userMessage" or (item.get("type") == "steeringUserMessage" and item.get("status") == "accepted"):
                text = text_content(item.get("content", item.get("input", [])))
                answered.update(r.get("questionItemId") for r in question_replies(text))
        for item in items:
            if item.get("type") != "agentMessage" or not item.get("questions"):
                continue
            questions = []
            for index, question in enumerate(item["questions"]):
                key = json.dumps(["request_user_input_async", item["id"], index], ensure_ascii=False, separators=(",", ":"))
                if key not in answered:
                    questions.append({"id": key, "question": question["title"], "options": [{"label": o} for o in (question.get("options") or [])]})
            if questions:
                result.append({"id": "async:" + str(turn.get("turnId")) + ":" + item["id"], "method": "bridge/requestUserInputAsync",
                               "supported": True, "params": {"questions": questions}})
    return result
