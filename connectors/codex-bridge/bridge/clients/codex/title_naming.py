"""Project the title worker's status without changing native thread metadata."""
import json
import re
import time
from pathlib import Path

PLACEHOLDERS = {'新聊天', '新对话', '未命名聊天', '未命名会话', 'new chat', 'new conversation'}


def set_initial_title(backend, thread_id, message):
    """Name a new placeholder thread from its first accepted user message."""
    if not isinstance(message, str):
        return False
    text = message.strip()
    if text.startswith('# Files mentioned by the user:'):
        _, marker, text = text.partition('## My request:')
        if not marker:
            return False
    if text.startswith(('# AGENTS.md instructions', '<environment_context>')):
        return False
    title = re.split(r'[。！？!?\r\n]|\.(?:\s|$)', text.strip(), maxsplit=1)[0]
    title = re.sub(r'\s+', ' ', title).strip().lstrip('# ')
    if not title:
        return False
    title = title if len(title) <= 40 else title[:39].rstrip() + '…'
    thread = backend.request('thread/read', {'threadId': thread_id, 'includeTurns': False}, timeout=10).get('thread') or {}
    if str(thread.get('name') or '').strip().casefold() not in PLACEHOLDERS:
        return False
    backend.request('thread/name/set', {'threadId': thread_id, 'name': title}, timeout=10)
    return True


def read_status(home):
    path = Path(home) / 'title-naming-status.json'
    try:
        if path.stat().st_size > 512_000:
            return {'serviceError': True}
        data = json.loads(path.read_text(encoding='utf-8'))
        if (not isinstance(data, dict) or data.get('version') != 1
                or not isinstance(data.get('checkedAt'), (int, float))
                or not isinstance(data.get('failures'), dict)):
            return {'serviceError': True}
        if not 0 <= time.time() - data['checkedAt'] <= 60:
            return {'serviceError': True}
        return data
    except FileNotFoundError:
        return None  # This Codex home may not have an automatic title worker.
    except (OSError, ValueError):
        return {'serviceError': True}


def project_status(row, snapshot):
    if snapshot is None or not (row.get('first_user_message') or '').strip():
        return None
    name = (row.get('name') or '').strip()
    import re
    base = re.sub(r'^(?:(?:🟢|🔵)\s*)?[ON]\s+', '', name)
    if base.casefold() not in PLACEHOLDERS:
        return None
    if snapshot.get('serviceError'):
        return {'status': 'failed', 'message': '自动命名服务暂不可用，恢复后将自动重试'}
    failure = (snapshot.get('failures') or {}).get(row['id'])
    if not isinstance(failure, dict) or failure.get('observedName') != row.get('name'):
        return None
    message = ('未能提取首条请求标题，可手工重命名' if failure.get('code') == 'request_unavailable'
               else '自动命名失败，稍后将自动重试；也可手工重命名')
    return {'status': 'failed', 'message': message}
