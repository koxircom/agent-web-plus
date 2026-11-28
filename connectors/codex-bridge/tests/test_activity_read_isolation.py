"""Activity reads use committed summaries instead of waiting on turn history."""
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.clients.codex.standalone import Chat, StandaloneBridge


THREAD = '01901234-5678-7000-8000-000000000001'
TURN = 'activity-turn'
ITEM = 'question-item'
QUESTION = '["request_user_input_async","' + ITEM + '",0]'


def thread_result(status='idle', turns=None):
    return {'thread': {'id': THREAD, 'cwd': None, 'status': {'type': status},
                       'turns': [] if turns is None else turns},
            'model': 'model', 'reasoningEffort': 'high'}


class ActivityReadIsolationTests(unittest.TestCase):
    def fixture(self, root, *, status='idle', turns=None):
        entry = {'title': '活动测试', 'cwd': root, 'runtime': 'web', 'updatedAt': 1234.5,
                 'submissions': {}}

        class Backend:
            shared = False
            process = SimpleNamespace(poll=lambda: None)

        bridge = StandaloneBridge.__new__(StandaloneBridge)
        bridge.registry_lock = threading.RLock()
        bridge.lock = threading.RLock()
        bridge.records = {'threads': {THREAD: entry}}
        bridge.workspaces = [{'path': Path(root)}]
        bridge.history = None
        bridge.live = {}
        bridge.uploads = None
        bridge.catalog_reader = None
        bridge.save = lambda: None
        chat = Chat(bridge, THREAD,
                    {**thread_result(status, turns), 'thread': {
                        **thread_result(status, turns)['thread'], 'cwd': root}},
                    Backend(), entry)
        bridge.live[THREAD] = chat
        return bridge, chat

    def test_activity_returns_committed_status_without_waiting_for_or_reading_turns(self):
        turn = {'id': TURN, 'turnId': TURN, 'status': 'completed', 'items': [
            {'id': ITEM, 'type': 'agentMessage', 'text': '',
             'questions': [{'title': '选一个', 'options': ['甲', '乙']}]}
        ]}
        with tempfile.TemporaryDirectory() as root:
            bridge, chat = self.fixture(root, status='idle', turns=[turn])
            held, release, finished = threading.Event(), threading.Event(), threading.Event()
            failures, rows = [], []

            class UnreadableTurns:
                def __iter__(self):
                    raise AssertionError('activity read native turn bodies')

                def __getitem__(self, _key):
                    raise AssertionError('activity read native turn bodies')

                def __deepcopy__(self, _memo):
                    raise AssertionError('activity copied native turn bodies')

            # The committed activity summary must remain usable even if the live
            # history collection cannot be traversed during this read.
            chat.state['turns'] = UnreadableTurns()

            def hold_condition():
                with chat.condition:
                    held.set()
                    if not release.wait(3):
                        failures.append(AssertionError('test did not release chat.condition'))

            def read_activity():
                try:
                    rows.extend(bridge.activity([THREAD]))
                except BaseException as error:
                    failures.append(error)
                finally:
                    finished.set()

            holder = threading.Thread(target=hold_condition, daemon=True)
            reader = threading.Thread(target=read_activity, daemon=True)
            holder.start()
            try:
                self.assertTrue(held.wait(1), 'test thread did not acquire chat.condition')
                reader.start()
                self.assertTrue(finished.wait(0.5),
                                'activity waited for the native history lock')
            finally:
                release.set()
                holder.join(2)
                if reader.ident is not None:
                    reader.join(2)

            self.assertFalse(holder.is_alive(), 'condition holder did not stop')
            self.assertFalse(reader.is_alive(), 'activity reader did not stop')
            self.assertFalse(failures, failures)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]['id'], THREAD)
            self.assertEqual(rows[0]['status'], 'idle')
            self.assertTrue(rows[0]['hasPendingRequests'])

    def test_native_turn_and_async_question_events_refresh_activity_status(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat = self.fixture(root)
            self.assertActivity(bridge, 'idle', pending=False)

            chat._event({'method': 'turn/started', 'params': {
                'threadId': THREAD, 'turn': {'id': TURN, 'status': 'inProgress'}}})
            self.assertActivity(bridge, 'active', pending=False)

            question_item = {'id': ITEM, 'type': 'agentMessage', 'text': '',
                             'questions': [{'title': '选一个', 'options': ['甲', '乙']}]}
            chat._event({'method': 'item/completed', 'params': {
                'threadId': THREAD, 'turnId': TURN, 'item': question_item}})
            self.assertActivity(bridge, 'active', pending=True)

            chat._event({'method': 'turn/completed', 'params': {
                'threadId': THREAD, 'turn': {'id': TURN, 'status': 'completed'}}})
            self.assertActivity(bridge, 'idle', pending=True)

            reply = '<send_user_message_question_reply>\n' + json.dumps([
                {'questionItemId': QUESTION, 'question': '选一个', 'answer': '甲'}
            ], ensure_ascii=False) + '\n</send_user_message_question_reply>'
            chat._event({'method': 'item/completed', 'params': {
                'threadId': THREAD, 'turnId': TURN,
                'item': {'id': 'answer-item', 'type': 'userMessage',
                         'content': [{'type': 'text', 'text': reply}]}}})
            self.assertActivity(bridge, 'idle', pending=False)

    def test_unregistered_history_observer_reports_native_activity(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, chat = self.fixture(root)
            bridge.records['threads'].clear()
            bridge.history = SimpleNamespace(get_many=lambda ids: {
                THREAD: {'updated_at': 1234.5} if THREAD in ids else None
            })
            chat.shared = True
            chat._event({'method': 'turn/started', 'params': {
                'threadId': THREAD, 'turn': {'id': TURN, 'status': 'inProgress'}}})
            row = bridge.activity([THREAD])[0]
            self.assertEqual(row['status'], 'active')
            self.assertTrue(row['connected'])
            chat._event({'method': 'turn/completed', 'params': {
                'threadId': THREAD, 'turn': {'id': TURN, 'status': 'completed', 'items': [
                    {'id': 'final', 'type': 'agentMessage', 'text': 'done', 'phase': 'final_answer'}]}}})
            self.assertEqual(bridge.activity([THREAD])[0]['status'], 'idle')
            chat._event({'method': 'turn/started', 'params': {
                'threadId': THREAD, 'turn': {'id': 'next', 'status': 'inProgress'}}})
            chat.ready = False
            row = bridge.activity([THREAD])[0]
            self.assertEqual(row['status'], 'active')
            self.assertFalse(row['connected'])
            chat.ready = True
            bridge.records['threads'][THREAD] = {'updatedAt': 5678, 'runtime': 'history', 'cwd': root}
            row = bridge.activity([THREAD])[0]
            self.assertEqual((row['status'], row['connected'], row['recency']), ('active', True, 5678000))
            bridge.records['threads'].clear()
            bridge.live.clear()
            row = bridge.activity([THREAD])[0]
            self.assertEqual(row['status'], 'idle')
            self.assertFalse(row['connected'])

    def test_unselected_shared_history_reads_native_status_without_resuming(self):
        with tempfile.TemporaryDirectory(dir='/home/koxir/Work/tmp') as root:
            bridge, _chat = self.fixture(root)
            bridge.records['threads'].clear()
            bridge.live.clear()
            bridge.history = SimpleNamespace(get_many=lambda ids: {
                THREAD: {'updated_at': 1234.5} for item in ids if item == THREAD
            })
            bridge.history_socket = '/shared/test.sock'
            calls = []

            class Backend:
                def request(self, method, params, timeout=30):
                    calls.append((method, params))
                    if method == 'thread/loaded/list':
                        return {'data': [THREAD], 'nextCursor': None}
                    if method == 'thread/read':
                        return {'thread': {'id': THREAD, 'status': {'type': 'active'}}}
                    raise AssertionError('unexpected native operation')

            bridge._history_backend = lambda: Backend()
            row = bridge.activity([THREAD])[0]
            self.assertEqual(row['status'], 'active')
            self.assertEqual([item[0] for item in calls], ['thread/loaded/list', 'thread/read'])
            self.assertNotIn(THREAD, bridge.live)

    def test_registered_history_not_loaded_is_unknown_instead_of_idle(self):
        with tempfile.TemporaryDirectory(dir='/home/koxir/Work/tmp') as root:
            bridge, _chat = self.fixture(root)
            bridge.records['threads'][THREAD]['runtime'] = 'history'
            bridge.live.clear()
            bridge.history_socket = '/shared/test.sock'
            calls = []

            class Backend:
                def request(self, method, params, timeout=30):
                    calls.append(method)
                    if method == 'thread/loaded/list':
                        return {'data': [], 'nextCursor': None}
                    raise AssertionError('unloaded thread must not be read or resumed')

            bridge._history_backend = lambda: Backend()
            self.assertEqual(bridge.activity([THREAD])[0]['status'], 'unknown')
            self.assertEqual(calls, ['thread/loaded/list'])

    def assertActivity(self, bridge, status, *, pending):
        rows = bridge.activity([THREAD])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['status'], status)
        self.assertEqual(rows[0]['hasPendingRequests'], pending)


if __name__ == '__main__':
    unittest.main()
