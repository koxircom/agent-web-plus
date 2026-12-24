"""Isolated real HTTP gateway with a controlled native queue and receipt."""
import json
import os
import signal
import tempfile
import threading
import uuid
from pathlib import Path

from bridge.api.httpd import GatewayServer
from bridge.features.workspace.uploads import Uploads


class ControlledGateway:
    standalone = True
    clients = None

    def __init__(self, thread_id, cwd, data_dir, state_path):
        self.thread_id = thread_id
        self.cwd = cwd
        self.uploads = Uploads(data_dir)
        self.state_path = state_path
        self.lock = threading.RLock()
        self.queue_rows = []
        self.receipt = None
        self.state = {'sendCount': 0, 'receiptReadCount': 0, 'receiptReadIds': []}

    def for_host(self, host):
        if host != 'local':
            raise KeyError(host)
        return self

    def _save_state(self):
        temporary = self.state_path.with_suffix('.tmp')
        temporary.write_text(json.dumps(self.state, ensure_ascii=False), encoding='utf-8')
        temporary.replace(self.state_path)

    def view(self, thread_id, background=False, metadata=False):
        if thread_id != self.thread_id:
            raise KeyError(thread_id)
        return {'id': thread_id, 'cwd': str(self.cwd), 'title': 'isolated gateway fixture',
                'status': 'idle', 'connected': True, 'sequence': 1,
                'historyComplete': True, 'submissions': list(self.queue_rows)}

    def timeline_read(self, thread_id, limit=50, before=None):
        meta = self.view(thread_id, background=True)
        return {'epoch': 'isolated-fixture-epoch', 'sequence': meta['sequence'], 'rows': [],
                'meta': meta, 'hasMore': False}

    def upload(self, thread_id, identifier, name, data):
        if thread_id != self.thread_id:
            raise KeyError(thread_id)
        return self.uploads.put(thread_id, identifier, name, data)

    def send(self, thread_id, text, submission_id, mode='send', skills=None, *, work_mode=None,
             attachments=None, ui_locale=None, client_request_id=None):
        if thread_id != self.thread_id:
            raise KeyError(thread_id)
        with self.lock:
            self.state['sendCount'] += 1
            queue_id = str(uuid.uuid4())
            rows = []
            for identifier in attachments or []:
                item = self.uploads.get(thread_id, identifier)
                rows.append({'id': identifier, 'name': item['name'], 'sha256': item['sha256'],
                             'size': item['size']})
            row = {'id': queue_id, 'nativeSubmissionId': submission_id,
                   'clientRequestId': client_request_id, 'text': text,
                   'status': 'queued', 'mode': mode}
            self.queue_rows = [row]
            self.receipt = {'id': submission_id, 'clientRequestId': client_request_id,
                            'status': 'queued', 'nativeQueueConfirmed': True,
                            'nativeQueueId': queue_id, 'nativeQueueRejected': False,
                            'persistedUserConfirmed': False}
            self.state.update({'threadId': thread_id, 'submissionId': submission_id,
                               'clientRequestId': client_request_id, 'text': text,
                               'mode': mode, 'attachments': list(attachments or []),
                               'uploaded': rows, 'queueItem': row, 'receipt': self.receipt})
            self._save_state()
            return {'id': submission_id, 'status': 'queued', 'nativeQueueConfirmed': True,
                    'nativeQueueId': queue_id, 'queuedSubmissions': list(self.queue_rows)}

    def submission_receipt(self, thread_id, submission_id):
        if thread_id != self.thread_id:
            raise KeyError(thread_id)
        with self.lock:
            if not self.receipt or self.receipt['id'] != submission_id:
                raise KeyError(submission_id)
            self.state['receiptReadCount'] += 1
            self.state['receiptReadIds'].append(submission_id)
            self._save_state()
            return dict(self.receipt)


def main():
    thread_id = os.environ['FIXTURE_THREAD_ID']
    with tempfile.TemporaryDirectory(prefix='awp-attempt-route-e2e-') as directory:
        root = Path(directory)
        cwd = root / 'project'; cwd.mkdir(mode=0o700)
        data_dir = root / 'gateway'; data_dir.mkdir(mode=0o700)
        web_dir = root / 'web'; web_dir.mkdir(mode=0o700)
        state_path = root / 'state.json'
        bridge = ControlledGateway(thread_id, cwd, data_dir, state_path)
        config = {'auth': {'mode': 'none'}, 'origins': [], 'port': 0, 'localAccess': True}
        server = GatewayServer(('127.0.0.1', 0), bridge, config, web_dir,
                               data_dir=str(data_dir), api_only=True)
        port = server.server_address[1]
        origin = f'http://127.0.0.1:{port}'
        server.origins.add(origin)
        server.hosts.add(f'127.0.0.1:{port}')
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        stopped = threading.Event()
        signal.signal(signal.SIGTERM, lambda *_: stopped.set())
        try:
            print(json.dumps({'port': port, 'threadId': thread_id,
                              'statePath': str(state_path)}), flush=True)
            stopped.wait(120)
        finally:
            server.shutdown()
            server.server_close()
            worker.join(timeout=2)


if __name__ == '__main__':
    main()
