import sys
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.clients.codex.native_activity import (
    _MAX_RPC_WORKERS,
    _RPC_WORKER_NAME,
    snapshot_native_activity,
)


THREAD_A = '01901234-5678-7000-8000-000000000001'
THREAD_B = '01901234-5678-7000-8000-000000000002'
THREAD_C = '01901234-5678-7000-8000-000000000003'
THREAD_FOREIGN = '01901234-5678-7000-8000-000000000099'


class FakeBackend:
    def __init__(self, pages=None, reads=None):
        self.pages = list(pages or [])
        self.reads = dict(reads or {})
        self.calls = []
        self.lock = threading.Lock()
        self.active_reads = 0
        self.max_active_reads = 0

    def request(self, method, params, timeout=30):
        with self.lock:
            self.calls.append((method, dict(params), timeout))
        if method == 'thread/loaded/list':
            if not self.pages:
                raise AssertionError('unexpected loaded-list page')
            return self.pages.pop(0)
        if method == 'thread/read':
            with self.lock:
                self.active_reads += 1
                self.max_active_reads = max(self.max_active_reads, self.active_reads)
            try:
                value = self.reads[params['threadId']]
                if isinstance(value, Exception):
                    raise value
                if isinstance(value, tuple):
                    delay, value = value
                    time.sleep(delay)
                return value
            finally:
                with self.lock:
                    self.active_reads -= 1
        raise AssertionError(f'unexpected method: {method}')


def thread_payload(identifier, status):
    return {'thread': {'id': identifier, 'status': {'type': status}}}


class NativeActivityTests(unittest.TestCase):
    def test_paginates_loaded_threads_and_reads_only_authorized_ids(self):
        backend = FakeBackend(
            pages=[
                {'data': [THREAD_A], 'nextCursor': 'next-page'},
                {'data': [THREAD_B, THREAD_FOREIGN], 'nextCursor': None},
            ],
            reads={THREAD_A: thread_payload(THREAD_A, 'active'),
                   THREAD_B: thread_payload(THREAD_B, 'idle')},
        )

        result = snapshot_native_activity(
            backend, [THREAD_A, THREAD_B, THREAD_C], timeout=1.0, max_concurrency=2,
        )

        self.assertEqual(result, {THREAD_A: 'active', THREAD_B: 'idle', THREAD_C: 'unknown'})
        pages = [(params, timeout) for method, params, timeout in backend.calls
                 if method == 'thread/loaded/list']
        self.assertEqual(len(pages), 2)
        self.assertEqual(pages[0][0], {'limit': 100})
        self.assertEqual(pages[1][0], {'limit': 100, 'cursor': 'next-page'})
        reads = [(params, timeout) for method, params, timeout in backend.calls if method == 'thread/read']
        self.assertEqual({params['threadId'] for params, _ in reads}, {THREAD_A, THREAD_B})
        self.assertTrue(all(params['includeTurns'] is False and timeout > 0 for params, timeout in reads))
        self.assertFalse(any(method in ('thread/resume', 'turn/start', 'turn/steer')
                             for method, _, _ in backend.calls))

    def test_unloaded_and_not_loaded_threads_remain_unknown(self):
        backend = FakeBackend(
            pages=[{'data': [THREAD_A], 'nextCursor': None}],
            reads={THREAD_A: thread_payload(THREAD_A, 'notLoaded')},
        )

        result = snapshot_native_activity(backend, [THREAD_A, THREAD_B], timeout=1.0)

        self.assertEqual(result, {THREAD_A: 'unknown', THREAD_B: 'unknown'})
        self.assertEqual([params['threadId'] for method, params, _ in backend.calls
                          if method == 'thread/read'], [THREAD_A])

    def test_incomplete_pagination_does_not_infer_idle_for_unseen_ids(self):
        backend = FakeBackend(
            pages=[
                {'data': [THREAD_A], 'nextCursor': 'page-two'},
                ConnectionError('shared socket disconnected'),
            ],
            reads={THREAD_A: thread_payload(THREAD_A, 'idle')},
        )

        result = snapshot_native_activity(backend, [THREAD_A, THREAD_B], timeout=1.0)

        self.assertEqual(result, {THREAD_A: 'idle', THREAD_B: 'unknown'})
        self.assertEqual([method for method, _, _ in backend.calls], [
            'thread/loaded/list', 'thread/loaded/list', 'thread/read',
        ])

    def test_thread_read_disconnect_and_mismatched_id_fail_closed(self):
        backend = FakeBackend(
            pages=[{'data': [THREAD_A, THREAD_B], 'nextCursor': None}],
            reads={THREAD_A: ConnectionError('shared socket disconnected'),
                   THREAD_B: thread_payload(THREAD_FOREIGN, 'idle')},
        )

        result = snapshot_native_activity(backend, [THREAD_A, THREAD_B], timeout=1.0)

        self.assertEqual(result, {THREAD_A: 'unknown', THREAD_B: 'unknown'})
        self.assertEqual({params['threadId'] for method, params, _ in backend.calls
                          if method == 'thread/read'}, {THREAD_A, THREAD_B})

    def test_reads_obey_the_per_call_concurrency_limit(self):
        ids = [f'01901234-5678-7000-8000-{index:012d}' for index in range(1, 7)]
        backend = FakeBackend(
            pages=[{'data': ids, 'nextCursor': None}],
            reads={identifier: (0.03, thread_payload(identifier, 'idle')) for identifier in ids},
        )

        result = snapshot_native_activity(backend, ids, timeout=1.0, max_concurrency=2)

        self.assertEqual(set(result.values()), {'idle'})
        self.assertLessEqual(backend.max_active_reads, 2)
        self.assertGreater(backend.max_active_reads, 1)

    def test_repeated_global_timeouts_do_not_accumulate_blocked_workers(self):
        release = threading.Event()
        entered = threading.Event()

        class BlockingBackend:
            def request(self, method, params, timeout=30):
                if method != 'thread/loaded/list':
                    raise AssertionError(f'unexpected method: {method}')
                entered.set()
                release.wait()
                return {'data': [], 'nextCursor': None}

        backend = BlockingBackend()
        started = time.monotonic()
        try:
            first = snapshot_native_activity(backend, [THREAD_A], timeout=0.02)
            self.assertTrue(entered.wait(0.5))
            self.assertEqual(first, {THREAD_A: 'unknown'})
            for _ in range(_MAX_RPC_WORKERS * 3):
                self.assertEqual(snapshot_native_activity(backend, [THREAD_A], timeout=0.01),
                                 {THREAD_A: 'unknown'})
            elapsed = time.monotonic() - started
            active = [thread for thread in threading.enumerate()
                      if thread.name == _RPC_WORKER_NAME and thread.is_alive()]
            self.assertLess(elapsed, 0.5)
            self.assertLessEqual(len(active), _MAX_RPC_WORKERS)
            self.assertTrue(all(thread.daemon for thread in active))
        finally:
            release.set()
        deadline = time.monotonic() + 1
        while time.monotonic() < deadline and any(
            thread.name == _RPC_WORKER_NAME and thread.is_alive()
            for thread in threading.enumerate()
        ):
            time.sleep(0.01)
        self.assertFalse(any(thread.name == _RPC_WORKER_NAME and thread.is_alive()
                             for thread in threading.enumerate()))


if __name__ == '__main__':
    unittest.main()
