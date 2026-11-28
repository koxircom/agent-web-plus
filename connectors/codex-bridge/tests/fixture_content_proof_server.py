"""Ephemeral HTTP gateway and synthetic rollout for cross-layer proof tests."""
import base64
import hashlib
import os
import json
import signal
import sys
import tempfile
import threading
import uuid
from pathlib import Path
from types import SimpleNamespace

from bridge.api.httpd import GatewayServer
from bridge.clients.codex.standalone import StandaloneBridge
from bridge.features.sessions.attachment_prompt import format_attachment_prompt
from bridge.features.sessions.store import SessionStore
from bridge.features.workspace.uploads import Uploads


def native_id(value):
    return str(uuid.UUID(hashlib.sha256(('pi-web-codex:' + value).encode()).hexdigest()[:32]))


def main():
    with tempfile.TemporaryDirectory(prefix='awp-proof-e2e-') as temp:
        root = Path(temp)
        home = root / 'history'; home.mkdir(mode=0o700)
        (home / 'sessions').mkdir(mode=0o700)
        rollout = home / 'sessions' / 'rollout.jsonl'; rollout.touch()
        shared = root / 'shared'; shared.mkdir(mode=0o700)
        data_dir = root / 'gateway'; data_dir.mkdir(mode=0o700)
        web = root / 'web'; web.mkdir()
        thread_id = os.environ['FIXTURE_THREAD_ID']
        request_id = os.environ['FIXTURE_REQUEST_ID']
        submission_id = os.environ['FIXTURE_NATIVE_ID']
        image_id = native_id(submission_id + ':image:0')
        image = b'\x89PNG\r\n\x1a\n' + b'isolation-only-content'
        uploads = Uploads(data_dir, shared_root=shared, protected_roots=[home], shared_max_bytes=50 * 1024 * 1024)
        uploads.put(thread_id, image_id, '图片-1.png', image)
        row = uploads.get(thread_id, image_id)
        message = 'synthetic proof message'
        native_text = format_attachment_prompt(message, [{'name': row['name'], 'path': row['path']}])
        item = {'type': 'UserMessage', 'id': str(uuid.uuid4()), 'client_id': submission_id,
                'content': [{'type':'text', 'text':native_text, 'text_elements':[]}, {'type':'local_image', 'path':row['path']}]}
        record = {'type':'event_msg', 'payload':{'type':'item_completed', 'item':item}}
        rollout.write_text(json.dumps(record, ensure_ascii=False) + '\n', encoding='utf-8')
        store = SessionStore(home); store.get = lambda sid: {'id': sid, 'rollout_path': str(rollout)}
        bridge = SimpleNamespace(standalone=True, clients=None, _record=lambda _: {'runtime':'history', 'submissions':{submission_id:{'clientRequestId':request_id}}}, history=store, uploads=uploads)
        bridge.verify_persisted_original = lambda sid, submission, body: StandaloneBridge.verify_persisted_original(bridge, sid, submission, body)
        server = GatewayServer(('127.0.0.1', 0), bridge, {'auth': {'mode':'none'}, 'origins':[], 'port':0, 'localAccess':True}, web, data_dir=str(data_dir), api_only=True)
        port = server.server_address[1]
        server.origins.add(f'http://127.0.0.1:{port}'); server.hosts.add(f'127.0.0.1:{port}')
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        stop = threading.Event()
        signal.signal(signal.SIGTERM, lambda *_: stop.set())
        print(json.dumps({'port':port, 'thread':thread_id, 'request':request_id, 'message':message,
                          'image':base64.b64encode(image).decode(), 'nativePath':row['path'],
                          'rollout':str(rollout), 'record':record}), flush=True)
        try:
            stop.wait(120)
        finally:
            server.shutdown(); server.server_close(); worker.join(timeout=2)


if __name__ == '__main__':
    main()
