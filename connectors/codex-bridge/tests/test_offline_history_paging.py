"""Offline paging contracts with synthetic saved histories only."""
import copy
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import test_shared_bridge as fixtures
from bridge.clients.codex.wsl_history import HistorySession

ID = fixtures.ID

class OfflineStore:
    def __init__(self, root, turns):
        self.path = Path(root) / 'rollout.jsonl'
        self.path.write_text('{}')
        self.meta = {'rollout_path': str(self.path), 'cwd': root}
        self.turns = turns
        self.calls = []
        self.saved = HistorySession(self, ID)

    def get(self, identifier):
        assert identifier == ID
        return self.meta

    def _history(self, identifier, meta, limit):
        assert identifier == ID
        self.calls.append(limit)
        turns = self.turns if limit is None else self.turns[-limit:]
        return {'id': ID, 'cwd': meta['cwd'], 'turns': copy.deepcopy(turns),
                'turnsPagination': {'hasLoadedOldest': limit is None or limit >= len(self.turns)}}

    def session(self, identifier, full=False, turn_limit=None):
        assert identifier == ID
        self.saved.refresh(self.meta, full=full, turn_limit=turn_limit)
        return self.saved


class OfflineHistoryPagingTests(unittest.TestCase):
    def fixture(self, root, source):
        bridge, _, _ = fixtures.SharedBridgeTests().fixture(root)
        turns = [{'turnId': f'turn-{i}', 'status': 'completed', 'items': [
            {'id': f'user-{i}', 'type': 'userMessage', 'content': [{'type': 'text', 'text': f'消息{i}'}]}
        ]} for i in range(9)]
        store = OfflineStore(root, turns)
        bridge.history_socket = None
        bridge.live = {}
        bridge._native_queue_items = lambda _: []
        bridge._annotate_upload_attachments = lambda *_: None
        if source == 'unregistered':
            bridge.records['threads'].pop(ID)
            bridge.history = store
        elif source == 'history':
            bridge.history = store
        else:
            bridge.records['threads'][ID]['runtime'] = 'web'
            bridge.history = None
            bridge.web_history = store
        return bridge, store

    def test_offline_pages_remain_scoped_bounded_and_keep_cursor_for_each_source(self):
        for source in ('unregistered', 'history', 'web'):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as root:
                bridge, store = self.fixture(root, source)
                page = bridge.timeline_read(ID, limit=1000)
                epoch = page['epoch']
                seen = list(page['rows'])
                for _ in range(8):
                    if page['meta']['historyComplete'] and not page['hasMore']:
                        break
                    self.assertTrue(page['before'])
                    page = bridge.timeline_read(ID, limit=1000, before=page['before'])
                    self.assertFalse(page.get('reset', False))
                    self.assertEqual(page['epoch'], epoch)
                    self.assertTrue(page['rows'])

                    seen += page['rows']
                self.assertTrue(page['meta']['historyComplete'])
                self.assertEqual({row['text'] for row in seen}, {f'消息{i}' for i in range(9)})
                self.assertEqual(len(seen), len({row['key'] for row in seen}))
                self.assertEqual(store.calls, [1, 2, 4, 8, 16])
                self.assertNotIn(None, store.calls)

    def test_archived_history_does_not_query_live_queue_or_resume(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, store = self.fixture(root, 'unregistered')
            store.meta['archived'] = 1
            bridge.history_socket = '/synthetic/socket'
            def forbidden(*_args, **_kwargs):
                raise AssertionError('archived history attempted a live operation')
            bridge._native_queue_items = forbidden
            bridge._observe_history = forbidden
            view = bridge.view(ID, metadata=True)
            self.assertEqual(view['id'], ID)
            page = bridge.timeline_read(ID, limit=20)
            self.assertTrue(page['rows'])

    def test_owned_web_history_does_not_depend_on_unavailable_shared_store(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, _store = self.fixture(root, 'web')
            def forbidden(_identifier):
                raise RuntimeError('shared store unavailable')
            bridge.history = SimpleNamespace(get=forbidden)
            page = bridge.timeline_read(ID, limit=20)
            self.assertTrue(page['rows'])

    def test_changed_offline_boundary_is_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, store = self.fixture(root, 'unregistered')
            page = bridge.timeline_read(ID, limit=1000)
            store.turns = store.turns[:-1]
            with self.assertRaisesRegex(ValueError, '边界已变化'):
                bridge.timeline_read(ID, limit=1000, before=page['before'])

    def test_invalid_cursor_does_not_load_another_prefix(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, store = self.fixture(root, 'unregistered')
            bridge.timeline_read(ID, limit=1000)
            page = bridge.timeline_read(ID, limit=1000, before='other-epoch.missing')
            self.assertTrue(page['reset'])
            self.assertEqual(store.calls, [1])

    def test_replaced_history_session_is_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, store = self.fixture(root, 'unregistered')
            page = bridge.timeline_read(ID, limit=1000)
            old = store.saved
            replacement = HistorySession(store, ID)
            def replace(identifier, full=False, turn_limit=None):
                store.saved = replacement
                replacement.refresh(store.meta, full=full, turn_limit=turn_limit)
                return replacement
            old.store = SimpleNamespace(session=replace)
            with self.assertRaisesRegex(ValueError, '边界已变化'):
                bridge.timeline_read(ID, limit=1000, before=page['before'])

    def test_unbounded_offline_state_does_not_trigger_another_full_history_read(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, store = self.fixture(root, 'unregistered')
            page = bridge.timeline_read(ID, limit=1000)
            store.saved.limit = None
            bridge.session = lambda *_args, **_kwargs: store.saved
            with self.assertRaisesRegex(ValueError, '无法向前加载'):
                bridge.timeline_read(ID, limit=1000, before=page['before'])
            self.assertEqual(store.calls, [1])

    def test_offline_read_without_progress_fails_instead_of_repeating(self):
        with tempfile.TemporaryDirectory() as root:
            bridge, store = self.fixture(root, 'unregistered')
            page = bridge.timeline_read(ID, limit=1000)
            store.turns = store.turns[-1:]
            # Simulate an incomplete source that cannot supply an older prefix.
            original = store._history
            def stalled(identifier, meta, limit):
                state = original(identifier, meta, limit)
                state['turnsPagination']['hasLoadedOldest'] = False
                return state
            store._history = stalled
            with self.assertRaisesRegex(ValueError, '无法向前加载'):
                bridge.timeline_read(ID, limit=1000, before=page['before'])
            self.assertEqual(store.calls, [1, 2])

if __name__ == '__main__':
    unittest.main()
