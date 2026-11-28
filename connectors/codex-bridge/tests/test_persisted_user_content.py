"""Persisted user delivery requires the exact native text and image paths."""
import json
import os
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

from bridge.features.sessions import store as store_module
from bridge.features.sessions.store import SessionStore


class PersistedUserContentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        (self.home / 'sessions').mkdir()
        self.path = self.home / 'sessions' / 'rollout.jsonl'
        self.thread = 'synthetic-thread'
        self.client = 'synthetic-client-id'
        self.store = SessionStore(self.home)
        self.store.get = lambda _thread: {'id': self.thread, 'rollout_path': str(self.path)}

    @staticmethod
    def user_receipt(client, text='expected text', paths=(), *, native_id='native-user',
                     text_elements=(), extra_text_fields=None, extra_image_fields=None):
        text_part = {'type': 'text', 'text': text, 'text_elements': list(text_elements)}
        if extra_text_fields:
            text_part.update(extra_text_fields)
        content = [text_part]
        for path in paths:
            part = {'type': 'local_image', 'path': path}
            if extra_image_fields:
                part.update(extra_image_fields)
            content.append(part)
        item = {'type': 'UserMessage', 'id': native_id, 'client_id': client, 'content': content}
        return {'type': 'event_msg', 'payload': {'type': 'item_completed', 'item': item}}

    def write_records(self, *records):
        self.path.write_bytes(b''.join(json.dumps(record).encode('utf-8') + b'\n' for record in records))

    def matches(self, text='expected text', paths=()):
        return self.store.matches_persisted_user_content(self.thread, self.client, text, list(paths))

    def test_same_client_id_with_body_b_does_not_prove_original_a(self):
        self.write_records(self.user_receipt(self.client, text='SYNTHETIC BODY B'))
        self.assertFalse(self.matches('SYNTHETIC ORIGINAL A'))

        self.write_records(self.user_receipt(self.client, text='SYNTHETIC ORIGINAL A'))
        self.assertTrue(self.matches('SYNTHETIC ORIGINAL A'))

    def test_text_and_image_paths_match_exactly_and_in_order(self):
        first, second = '/synthetic/images/red.png', '/synthetic/images/blue.png'
        text = '# Files mentioned by the user:\n\n' + json.dumps(
            {'name': 'red.png', 'path': first}, ensure_ascii=False) + '\n\n## My request:\ncompare these'
        self.write_records(self.user_receipt(self.client, text=text, paths=[first, second]))
        self.assertTrue(self.matches(text, [first, second]))
        self.assertFalse(self.matches(text, [second, first]))
        self.assertFalse(self.matches(text, [first, '/synthetic/images/other.png']))

    def test_any_conflicting_duplicate_client_id_poisoned_but_exact_duplicates_are_ok(self):
        exact = self.user_receipt(self.client, native_id='native-one')
        duplicate = self.user_receipt(self.client, native_id='native-two')
        self.write_records(exact, duplicate)
        self.assertTrue(self.matches())

        self.write_records(exact, duplicate, self.user_receipt(self.client, text='conflicting body'))
        self.assertFalse(self.matches())

    def test_missing_or_unsupported_content_and_identity_fail_closed(self):
        cases = [
            self.user_receipt(self.client, text_elements=['non-empty']),
            self.user_receipt(self.client, extra_text_fields={'annotation': 'unsupported'}),
            self.user_receipt(self.client, extra_image_fields={'annotation': 'unsupported'}, paths=['/img/a.png']),
            self.user_receipt(self.client, native_id='  '),
        ]
        no_content = self.user_receipt(self.client)
        del no_content['payload']['item']['content']
        cases.append(no_content)
        unsupported = self.user_receipt(self.client)
        unsupported['payload']['item']['content'].append({'type': 'audio', 'path': '/synthetic/a.wav'})
        cases.append(unsupported)
        for record in cases:
            with self.subTest(record=record):
                self.write_records(record)
                self.assertFalse(self.matches())

        self.write_records(self.user_receipt('another-client'))
        self.assertFalse(self.matches())
        self.assertFalse(self.store.matches_persisted_user_content(self.thread, self.client, '', []))

    def test_conflicting_identity_alias_and_corrupt_candidate_fail_closed(self):
        record = self.user_receipt(self.client)
        record['payload']['item']['clientId'] = 'different-client'
        self.write_records(record)
        self.assertFalse(self.matches())

        self.path.write_bytes((json.dumps({'type': 'event_msg', 'client_id': self.client})[:-1] + '\n').encode())
        self.assertFalse(self.matches())

    def test_unterminated_tail_never_counts_as_complete_rollout_proof(self):
        self.path.write_bytes(json.dumps(self.user_receipt(self.client)).encode() + b'\n'
                              + b'{"event_msg":"partial","client_id":"' + self.client.encode())
        self.assertFalse(self.matches())

    def test_append_or_replace_during_read_is_unstable(self):
        self.write_records(self.user_receipt(self.client))
        original_open = store_module.open_rollout

        @contextmanager
        def append_after_read(path, source=None):
            with original_open(path, source=source) as stream:
                yield stream
            with Path(path).open('ab') as target:
                target.write(b'{}\n')

        with patch.object(store_module, 'open_rollout', append_after_read):
            self.assertFalse(self.matches())

        self.write_records(self.user_receipt(self.client))

        @contextmanager
        def replace_after_read(path, source=None):
            with original_open(path, source=source) as stream:
                yield stream
            replacement = Path(path).with_suffix('.replacement')
            replacement.write_bytes(Path(path).read_bytes())
            os.replace(replacement, path)

        with patch.object(store_module, 'open_rollout', replace_after_read):
            self.assertFalse(self.matches())

        self.write_records(self.user_receipt(self.client))
        original_path_open = Path.open
        replaced = False

        def replace_before_open(path, mode='r', *args, **kwargs):
            nonlocal replaced
            if path == self.path and mode == 'rb' and not replaced:
                replaced = True
                replacement = path.with_suffix('.replacement')
                with original_path_open(path, 'rb') as source:
                    payload = source.read()
                with original_path_open(replacement, 'wb') as target:
                    target.write(payload)
                os.replace(replacement, path)
            return original_path_open(path, mode, *args, **kwargs)

        with patch.object(Path, 'open', replace_before_open):
            self.assertFalse(self.matches())
        self.assertTrue(replaced)

    def test_rollout_identity_change_during_scan_is_unstable(self):
        other = self.home / 'sessions' / 'other.jsonl'
        self.write_records(self.user_receipt(self.client))
        other.write_bytes(self.path.read_bytes())
        calls = 0

        def get_current(_thread):
            nonlocal calls
            calls += 1
            return {'id': self.thread if calls == 1 else 'different-thread',
                    'rollout_path': str(self.path if calls == 1 else other)}

        self.store.get = get_current
        self.assertFalse(self.matches())


if __name__ == '__main__':
    unittest.main()
