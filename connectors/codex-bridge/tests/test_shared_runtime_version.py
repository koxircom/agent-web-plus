"""Self-reported version remains bound to one synthetic shared socket."""
import json
import multiprocessing
import os
from pathlib import Path
import socket
import tempfile
import time
import unittest

from bridge.clients.codex.shared_runtime import SharedRuntime, _reported_server_version
from test_shared_runtime import _handshake, _read_client_json, _send_frame

HOME = '/synthetic/codex-home'

def result(version='0.171.0', home=HOME):
    return {'userAgent': f'pi_web_shared/{version} (Linux 6.1; x86_64) fixture',
            'codexHome': home, 'platformFamily': 'unix', 'platformOs': 'linux'}

def server(path, control):
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(path); listener.listen(2); listener.settimeout(5)
        control.send(('ready', os.getpid(), os.getuid()))
        for version in ('0.171.0', '0.172.0'):
            stream, _ = listener.accept()
            with stream:
                stream.settimeout(5); _handshake(stream)
                request = _read_client_json(stream)
                assert request['method'] == 'initialize'
                _send_frame(stream, 1, json.dumps({'id': request['id'], 'result': result(version)}).encode())
                assert _read_client_json(stream) == {'method':'initialized'}
                control.send(('initialized', version))
                assert control.recv() == 'disconnect'

def server_once(path, control, response):
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(path); listener.listen(1); listener.settimeout(5)
        control.send('ready')
        stream, _ = listener.accept()
        with stream:
            stream.settimeout(5); _handshake(stream)
            request = _read_client_json(stream)
            _send_frame(stream, 1, json.dumps({'id':request['id'], 'result':response}).encode())
            assert _read_client_json(stream) == {'method':'initialized'}
            control.send('initialized')
            assert control.recv() == 'disconnect'

class SharedRuntimeVersionTests(unittest.TestCase):
    def test_only_strict_matching_initialize_is_reported(self):
        self.assertEqual(_reported_server_version(result(), Path(HOME)), '0.171.0')
        self.assertEqual(_reported_server_version({**result(), 'userAgent':'codex_cli_rs/0.171.0 (Linux 6.1; x86_64) terminal'}, Path(HOME)), '0.171.0')
        self.assertEqual(_reported_server_version({**result(), 'userAgent':'codex_app_server/1.2.3'}, Path(HOME)), '1.2.3')
        self.assertEqual(_reported_server_version({**result(), 'userAgent':'codex_app_server/1.2.3-alpha.1'}, Path(HOME)), '1.2.3-alpha.1')
        bad = [
            result(home='/another/home'),
            {**result(), 'codexHome': None},
            {**result(), 'platformFamily':'windows'},
            {**result(), 'platformOs':'windows'},
            {**result(), 'userAgent':'bad/1.2.3 injected pi_web_shared/0.171.0 (Linux; x)'},
            {**result(), 'userAgent':'pi_web_shared/0.171.0\nfoo (Linux; x)'},
            {**result(), 'userAgent':'pi_web_shared/0.171.0 (Linux; x)\nforged'},
            {**result(), 'userAgent':'codex_app_server/1.2.3\nforged'},
            {**result(), 'userAgent':'codex_app_server/1.2.3\x00'},
            {**result(), 'userAgent':'pi_web_shared/0.171.0 (Linux\x00; x)'},
            {**result(), 'userAgent':'codex_app_server/1.2.3 (Linux; x)\x7f'},
            {**result(), 'userAgent':'codex_app_server/１.2.3'},
            {**result(), 'userAgent':'pi_web_shared/0.171.0 (Linux; x) ' + 'x'*1025},
            {**result(), 'userAgent':'pi_web_shared/0.171 (Linux; x)'},
            {**result(), 'userAgent':None},
        ]
        for value in bad:
            with self.subTest(value=str(value)[:100]):
                self.assertIsNone(_reported_server_version(value, Path(HOME)))
        self.assertIsNone(_reported_server_version(result(), None))

    def test_real_socket_process_reconnect_drops_old_generation(self):
        with tempfile.TemporaryDirectory(prefix='awp-version-fixture-') as folder:
            path = str(Path(folder)/'socket')
            parent, child = multiprocessing.Pipe()
            process = multiprocessing.Process(target=server, args=(path,child))
            process.start(); child.close()
            runtime = SharedRuntime(path, lambda _: None, home=HOME)
            try:
                self.assertTrue(parent.poll(5)); state, pid, uid = parent.recv()
                self.assertEqual(state, 'ready'); self.assertEqual(uid, os.getuid()); self.assertNotEqual(pid, os.getpid())
                self.assertIsNone(runtime.reported_server_version())
                runtime.start(); self.assertEqual(parent.recv(), ('initialized','0.171.0'))
                self.assertEqual(runtime.reported_server_version(), '0.171.0')
                parent.send('disconnect')
                deadline=time.monotonic()+5
                while runtime.running and time.monotonic()<deadline: time.sleep(.01)
                self.assertFalse(runtime.running); self.assertIsNone(runtime.reported_server_version())
                runtime.start(); self.assertEqual(parent.recv(), ('initialized','0.172.0'))
                self.assertEqual(runtime.reported_server_version(), '0.172.0')
                parent.send('disconnect')
            finally:
                runtime.close(); process.join(6)
                if process.is_alive(): process.terminate(); process.join()
                parent.close()
            self.assertEqual(process.exitcode, 0)

    def test_actual_socket_rejects_wrong_home_and_malicious_user_agent(self):
        cases = [({**result(), 'userAgent':'codex_app_server/1.2.3'}, '1.2.3'),
                 ({**result(home='/another/home'), 'userAgent':'codex_app_server/1.2.3'}, None),
                 ({**result(), 'userAgent':'codex_app_server/1.2.3\x00'}, None),
                 ({**result(), 'userAgent':'pi_web_shared/0.171.0 (Linux; x)\nforged'}, None)]
        for response, expected in cases:
            with self.subTest(response=response), tempfile.TemporaryDirectory(prefix='awp-version-fixture-') as folder:
                path=str(Path(folder)/'socket'); parent,child=multiprocessing.Pipe()
                process=multiprocessing.Process(target=server_once,args=(path,child,response))
                process.start();child.close();runtime=SharedRuntime(path,lambda _:None,home=HOME)
                try:
                    self.assertTrue(parent.poll(5));self.assertEqual(parent.recv(),'ready')
                    runtime.start();self.assertEqual(parent.recv(),'initialized')
                    self.assertTrue(runtime.running)
                    self.assertEqual(runtime.reported_server_version(), expected)
                    parent.send('disconnect')
                finally:
                    runtime.close();process.join(6)
                    if process.is_alive():process.terminate();process.join()
                    parent.close()
                self.assertEqual(process.exitcode,0)

if __name__ == '__main__': unittest.main()
