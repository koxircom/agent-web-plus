import copy
import tempfile
import threading
import unittest
from unittest.mock import Mock
from test_shared_bridge import SharedBridgeTests, ID
from bridge.clients.codex.native_queue import (NativeQueue, QueueChangedDuringRead,
    merge, detail, operate, rows)
from bridge.clients.codex.standalone import pending_submissions

class NativeQueueTests(unittest.TestCase):
    def setUp(self):
        self.item = {'id': 'native-one', 'clientUserMessageId': 'client-one',
                     'input': [{'type':'text','text':'原生排队消息'}]}
        self.backend = Mock()
        self.backend.request.return_value = {'data':[self.item], 'nextCursor':None}
        self.queue = NativeQueue(self.backend)

    def test_paging_cache_invalidation_and_confirmed_empty(self):
        self.backend.request.side_effect = [{'data':[self.item],'nextCursor':'next'},
            {'data':[{**self.item,'id':'native-two'}],'nextCursor':None}]
        self.assertEqual(len(self.queue.read(ID)),2)
        self.assertEqual(len(self.queue.read(ID)),2)
        self.assertEqual(self.backend.request.call_count,2)
        self.queue.invalidate(ID)
        self.backend.request.side_effect = OSError('disconnected')
        with self.assertRaises(OSError):self.queue.read(ID)
        with self.assertRaises(OSError):self.queue.read(ID,fresh=True)
        self.backend.request.side_effect = None
        self.backend.request.return_value = {'data':[],'nextCursor':None}
        self.assertEqual(self.queue.read(ID,fresh=True),[])

    def test_invalidation_during_rpc_failure_cannot_fall_back_to_old_snapshot(self):
        self.assertEqual(self.queue.read(ID), [self.item])
        self.queue.cache[ID] = (0, [copy.deepcopy(self.item)])
        calls = []
        def request(_method, _params, timeout=30):
            calls.append(1)
            if len(calls) == 1:
                self.queue.invalidate(ID)
            raise OSError('disconnected')
        self.backend.request.side_effect = request
        with self.assertRaises(OSError):self.queue.read(ID)
        self.assertEqual(len(calls), 2)
        self.assertNotIn(ID, self.queue.cache)

    def test_rpc_failure_uses_only_a_non_invalidated_snapshot_as_fallback(self):
        self.assertEqual(self.queue.read(ID), [self.item])
        self.queue.cache[ID] = (0, [copy.deepcopy(self.item)])
        self.backend.request.side_effect = OSError('disconnected')
        self.assertEqual(self.queue.read(ID), [self.item])
        self.queue.invalidate(ID)
        with self.assertRaises(OSError):self.queue.read(ID)

    def test_unsupported_native_queue_keeps_legacy_empty_contract(self):
        self.queue.read(ID)
        self.backend.request.side_effect = ValueError('unsupported')
        self.backend.request.side_effect.rpc_error = {'code': -32601, 'message': 'method not found'}
        self.assertEqual(self.queue.read(ID, fresh=True), [])

    def test_slow_queue_read_does_not_block_another_session(self):
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        other = '01901234-5678-7000-8000-000000000002'
        errors, results = [], []
        def request(_method, params, timeout=30):
            if params['threadId'] == ID:
                entered.set()
                if not release.wait(3): raise AssertionError('slow queue was not released')
            return {'data': [], 'nextCursor': None}
        self.backend.request.side_effect = request
        def read(thread, done=None):
            try: results.append((thread, self.queue.read(thread, fresh=True)))
            except BaseException as error: errors.append(error)
            finally:
                if done: done.set()
        slow = threading.Thread(target=read, args=(ID,))
        fast = threading.Thread(target=read, args=(other, finished))
        slow.start()
        try:
            self.assertTrue(entered.wait(1))
            fast.start()
            self.assertTrue(finished.wait(0.5), 'another session waited for the slow queue RPC')
        finally:
            release.set()
            slow.join(2)
            if fast.ident: fast.join(2)
        self.assertFalse(errors, errors)
        self.assertIn((other, []), results)

    def test_invalidation_during_inflight_read_does_not_cache_stale_result(self):
        entered, release = threading.Event(), threading.Event()
        first = [copy.deepcopy(self.item)]
        def request(_method, _params, timeout=30):
            if not entered.is_set():
                entered.set()
                if not release.wait(3): raise AssertionError('queue read was not released')
                return {'data': first, 'nextCursor': None}
            return {'data': [], 'nextCursor': None}
        self.backend.request.side_effect = request
        errors, results = [], []
        def read():
            try: results.append(self.queue.read(ID, fresh=True))
            except BaseException as error: errors.append(error)
        worker = threading.Thread(target=read)
        worker.start()
        try:
            self.assertTrue(entered.wait(1))
            invalidator = threading.Thread(target=self.queue.invalidate, args=(ID,))
            invalidator.start()
            invalidator.join(0.5)
            self.assertFalse(invalidator.is_alive(), 'invalidation waited for a network read')
        finally:
            release.set()
            worker.join(2)
            if 'invalidator' in locals(): invalidator.join(2)
        self.assertFalse(errors, errors)
        self.assertEqual(results, [[]], 'the invalidated in-flight snapshot must be discarded and retried')
        self.assertEqual(self.backend.request.call_count, 2)
        projected = merge([], results[0], {'client-one': {
            'queueOwner':'native', 'clientRequestId':'synthetic-browser-request',
            'text':'synthetic only', 'attachments':[]}})
        self.assertEqual(projected, [], 'an invalidated native ID must not overlay the same request in history')
        self.assertEqual(self.queue.read(ID), [])

    def test_pagination_invalidation_restarts_the_entire_read_and_preserves_exact_identity(self):
        internal_id = 'internal-submission-1'
        client_id = 'synthetic-browser-request-1'
        item_a = {'id': 'stale-token', 'clientUserMessageId': internal_id,
                  'input': [{'type':'text','text':'synthetic stale'}]}
        item_b = {'id': 'fresh-token', 'clientUserMessageId': internal_id,
                  'input': [{'type':'text','text':'synthetic fresh'}]}
        cursors = []
        def request(_method, params, timeout=30):
            cursor = params['cursor']
            cursors.append(cursor)
            if len(cursors) == 1:
                return {'data':[item_a], 'nextCursor':'old-next'}
            if len(cursors) == 2:
                self.queue.invalidate(ID)
                return {'data':[{'id':'old-tail','input':[]}], 'nextCursor':None}
            if len(cursors) == 3:
                return {'data':[item_b], 'nextCursor':'fresh-next'}
            return {'data':[{'id':'fresh-tail','input':[]}], 'nextCursor':None}
        self.backend.request.side_effect = request
        items = self.queue.read(ID, fresh=True)
        self.assertEqual(cursors, [None, 'old-next', None, 'fresh-next'])
        self.assertEqual([item['id'] for item in items], ['fresh-token', 'fresh-tail'])
        projected = merge([], items, {internal_id: {
            'queueOwner':'native', 'clientRequestId':client_id,
            'text':'synthetic fresh', 'attachments':[]}})
        self.assertEqual([row.get('clientRequestId') for row in projected], [client_id, None])

    def test_repeated_invalidation_fails_without_returning_or_caching_empty(self):
        calls = []
        def request(_method, _params, timeout=30):
            calls.append(1)
            self.queue.invalidate(ID)
            return {'data':[], 'nextCursor':None}
        self.backend.request.side_effect = request
        with self.assertRaisesRegex(QueueChangedDuringRead, '持续变化'):
            self.queue.read(ID, fresh=True)
        self.assertEqual(len(calls), 3)
        self.assertNotIn(ID, self.queue.cache)

    def test_equal_text_is_not_identity_and_native_http_ids_are_distinct(self):
        local=[{'id':'local','text':'原生排队消息'}]
        result=merge(local,[self.item,{**self.item,'id':'native-two','clientUserMessageId':'client-two'}])
        self.assertEqual([row['id'] for row in result],['local','native-one','native-two'])
        self.assertNotIn('clientRequestId',result[1])
        self.assertEqual(merge([{'id':'client-one'}],[self.item]),[{'id':'client-one'}])

    def test_queue_projection_separates_native_submission_identity_from_queue_token(self):
        submission = '01901234-5678-7000-8000-000000000006'
        item = {'id': 'queue-token-1', 'clientUserMessageId': submission,
                'input': [{'type': 'text', 'text': 'synthetic queued input'}]}
        projected = rows([item], {submission: {'queueOwner': 'native',
            'clientRequestId': 'browser-request-1', 'text': 'synthetic queued input', 'attachments': []}})[0]
        self.assertEqual(projected['id'], 'queue-token-1')
        self.assertEqual(projected['nativeSubmissionId'], submission)
        self.assertEqual(projected['clientRequestId'], 'browser-request-1')

    def test_queue_projection_uses_only_unique_ledger_token_mapping(self):
        submission = '01901234-5678-7000-8000-000000000007'
        item = {'id': 'queue-token-2', 'input': [{'type': 'text', 'text': 'synthetic queued input'}]}
        receipt = {'queueOwner': 'native', 'nativeQueueId': 'queue-token-2'}
        projected = rows([item], {submission: receipt})[0]
        self.assertEqual(projected['nativeSubmissionId'], submission)
        self.assertNotIn('nativeSubmissionId', rows([item])[0])
        invalid_id = {**item, 'clientUserMessageId': 'legacy-client-id'}
        self.assertNotIn('nativeSubmissionId', rows([invalid_id])[0])
        ambiguous = rows([item], {
            submission: receipt,
            '01901234-5678-7000-8000-000000000008': receipt,
        })[0]
        self.assertNotIn('nativeSubmissionId', ambiguous)

    def test_pending_projection_keeps_promoted_token_and_ledger_submission_id(self):
        submission = '01901234-5678-7000-8000-000000000009'
        projected = pending_submissions({submission: {
            'text': 'synthetic pending input', 'status': 'queued', 'mode': 'queue',
            'nativePromotion': {'stage': 'prepared'}, 'nativeQueueId': 'queue-token-3',
            'clientRequestId': 'browser-request-2', 'attachments': [],
        }})[0]
        self.assertEqual(projected['id'], 'queue-token-3')
        self.assertEqual(projected['nativeSubmissionId'], submission)
        self.assertEqual(projected['clientRequestId'], 'browser-request-2')

    def test_exact_native_delete_and_unknown_write_not_retried(self):
        chat=Mock(id=ID)
        self.backend.request.return_value={'deleted':True}
        result=operate(chat,{'type':'delete_queued_message','token':'native-one'},self.queue,[self.item])
        self.assertTrue(result['success'])
        self.assertEqual(self.backend.request.call_args.args[:2],('thread/queue/delete',{'threadId':ID,'queuedSubmissionId':'native-one'}))
        self.backend.request.side_effect=TimeoutError('unknown')
        with self.assertRaises(TimeoutError):operate(chat,{'type':'delete_queued_message','token':'native-one'},self.queue,[self.item])
        self.assertEqual(self.backend.request.call_count,2)

    def test_rich_recall_fails_before_delete(self):
        chat=Mock(id=ID,state={'threadRuntimeStatus':{'type':'active'}})
        rich={**self.item,'input':[{'type':'skill','name':'skill'}]}
        with self.assertRaises(ValueError):operate(chat,{'type':'recall_queued_message','token':'native-one'},self.queue,[rich])
        self.assertFalse(self.backend.request.called)

    def test_shared_adapter_queue_actions_and_timeline_include_original_tokens(self):
        from bridge.clients.codex.standalone_queue import operate as queue_operate
        with tempfile.TemporaryDirectory() as root:
            bridge,chat,backend=SharedBridgeTests().fixture(root)
            bridge._native_queue=lambda _:self.queue
            bridge._native_queue_items=lambda _:self.queue.read(ID)
            bridge.session=lambda *a,**kw:chat
            bridge._annotate_upload_attachments=lambda *a:None
            bridge.history=None
            actions=queue_operate(chat,{'type':'get_queue_actions'})
            self.assertEqual(actions['followUp'][0]['token'],'native-one')
            view=bridge.timeline_read(ID)
            self.assertEqual(view['meta']['submissions'][0]['id'],'native-one')
            self.backend.request.return_value={'data':[],'nextCursor':None}
            self.queue.invalidate(ID)
            changes=bridge.timeline_read(ID,'changes',after=view['sequence'],epoch=view['epoch'],start=0)
            self.assertEqual(changes['meta']['submissions'],[])
            self.assertFalse(any(method in ('turn/start','turn/steer')for method,_ in backend.calls))

    def test_queue_invalidated_after_read_is_not_labeled_with_newer_chat_sequence(self):
        for mode in ('view', 'timeline'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as root:
                bridge,chat,_backend=SharedBridgeTests().fixture(root)
                bridge._native_queue=lambda _:self.queue
                bridge.session=lambda *a,**kw:chat
                bridge._annotate_upload_attachments=lambda *a:None
                bridge.history=None
                self.queue.invalidate(ID)
                self.backend.request.return_value={'data':[self.item], 'nextCursor':None}
                calls=[]
                def queue_read(_thread):
                    value=self.queue.read(ID)
                    calls.append(1)
                    if len(calls)==1:
                        self.backend.request.return_value={'data':[], 'nextCursor':None}
                        self.queue.invalidate(ID)
                        with chat.condition:chat.changed()
                    return value
                bridge._native_queue_items=queue_read
                result=bridge.view(ID,metadata=True) if mode=='view' else bridge.timeline_read(ID)['meta']
                self.assertEqual(result['submissions'],[])

    def test_continuously_invalidated_snapshot_fails_without_fabricating_queue(self):
        for mode in ('view', 'timeline'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as root:
                bridge,chat,_backend=SharedBridgeTests().fixture(root)
                bridge._native_queue=lambda _:self.queue
                bridge.session=lambda *a,**kw:chat
                bridge._annotate_upload_attachments=lambda *a:None
                bridge.history=None
                calls=[]
                def unstable(_thread):
                    value=self.queue.read(ID)
                    calls.append(1)
                    self.queue.invalidate(ID)
                    return value
                bridge._native_queue_items=unstable
                with self.assertRaises(QueueChangedDuringRead):
                    bridge.view(ID,metadata=True) if mode=='view' else bridge.timeline_read(ID)
                self.assertEqual(len(calls),3)

    def test_queue_revision_advances_without_a_chat_sequence_change(self):
        from bridge.clients.codex.wsl_history import HistorySession
        with tempfile.TemporaryDirectory() as root:
            bridge,chat,_backend=SharedBridgeTests().fixture(root)
            history=HistorySession(None,ID)
            history.state=copy.deepcopy(chat.state)
            history.sequence=1
            bridge.live={}
            bridge._native_queue=lambda _:self.queue
            bridge.session=lambda *a,**kw:history
            bridge._annotate_upload_attachments=lambda *a:None
            bridge.history=None
            first=bridge.timeline_read(ID)
            self.backend.request.return_value={'data':[], 'nextCursor':None}
            self.queue.invalidate(ID)
            second=bridge.timeline_read(ID,'changes',after=first['sequence'],epoch=first['epoch'],start=0)
            self.assertEqual(second['sequence'],first['sequence'])
            self.assertEqual(second['meta']['submissions'],[])
            old,new=first['meta']['queueRevision'],second['meta']['queueRevision']
            self.assertEqual(old['epoch'],new['epoch'])
            self.assertGreater(new['sequence'],old['sequence'])

    def test_changed_native_snapshot_advances_revision_even_before_notification(self):
        state,_ = self.queue.observation(ID)
        self.queue.read(ID)
        first = state.generation
        self.queue.cache[ID] = (0, self.queue.cache[ID][1], state)
        self.backend.request.return_value={'data':[], 'nextCursor':None}
        self.assertEqual(self.queue.read(ID),[])
        self.assertGreater(state.generation,first)

    def test_revision_does_not_rewind_after_cache_eviction(self):
        import gc
        state,_=self.queue.observation(ID)
        self.queue.read(ID)
        old=state.generation
        del state
        for index in range(65):
            self.queue.read('synthetic-other-'+str(index))
        self.assertNotIn(ID,self.queue.cache)
        gc.collect()
        state,_=self.queue.observation(ID)
        self.queue.read(ID)
        self.assertGreater(state.generation,old)
        self.assertLessEqual(len(self.queue.cache),64)

    def test_history_only_changes_handler_returns_queue_revision_after_timeout(self):
        import time
        from types import SimpleNamespace
        from bridge.api.httpd import Handler
        from bridge.clients.codex.wsl_history import HistorySession
        with tempfile.TemporaryDirectory() as root:
            bridge,chat,_backend=SharedBridgeTests().fixture(root)
            saved=HistorySession(None,ID)
            saved.state=copy.deepcopy(chat.state)
            saved.sequence=1
            bridge.live={};bridge.standalone=True;bridge.history=None
            bridge._native_queue=lambda _:self.queue
            bridge.session=lambda *a,**kw:saved
            bridge._annotate_upload_attachments=lambda *a:None
            before=bridge.timeline_read(ID)
            previous=copy.deepcopy(before['meta']['queueRevision'])
            self.backend.request.return_value={'data':[], 'nextCursor':None}
            self.queue.invalidate(ID)
            output=[]
            handler=SimpleNamespace(event_session=Handler.event_session,authorized=lambda:True,
                output=lambda status,body:output.append((status,body)))
            start=time.monotonic()
            Handler.changes(handler,bridge,ID,before['sequence'],before['epoch'],0)
            elapsed=time.monotonic()-start
            self.assertLess(elapsed,19)
            self.assertEqual(output[0][0],200)
            self.assertEqual(output[0][1]['meta']['submissions'],[])
            self.assertGreater(output[0][1]['meta']['queueRevision']['sequence'],previous['sequence'])

    def test_thread_queue_changed_wakes_changes_poll_immediately_for_live_and_history(self):
        import threading, time
        from types import SimpleNamespace
        from bridge.api.httpd import Handler
        from bridge.clients.codex.wsl_history import HistorySession
        with tempfile.TemporaryDirectory() as root:
            bridge, chat, _backend = SharedBridgeTests().fixture(root)
            history = HistorySession(SimpleNamespace(sessions={}, lock=threading.RLock()), ID)
            history.state = copy.deepcopy(chat.state)
            history.sequence = 1
            history.store.sessions[ID] = history
            bridge.history = history.store
            native = self.queue
            native.on_invalidate = bridge._notify_queue_change
            bridge.native_queue = native
            bridge._native_queue = lambda _: native
            bridge._annotate_upload_attachments = lambda *a: None
            self.backend.request.return_value = {'data': [], 'nextCursor': None}

            for mode, session_obj in [('live', chat), ('history', history)]:
                if mode == 'live':
                    bridge.live = {ID: chat}
                    bridge.session = lambda *a, **kw: chat
                else:
                    bridge.live = {}
                    bridge.session = lambda *a, **kw: history
                before = bridge.timeline_read(ID)
                output = []
                handler = SimpleNamespace(
                    event_session=Handler.event_session,
                    authorized=lambda: True,
                    output=lambda status, body: output.append((status, body)),
                )
                def emit_change():
                    time.sleep(0.08)
                    self.backend.request.return_value = {
                        'data': [{'id': 'nq-wake', 'input': [{'type': 'text', 'text': '即时同步队列'}]}],
                        'nextCursor': None,
                    }
                    bridge._runtime_event(
                        {'method': 'thread/queue/changed', 'params': {'threadId': ID}},
                        'history',
                    )
                t = threading.Thread(target=emit_change, daemon=True)
                start = time.monotonic()
                t.start()
                Handler.changes(handler, bridge, ID, before['sequence'], before['epoch'], 0)
                t.join(timeout=2)
                elapsed = time.monotonic() - start
                self.assertLess(elapsed, 1.5, f'{mode} changes poll stalled for {elapsed:.2f}s')
                self.assertEqual(output[0][0], 200)
                self.assertEqual([r['text'] for r in output[0][1]['meta']['submissions']], ['即时同步队列'])
                self.assertGreater(output[0][1]['meta']['queueRevision']['sequence'],
                                   before['meta']['queueRevision']['sequence'])

if __name__=='__main__':unittest.main()
