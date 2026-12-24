"""Timeline generations come only from an exact persistent submission key."""
import threading
import tempfile
import unittest
from types import SimpleNamespace

from test_shared_bridge import SharedBridgeTests, ID
from bridge.features.sessions.timeline import Timeline


class NativeSubmissionTimelineTests(unittest.TestCase):
    def test_exact_ledger_ids_survive_client_id_projection_and_turn_fallback_has_none(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, _, _ = SharedBridgeTests().fixture(root)
            generation_a = '01901234-5678-7000-8000-000000000010'
            generation_b = '01901234-5678-7000-8000-000000000011'
            fallback_generation = '01901234-5678-7000-8000-000000000012'
            unmapped_generation = '01901234-5678-7000-8000-000000000013'
            browser_request = 'browser-request-shared'
            bridge.records['threads'][ID]['submissions'] = {
                generation_a: {'turnId': 'turn-a', 'mode': 'send', 'status': 'accepted',
                               'clientRequestId': browser_request},
                generation_b: {'turnId': 'turn-b', 'mode': 'send', 'status': 'accepted',
                               'clientRequestId': browser_request},
                fallback_generation: {'turnId': 'turn-fallback', 'mode': 'send', 'status': 'accepted',
                                      'clientRequestId': 'browser-request-fallback'},
            }
            saved = SimpleNamespace(
                condition=threading.RLock(), submissions={}, timeline=Timeline(), sequence=1,
                view=lambda **_options: {
                    'id': ID, 'sequence': 1, 'title': 'Synthetic timeline',
                    'turns': [
                        {'id': 'turn-a', 'status': 'completed', 'messages': [
                            {'id': 'user-a', 'role': 'user', 'kind': 'userMessage',
                             'requestId': generation_a, 'text': 'same original'},
                        ]},
                        {'id': 'turn-b', 'status': 'completed', 'messages': [
                            {'id': 'user-b', 'role': 'user', 'kind': 'userMessage',
                             'requestId': generation_b, 'text': 'same original'},
                        ]},
                        {'id': 'turn-fallback', 'status': 'completed', 'messages': [
                            {'id': 'user-fallback', 'role': 'user', 'kind': 'userMessage',
                             'text': 'fallback content'},
                        ]},
                        {'id': 'turn-unmapped', 'status': 'completed', 'messages': [
                            {'id': 'user-unmapped', 'role': 'user', 'kind': 'userMessage',
                             'requestId': unmapped_generation, 'text': 'unmapped content'},
                        ]},
                    ],
                })
            bridge._read_session_source = lambda _thread, include_queue=True: (saved, [], None)
            bridge._annotate_upload_attachments = lambda *_args: None
            bridge.history = SimpleNamespace(confirmed_user_receipt=lambda *_args: False)

            result = bridge.timeline_read(ID)
            row_a = next(row for row in result['rows']
                         if row['role'] == 'user' and row['turnId'] == 'turn-a')
            row_b = next(row for row in result['rows']
                         if row['role'] == 'user' and row['turnId'] == 'turn-b')
            self.assertEqual(row_a['nativeSubmissionId'], generation_a)
            self.assertEqual(row_b['nativeSubmissionId'], generation_b)
            self.assertEqual(row_a['requestId'], browser_request)
            self.assertEqual(row_b['requestId'], browser_request)
            self.assertNotEqual(row_a['nativeSubmissionId'], row_b['nativeSubmissionId'])
            self.assertNotEqual(row_a['version'], row_b['version'])

            fallback = next(row for row in result['rows'] if row['turnId'] == 'turn-fallback')
            self.assertEqual(fallback['requestId'], 'browser-request-fallback')
            self.assertNotIn('nativeSubmissionId', fallback)
            unmapped = next(row for row in result['rows'] if row['turnId'] == 'turn-unmapped')
            self.assertNotIn('nativeSubmissionId', unmapped)

    def test_timeline_revision_changes_when_native_submission_id_changes(self):
        timeline = Timeline()
        message = {'id': 'user', 'role': 'user', 'kind': 'userMessage',
                   'requestId': 'same-client-request', 'text': 'same body'}
        timeline.update({'sequence': 1, 'turns': [{'id': 'turn', 'messages': [
            {**message, 'nativeSubmissionId': '01901234-5678-7000-8000-000000000014'}]}]})
        first = timeline.rows[0]
        timeline.update({'sequence': 2, 'turns': [{'id': 'turn', 'messages': [
            {**message, 'nativeSubmissionId': '01901234-5678-7000-8000-000000000015'}]}]})
        second = timeline.rows[0]
        self.assertNotEqual(first['version'], second['version'])
        self.assertNotEqual(first['nativeSubmissionId'], second['nativeSubmissionId'])

    def test_live_and_persistent_client_id_conflict_hides_native_submission_id(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat, _ = SharedBridgeTests().fixture(root)
            native_id = '01901234-5678-7000-8000-000000000017'
            chat.sequence = 1
            chat.submissions[native_id] = {
                'status': 'accepted', 'mode': 'send', 'clientRequestId': 'stale-live-request'}
            bridge.records['threads'][ID]['submissions'] = {
                native_id: {'status': 'accepted', 'mode': 'send',
                            'clientRequestId': 'current-persistent-request'}
            }
            chat.view = lambda **_options: {
                'id': ID, 'sequence': 1, 'title': 'Synthetic live timeline',
                'turns': [{'id': 'live-turn', 'status': 'completed', 'messages': [
                    {'id': 'live-user', 'role': 'user', 'kind': 'userMessage',
                     'requestId': native_id, 'text': 'synthetic message'},
                ]}],
            }
            bridge._read_session_source = lambda _thread, include_queue=True: (chat, [], None)
            bridge._annotate_upload_attachments = lambda *_args: None
            bridge.history = SimpleNamespace(confirmed_user_receipt=lambda *_args: False)

            result = bridge.timeline_read(ID)
            row = next(row for row in result['rows'] if row['role'] == 'user')
            self.assertNotIn('nativeSubmissionId', row)


if __name__ == '__main__':
    unittest.main()
