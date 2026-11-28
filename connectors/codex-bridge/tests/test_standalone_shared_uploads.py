"""Shared-runtime upload copies stay isolated from local previews and sends."""
import hashlib
import json
import multiprocessing
import os
import stat
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from bridge.features.workspace.uploads import Uploads
from bridge.features.workspace import uploads as uploads_module
from bridge.features.sessions.side_chat import SideChat
from bridge.clients.codex.standalone import StandaloneBridge


THREAD = '01901234-5678-7000-8000-000000000001'
UPLOAD = '01901234-5678-7000-8000-000000000002'
SUBMISSION = '01901234-5678-7000-8000-000000000003'
PNG = b'\x89PNG\r\n\x1a\nsynthetic attachment bytes'
PROCESS_UPLOAD_A = '01901234-5678-7000-8000-000000000004'
PROCESS_UPLOAD_B = '01901234-5678-7000-8000-000000000005'


def _put_from_process(data_root, shared_root, protected_roots, max_bytes, identifier, barrier, result_queue):
    try:
        store = Uploads(data_root, shared_root=shared_root, protected_roots=protected_roots,
                       shared_max_bytes=max_bytes)
        barrier.wait(timeout=10)
        store.put(THREAD, identifier, 'image.png', PNG)
        result_queue.put((identifier, 'stored'))
    except ValueError:
        result_queue.put((identifier, 'rejected'))
    except BaseException as error:
        result_queue.put((identifier, 'error', type(error).__name__))


class SharedUploadTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='awp-shared-upload-')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        os.chmod(self.base, 0o700)
        self.data = self.base / 'gateway-data'
        self.data.mkdir(mode=0o700)
        self.codex_home = self.base / 'codex-home'
        self.codex_home.mkdir(mode=0o700)
        self.native_home = self.base / 'native-codex-home'
        self.native_home.mkdir(mode=0o700)
        self.shared = self.native_home / 'awp-uploads'
        self.shared.mkdir(mode=0o700)
        self.shared_max_bytes = 1024 * 1024
        self.protected_roots = (self.codex_home, self.native_home)
        self.store = Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                             shared_max_bytes=self.shared_max_bytes)

    def _metadata_size(self, identifier):
        row = {'id': identifier, 'name': 'image.png', 'size': len(PNG),
               'sha256': hashlib.sha256(PNG).hexdigest(), 'createdAt': 9999999999.999999,
               'image': 'image/png',
               'path': str(self.shared / THREAD / identifier / 'internal' / 'original.png'),
               'localPath': str(self.data / 'uploads' / THREAD / identifier / 'internal' / 'original.png')}
        return len(Uploads._metadata_bytes(row))

    def _is_shared_internal_fd(self, descriptor):
        expected = os.stat(self.shared / THREAD / UPLOAD / 'internal')
        actual = os.fstat(descriptor)
        return (actual.st_dev, actual.st_ino) == (expected.st_dev, expected.st_ino)

    def _fd_matches_shared_root(self, descriptor):
        expected = os.stat(self.shared)
        actual = os.fstat(descriptor)
        return (actual.st_dev, actual.st_ino) == (expected.st_dev, expected.st_ino)

    def _combined_usage(self):
        return sum(path.stat().st_size for root in (self.data / 'uploads', self.shared)
                   if root.exists() for path in root.rglob('*')
                   if path.is_file() and path.name != '.awp-upload-quota.lock')

    def _run_upload_processes(self, identifiers, limit):
        if 'fork' not in multiprocessing.get_all_start_methods() or uploads_module.fcntl is None:
            self.skipTest('跨进程 flock 验收需要 POSIX fork 和 fcntl')
        context = multiprocessing.get_context('fork')
        barrier = context.Barrier(len(identifiers))
        results = context.Queue()
        protected = tuple(str(path) for path in self.protected_roots)
        processes = [context.Process(
            target=_put_from_process,
            args=(str(self.data), str(self.shared), protected, limit, identifier, barrier, results),
        ) for identifier in identifiers]
        try:
            for process in processes:
                process.start()
            outcomes = [results.get(timeout=15) for _ in processes]
            for process in processes:
                process.join(timeout=15)
                self.assertFalse(process.is_alive(), 'upload child process did not finish')
                self.assertEqual(process.exitcode, 0)
            return outcomes
        finally:
            for process in processes:
                if process.is_alive():
                    process.terminate()
                    process.join(timeout=5)
            results.close()
            results.join_thread()

    def test_legacy_configuration_and_local_preview_remain_unchanged(self):
        legacy = Uploads(self.data)
        legacy.put(THREAD, UPLOAD, 'image.png', PNG)
        row = legacy.resolve(THREAD, [UPLOAD])[0]
        preview, _ = legacy.preview(THREAD, UPLOAD, 'original')
        self.assertEqual(row['path'], row['localPath'])
        self.assertEqual(preview['previewPath'], row['localPath'])
        self.assertEqual(Path(row['localPath']).read_bytes(), PNG)

    def test_old_metadata_stays_previewable_and_is_lazily_mirrored(self):
        legacy = Uploads(self.data)
        legacy.put(THREAD, UPLOAD, 'image.png', PNG)
        original = legacy.get(THREAD, UPLOAD)
        preview_before, _ = self.store.preview(THREAD, UPLOAD, 'original')

        resolved = self.store.resolve(THREAD, [UPLOAD])[0]
        preview_after, _ = self.store.preview(THREAD, UPLOAD, 'original')
        saved = json.loads((self.data / 'uploads' / THREAD / (UPLOAD + '.json')).read_text())

        self.assertEqual(resolved['localPath'], original['localPath'])
        self.assertEqual(preview_before['previewPath'], original['localPath'])
        self.assertEqual(preview_after['previewPath'], original['localPath'])
        self.assertNotEqual(resolved['path'], original['path'])
        self.assertEqual(saved['path'], resolved['path'])
        self.assertEqual(saved['localPath'], original['localPath'])
        self.assertEqual(Path(resolved['path']).read_bytes(), PNG)
        self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        self.assertEqual(self.store.resolve(THREAD, [UPLOAD])[0]['path'], resolved['path'])

    def test_duplicate_identity_reuses_matching_copy_and_rejects_new_content(self):
        self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        first = self.store.resolve(THREAD, [UPLOAD])[0]
        target = Path(first['path'])

        self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        self.assertEqual(self.store.resolve(THREAD, [UPLOAD])[0]['path'], str(target))
        with self.assertRaises(ValueError):
            self.store.put(THREAD, UPLOAD, 'image.png', PNG + b'-different')
        self.assertEqual(target.read_bytes(), PNG)

    def test_existing_target_reuses_capacity_without_additional_quota(self):
        limited = Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                          shared_max_bytes=self.shared_max_bytes)
        limited.put(THREAD, UPLOAD, 'image.png', PNG)
        usage = sum(path.stat().st_size for root in (self.data / 'uploads', self.shared)
                    for path in root.rglob('*') if path.is_file() and path.name != '.awp-upload-quota.lock')
        limited.shared_max_bytes = usage

        limited.put(THREAD, UPLOAD, 'image.png', PNG)

        self.assertEqual(Path(limited.get(THREAD, UPLOAD)['path']).read_bytes(), PNG)
        self.assertEqual(usage, sum(path.stat().st_size for root in (self.data / 'uploads', self.shared)
                                    for path in root.rglob('*') if path.is_file()
                                    and path.name != '.awp-upload-quota.lock'))

    def test_orphans_and_partial_files_count_toward_global_quota(self):
        orphan = self.shared / THREAD / UPLOAD / 'internal' / 'original.png'
        for directory in (self.shared / THREAD, self.shared / THREAD / UPLOAD, orphan.parent):
            directory.mkdir(mode=0o700, exist_ok=True)
        orphan.write_bytes(b'orphaned shared bytes')
        os.chmod(orphan, 0o600)
        partial_id = '01901234-5678-7000-8000-000000000004'
        partial = self.shared / THREAD / partial_id / 'internal' / '.pending.part'
        for directory in (self.shared / THREAD / partial_id, partial.parent):
            directory.mkdir(mode=0o700, exist_ok=True)
        partial.write_bytes(b'interrupted partial bytes')
        os.chmod(partial, 0o600)
        limited = Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                          shared_max_bytes=1)

        with self.assertRaisesRegex(ValueError, '总容量已满'):
            limited.put(THREAD, SUBMISSION, 'image.png', PNG)

        self.assertEqual(orphan.read_bytes(), b'orphaned shared bytes')
        self.assertEqual(partial.read_bytes(), b'interrupted partial bytes')
        local_original = self.data / 'uploads' / THREAD / SUBMISSION / 'internal' / 'original.png'
        self.assertFalse(local_original.exists())
        self.assertFalse((self.data / 'uploads' / THREAD / (SUBMISSION + '.json')).exists())

    def test_full_combined_quota_rejects_new_upload_before_local_bytes_and_rpc(self):
        legacy = Uploads(self.data)
        legacy.put(THREAD, UPLOAD, 'image.png', PNG)
        original = Path(legacy.get(THREAD, UPLOAD)['localPath'])
        self.store.shared_max_bytes = self._combined_usage()

        with self.assertRaisesRegex(ValueError, '总容量已满'):
            self.store.put(THREAD, SUBMISSION, 'image.png', PNG)

        new_local = self.data / 'uploads' / THREAD / SUBMISSION / 'internal' / 'original.png'
        self.assertFalse(new_local.exists())
        self.assertFalse((self.data / 'uploads' / THREAD / (SUBMISSION + '.json')).exists())
        self.assertEqual(original.read_bytes(), PNG)

        runtime = Mock()
        chat = SimpleNamespace(
            uploads=self.store,
            id=THREAD,
            state={'cwd': str(self.base), 'turns': [], 'latestModel': 'synthetic-model',
                   'latestReasoningEffort': None, 'threadRuntimeStatus': {'type': 'idle'}},
            lock=threading.RLock(),
            turn_permissions={},
            runtime=runtime,
            _skills=SideChat._skills,
            _submission_input=lambda row: SideChat._submission_input(chat, row),
            _runtime_generation=lambda: 'synthetic-generation',
            _release_handoff_turns=Mock(),
        )
        row = {'attachmentIds': [UPLOAD], 'skills': [], 'catalog': None, 'text': 'synthetic',
               'mode': 'send', 'workMode': 'default', 'status': 'queued'}

        with self.assertRaisesRegex(ValueError, '总容量已满'):
            SideChat._dispatch(chat, SUBMISSION, row)

        runtime.request.assert_not_called()
        self.assertEqual(self.store.preview(THREAD, UPLOAD, 'original')[0]['previewPath'], str(original))

    def test_concurrent_instances_cannot_exceed_global_quota(self):
        limit = len(PNG) * 2 + max(self._metadata_size(value) for value in (UPLOAD, SUBMISSION)) + 4
        stores = [Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                          shared_max_bytes=limit) for _ in range(2)]
        identifiers = (UPLOAD, SUBMISSION)
        barrier = threading.Barrier(2)

        def put(store, identifier):
            barrier.wait()
            try:
                store.put(THREAD, identifier, 'image.png', PNG)
                return True
            except ValueError:
                return False

        with ThreadPoolExecutor(max_workers=2) as workers:
            outcomes = list(workers.map(lambda pair: put(*pair), zip(stores, identifiers)))

        self.assertEqual(sum(outcomes), 1)
        shared_bytes = sum(path.stat().st_size for path in self.shared.rglob('original.png'))
        self.assertEqual(shared_bytes, len(PNG))
        self.assertLessEqual(self._combined_usage(), limit)

    def test_separate_processes_cannot_exceed_one_item_global_quota(self):
        limit = 2 * len(PNG) + max(self._metadata_size(value)
                                   for value in (PROCESS_UPLOAD_A, PROCESS_UPLOAD_B)) + 8

        outcomes = self._run_upload_processes((PROCESS_UPLOAD_A, PROCESS_UPLOAD_B), limit)

        self.assertCountEqual([status for _, status in outcomes], ['stored', 'rejected'])
        stored_id = next(identifier for identifier, status in outcomes if status == 'stored')
        rejected_id = next(identifier for identifier, status in outcomes if status == 'rejected')
        self.assertTrue((self.data / 'uploads' / THREAD / (stored_id + '.json')).is_file())
        self.assertFalse((self.data / 'uploads' / THREAD / (rejected_id + '.json')).exists())
        self.assertFalse((self.data / 'uploads' / THREAD / rejected_id / 'internal' / 'original.png').exists())
        self.assertFalse((self.shared / THREAD / rejected_id / 'internal' / 'original.png').exists())
        self.assertEqual(len(list((self.data / 'uploads').rglob('original.png'))), 1)
        self.assertEqual(len(list(self.shared.rglob('original.png'))), 1)
        self.assertLessEqual(self._combined_usage(), limit)

    def test_separate_processes_reuse_same_id_and_content(self):
        identifier = PROCESS_UPLOAD_A
        limit = 2 * len(PNG) + self._metadata_size(identifier) + 8

        outcomes = self._run_upload_processes((identifier, identifier), limit)

        self.assertEqual(outcomes, [(identifier, 'stored'), (identifier, 'stored')])
        self.assertTrue((self.data / 'uploads' / THREAD / (identifier + '.json')).is_file())
        self.assertEqual(len(list((self.data / 'uploads').rglob('original.png'))), 1)
        self.assertEqual(len(list(self.shared.rglob('original.png'))), 1)
        self.assertEqual(next((self.data / 'uploads').rglob('original.png')).read_bytes(), PNG)
        self.assertEqual(next(self.shared.rglob('original.png')).read_bytes(), PNG)
        self.assertLessEqual(self._combined_usage(), limit)

    def test_metadata_failure_orphan_stays_bounded_and_same_id_retry_reuses_it(self):
        limited = Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                          shared_max_bytes=2 * len(PNG) + self._metadata_size(UPLOAD) + 8)
        metadata = self.data / 'uploads' / THREAD / (UPLOAD + '.json')
        local_original = self.data / 'uploads' / THREAD / UPLOAD / 'internal' / 'original.png'
        shared_original = self.shared / THREAD / UPLOAD / 'internal' / 'original.png'

        with patch.object(limited, '_write_metadata', side_effect=ValueError('synthetic metadata failure')):
            with self.assertRaisesRegex(ValueError, 'synthetic metadata failure'):
                limited.put(THREAD, UPLOAD, 'image.png', PNG)

        self.assertTrue(local_original.is_file())
        self.assertTrue(shared_original.is_file())
        self.assertFalse(metadata.exists())
        self.assertLessEqual(self._combined_usage(), limited.shared_max_bytes)
        with self.assertRaisesRegex(ValueError, '总容量已满'):
            limited.put(THREAD, SUBMISSION, 'image.png', PNG)
        self.assertFalse((self.data / 'uploads' / THREAD / SUBMISSION / 'internal' / 'original.png').exists())

        limited.put(THREAD, UPLOAD, 'image.png', PNG)

        self.assertTrue(metadata.is_file())
        self.assertEqual(local_original.read_bytes(), PNG)
        self.assertEqual(shared_original.read_bytes(), PNG)
        self.assertEqual(limited.preview(THREAD, UPLOAD, 'original')[0]['previewPath'], str(local_original))
        self.assertLessEqual(self._combined_usage(), limited.shared_max_bytes)

    def test_resolve_and_concurrent_set_thumb_preserve_both_metadata_updates(self):
        legacy = Uploads(self.data)
        legacy.put(THREAD, UPLOAD, 'image.png', PNG)
        resolver = Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                           shared_max_bytes=self.shared_max_bytes)
        thumb_writer = Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                               shared_max_bytes=self.shared_max_bytes)
        copy_ready = threading.Event()
        allow_resolve_to_commit = threading.Event()
        thumb_lock_attempted = threading.Event()
        thumb_done = threading.Event()
        resolved, thumb_result, failures = [], [], []
        real_shared_file = resolver._shared_file
        real_flock = uploads_module.fcntl.flock

        def pause_after_copy(*args, **kwargs):
            result = real_shared_file(*args, **kwargs)
            copy_ready.set()
            if not allow_resolve_to_commit.wait(5):
                raise TimeoutError('resolve interleaving fixture was not released')
            return result

        def observe_thumb_lock(descriptor, operation):
            if (threading.current_thread().name == 'thumb-contender'
                    and operation == uploads_module.fcntl.LOCK_EX):
                thumb_lock_attempted.set()
            return real_flock(descriptor, operation)

        def run_resolve():
            try:
                resolved.extend(resolver.resolve(THREAD, [UPLOAD]))
            except BaseException as error:
                failures.append(error)

        def run_thumb():
            try:
                thumb_result.append(thumb_writer.set_thumb(THREAD, UPLOAD, PNG + b'-thumb', 16, 16))
            except BaseException as error:
                failures.append(error)
            finally:
                thumb_done.set()

        resolver_thread = threading.Thread(target=run_resolve, name='resolve-owner')
        with patch.object(resolver, '_shared_file', side_effect=pause_after_copy), \
                patch.object(uploads_module.fcntl, 'flock', side_effect=observe_thumb_lock):
            resolver_thread.start()
            try:
                self.assertTrue(copy_ready.wait(5), 'resolve did not finish its shared copy')
                thumb_thread = threading.Thread(target=run_thumb, name='thumb-contender')
                thumb_thread.start()
                try:
                    self.assertTrue(thumb_lock_attempted.wait(5), 'thumbnail update did not contend for quota lock')
                    self.assertFalse(thumb_done.is_set(), 'thumbnail update passed the held quota lock')
                finally:
                    allow_resolve_to_commit.set()
                resolver_thread.join(5)
                thumb_thread.join(5)
                self.assertFalse(resolver_thread.is_alive())
                self.assertFalse(thumb_thread.is_alive())
            finally:
                allow_resolve_to_commit.set()
                if resolver_thread.is_alive():
                    resolver_thread.join(5)

        self.assertEqual(failures, [])
        self.assertEqual(len(resolved), 1)
        self.assertEqual(len(thumb_result), 1)
        saved = json.loads((self.data / 'uploads' / THREAD / (UPLOAD + '.json')).read_text())
        self.assertEqual(saved['path'], resolved[0]['path'])
        self.assertEqual(saved['thumbPath'], 'thumb.png')
        self.assertEqual(thumb_result[0]['thumb'], 'image/png')
        self.assertEqual(saved['thumbSha256'], hashlib.sha256(PNG + b'-thumb').hexdigest())
        preview, kind = thumb_writer.preview(THREAD, UPLOAD)
        self.assertEqual(kind, 'thumb')
        self.assertEqual(Path(preview['previewPath']).read_bytes(), PNG + b'-thumb')

    def test_concurrent_same_id_instances_reuse_one_quota_slot(self):
        stores = [Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                          shared_max_bytes=2 * len(PNG) + self._metadata_size(UPLOAD) + 512)
                  for _ in range(2)]
        barrier = threading.Barrier(2)

        def put(store):
            barrier.wait()
            return store.put(THREAD, UPLOAD, 'image.png', PNG)

        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(put, stores))

        self.assertEqual(len(results), 2)
        self.assertEqual(len(list(self.shared.rglob('original.png'))), 1)
        shared_bytes = sum(path.stat().st_size for path in self.shared.rglob('original.png'))
        self.assertEqual(shared_bytes, len(PNG))
        self.assertEqual(self.store.resolve(THREAD, [UPLOAD])[0]['sha256'], hashlib.sha256(PNG).hexdigest())

    def test_corrupt_shared_copy_fails_resolve_and_never_overwrites_it(self):
        self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        target = Path(self.store.get(THREAD, UPLOAD)['path'])
        target.write_bytes(b'corrupt fixture')
        corrupted = target.read_bytes()

        with self.assertRaises(ValueError):
            self.store.resolve(THREAD, [UPLOAD])
        with self.assertRaises(ValueError):
            self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        self.assertEqual(target.read_bytes(), corrupted)
        self.assertEqual(Path(self.store.get(THREAD, UPLOAD)['localPath']).read_bytes(), PNG)

    def test_corrupt_local_original_never_creates_or_sends_a_shared_copy(self):
        legacy = Uploads(self.data)
        legacy.put(THREAD, UPLOAD, 'image.png', PNG)
        row = legacy.get(THREAD, UPLOAD)
        Path(row['localPath']).write_bytes(b'corrupt source')

        with self.assertRaises(ValueError):
            self.store.resolve(THREAD, [UPLOAD])
        self.assertEqual(json.loads((self.data / 'uploads' / THREAD / (UPLOAD + '.json')).read_text())['path'],
                         row['path'])
        self.assertFalse(any(self.shared.rglob('original.png')))

    def test_escaped_local_path_in_old_metadata_is_rejected_without_copy(self):
        legacy = Uploads(self.data)
        legacy.put(THREAD, UPLOAD, 'image.png', PNG)
        outside = self.base / 'outside-image.png'
        outside.write_bytes(PNG)
        meta = self.data / 'uploads' / THREAD / (UPLOAD + '.json')
        row = json.loads(meta.read_text())
        row['localPath'] = str(outside)
        meta.write_text(json.dumps(row))
        os.chmod(meta, 0o600)

        with self.assertRaises(ValueError):
            self.store.resolve(THREAD, [UPLOAD])
        self.assertEqual(outside.read_bytes(), PNG)
        self.assertFalse(any(self.shared.rglob('original.png')))

    def test_copy_failure_keeps_old_metadata_and_original_for_retry(self):
        legacy = Uploads(self.data)
        legacy.put(THREAD, UPLOAD, 'image.png', PNG)
        meta = self.data / 'uploads' / THREAD / (UPLOAD + '.json')
        before = json.loads(meta.read_text())

        with patch.object(self.store, '_shared_file', side_effect=ValueError('synthetic copy failure')):
            with self.assertRaises(ValueError):
                self.store.resolve(THREAD, [UPLOAD])

        after = json.loads(meta.read_text())
        self.assertEqual(after, before)
        self.assertEqual(Path(before['localPath']).read_bytes(), PNG)
        self.assertFalse(any(self.shared.rglob('original.png')))

    def test_new_upload_copy_failure_never_commits_sendable_metadata(self):
        real_link = uploads_module.os.link

        def reject_shared_link(source, target, *args, **kwargs):
            if (kwargs.get('dst_dir_fd') is not None
                    and self._is_shared_internal_fd(kwargs['dst_dir_fd'])):
                raise OSError('synthetic shared copy failure')
            return real_link(source, target, *args, **kwargs)

        with patch.object(uploads_module.os, 'link', side_effect=reject_shared_link):
            with self.assertRaises(ValueError):
                self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        meta = self.data / 'uploads' / THREAD / (UPLOAD + '.json')
        self.assertFalse(meta.exists())
        self.assertTrue(any((self.data / 'uploads' / THREAD / UPLOAD / 'internal').glob('original.png')))
        self.assertEqual(list(self.shared.rglob('*.part')), [])
        with self.assertRaises(ValueError):
            self.store.resolve(THREAD, [UPLOAD])

    def test_send_preflight_rejects_corrupt_copy_before_rpc(self):
        self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        target = Path(self.store.get(THREAD, UPLOAD)['path'])
        target.write_bytes(b'corrupt fixture')

        chat = SimpleNamespace(
            uploads=self.store,
            id=THREAD,
            state={'cwd': str(self.base), 'turns': [], 'latestModel': 'synthetic-model',
                   'latestReasoningEffort': None, 'threadRuntimeStatus': {'type': 'idle'}},
            lock=threading.RLock(),
            turn_permissions={},
            runtime=Mock(),
            _skills=SideChat._skills,
            _submission_input=lambda row: SideChat._submission_input(chat, row),
            _runtime_generation=lambda: 'synthetic-generation',
            _release_handoff_turns=Mock(),
        )
        row = {'attachmentIds': [UPLOAD], 'skills': [], 'catalog': None, 'text': 'synthetic',
               'mode': 'send', 'workMode': 'default', 'status': 'queued'}

        with self.assertRaises(ValueError):
            SideChat._dispatch(chat, SUBMISSION, row)
        chat.runtime.request.assert_not_called()

    def test_dispatch_uses_verified_shared_absolute_path_for_local_image(self):
        self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        local_path = self.store.get(THREAD, UPLOAD)['localPath']
        shared_path = self.store.resolve(THREAD, [UPLOAD])[0]['path']
        runtime = Mock()
        runtime.connection_generation = 'synthetic-generation'
        runtime.request.return_value = {'turn': {'id': 'synthetic-turn', 'status': 'inProgress'}}
        chat = SimpleNamespace(
            uploads=self.store,
            id=THREAD,
            state={'cwd': str(self.base), 'turns': [], 'latestModel': 'synthetic-model',
                   'latestReasoningEffort': None, 'threadRuntimeStatus': {'type': 'idle'}},
            lock=threading.RLock(),
            turn_permissions={},
            runtime=runtime,
            _skills=SideChat._skills,
            _submission_input=lambda row: SideChat._submission_input(chat, row),
            _runtime_generation=lambda: 'synthetic-generation',
            _release_handoff_turns=Mock(),
        )
        row = {'attachmentIds': [UPLOAD], 'skills': [], 'catalog': None, 'text': 'synthetic',
               'mode': 'send', 'workMode': 'default', 'status': 'queued'}

        result = SideChat._dispatch(chat, SUBMISSION, row)

        params = runtime.request.call_args.args[1]
        image = next(item for item in params['input'] if item['type'] == 'localImage')
        self.assertEqual(result['status'], 'accepted')
        self.assertEqual(image['path'], shared_path)
        self.assertTrue(Path(image['path']).is_absolute())
        self.assertNotEqual(image['path'], local_path)
        self.assertEqual(self.store.preview(THREAD, UPLOAD, 'original')[0]['previewPath'], local_path)

    def test_shared_root_must_be_private_absolute_real_directory(self):
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root='relative/path')
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=self.base / 'missing')

        target = self.base / 'real-shared-root'
        target.mkdir(mode=0o700)
        link = self.base / 'shared-root-link'
        link.symlink_to(target, target_is_directory=True)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=link)

        permissive = self.base / 'permissive-shared-root'
        permissive.mkdir(mode=0o700)
        os.chmod(permissive, 0o755)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=permissive, protected_roots=self.protected_roots)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=self.data / 'uploads' / 'nested', protected_roots=self.protected_roots)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=self.codex_home, protected_roots=self.protected_roots)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=self.native_home, protected_roots=self.protected_roots)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=self.base, protected_roots=self.protected_roots)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=self.shared, shared_max_bytes=1024)
        with self.assertRaisesRegex(ValueError, '正整数容量上限'):
            Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots)
        with self.assertRaises(ValueError):
            Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                    shared_max_bytes=True)

    def test_symlinked_thread_directory_cannot_escape_shared_root(self):
        outside = self.base / 'outside'
        outside.mkdir(mode=0o700)
        thread_folder = self.shared / THREAD
        thread_folder.symlink_to(outside, target_is_directory=True)

        with self.assertRaises(ValueError):
            self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        self.assertEqual(list(outside.iterdir()), [])

    def test_thread_symlink_inserted_between_mkdirat_and_openat_is_rejected(self):
        outside = self.base / 'outside-open-race'
        outside.mkdir(mode=0o700)
        real_open = uploads_module.os.open
        swapped = False

        def insert_symlink_before_open(name, flags, *args, **kwargs):
            nonlocal swapped
            if (name == THREAD and kwargs.get('dir_fd') is not None and not swapped
                    and self._fd_matches_shared_root(kwargs['dir_fd'])):
                swapped = True
                target = self.shared / THREAD
                os.rmdir(target)
                target.symlink_to(outside, target_is_directory=True)
            return real_open(name, flags, *args, **kwargs)

        with patch.object(uploads_module.os, 'open', side_effect=insert_symlink_before_open):
            with self.assertRaises(ValueError):
                self.store.put(THREAD, UPLOAD, 'image.png', PNG)

        self.assertTrue(swapped)
        self.assertTrue((self.shared / THREAD).is_symlink())
        self.assertEqual(list(outside.iterdir()), [])
        self.assertFalse((self.data / 'uploads' / THREAD / (UPLOAD + '.json')).exists())

    def test_parent_symlink_swap_after_link_is_rejected_at_readback_boundary(self):
        outside = self.base / 'outside-readback-race'
        outside.mkdir(mode=0o700)
        original_thread = self.shared / THREAD
        detached_thread = self.shared / (THREAD + '-detached')
        real_link = uploads_module.os.link
        swapped = False

        def link_then_swap_parent(source, target, *args, **kwargs):
            nonlocal swapped
            result = real_link(source, target, *args, **kwargs)
            if (target == 'original.png' and kwargs.get('dst_dir_fd') is not None
                    and not swapped and self._is_shared_internal_fd(kwargs['dst_dir_fd'])):
                swapped = True
                original_thread.rename(detached_thread)
                original_thread.symlink_to(outside, target_is_directory=True)
            return result

        with patch.object(uploads_module.os, 'link', side_effect=link_then_swap_parent):
            with self.assertRaises(ValueError):
                self.store.put(THREAD, UPLOAD, 'image.png', PNG)

        self.assertTrue(swapped)
        self.assertTrue(original_thread.is_symlink())
        self.assertEqual(list(outside.iterdir()), [])
        self.assertTrue((detached_thread / UPLOAD / 'internal' / 'original.png').is_file())
        self.assertFalse((self.data / 'uploads' / THREAD / (UPLOAD + '.json')).exists())

    def test_target_symlink_swap_after_hash_readback_is_rejected_before_metadata(self):
        outside = self.base / 'outside-target.png'
        outside.write_bytes(b'outside sentinel')
        target = self.shared / THREAD / UPLOAD / 'internal' / 'original.png'
        real_verify = self.store._verify_shared_directory
        swapped = False

        def swap_target_before_final_path_check(components, descriptors, expected_file=None):
            nonlocal swapped
            if not swapped and target.exists() and not target.is_symlink():
                swapped = True
                target.unlink()
                target.symlink_to(outside)
            return real_verify(components, descriptors, expected_file)

        with patch.object(self.store, '_verify_shared_directory',
                          side_effect=swap_target_before_final_path_check):
            with self.assertRaises(ValueError):
                self.store.put(THREAD, UPLOAD, 'image.png', PNG)

        self.assertTrue(swapped)
        self.assertTrue(target.is_symlink())
        self.assertEqual(outside.read_bytes(), b'outside sentinel')
        self.assertFalse((self.data / 'uploads' / THREAD / (UPLOAD + '.json')).exists())

    def test_symlinked_local_thread_directory_cannot_write_outside_data_root(self):
        outside = self.base / 'outside-local'
        outside.mkdir(mode=0o700)
        local_thread = self.data / 'uploads' / THREAD
        local_thread.parent.mkdir(mode=0o700)
        local_thread.symlink_to(outside, target_is_directory=True)

        with self.assertRaises(ValueError):
            self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        self.assertEqual(list(outside.iterdir()), [])

    def test_concurrent_duplicate_uploads_keep_one_verified_target(self):
        def put_same():
            return self.store.put(THREAD, UPLOAD, 'image.png', PNG)

        with ThreadPoolExecutor(max_workers=8) as workers:
            results = list(workers.map(lambda _: put_same(), range(16)))
        self.assertTrue(all(result == results[0] for result in results))
        row = self.store.resolve(THREAD, [UPLOAD])[0]
        self.assertEqual(Path(row['path']).read_bytes(), PNG)
        self.assertEqual(hashlib.sha256(Path(row['path']).read_bytes()).hexdigest(), row['sha256'])
        self.assertEqual(stat.S_IMODE(Path(row['path']).stat().st_mode), 0o600)
        for directory in (self.shared / THREAD, self.shared / THREAD / UPLOAD,
                          self.shared / THREAD / UPLOAD / 'internal'):
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
        meta = self.data / 'uploads' / THREAD / (UPLOAD + '.json')
        self.assertEqual(stat.S_IMODE(meta.stat().st_mode), 0o600)

    def test_retention_removes_the_shared_copy_with_its_local_record(self):
        self.store.put(THREAD, UPLOAD, 'image.png', PNG)
        row = self.store.resolve(THREAD, [UPLOAD])[0]
        local_meta = self.data / 'uploads' / THREAD / (UPLOAD + '.json')
        shared_folder = self.shared / THREAD / UPLOAD

        removed = self.store.collect(retention=0, now=time.time() + 1)

        self.assertEqual(removed, 1)
        self.assertFalse(local_meta.exists())
        self.assertFalse(shared_folder.exists())

    def test_concurrent_instances_do_not_replace_a_different_shared_target(self):
        stores = [Uploads(self.data, shared_root=self.shared, protected_roots=self.protected_roots,
                          shared_max_bytes=self.shared_max_bytes) for _ in range(2)]
        contents = (PNG, PNG + b'-different')
        with ThreadPoolExecutor(max_workers=2) as workers:
            outcomes = list(workers.map(
                lambda pair: self._put_outcome(pair[0], pair[1]),
                zip(stores, contents),
            ))
        self.assertEqual(sum(outcome[0] for outcome in outcomes), 1)
        row = self.store.get(THREAD, UPLOAD)
        target = Path(row['path'])
        self.assertIn(target.read_bytes(), contents)
        self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(), row['sha256'])

    @staticmethod
    def _put_outcome(store, content):
        try:
            store.put(THREAD, UPLOAD, 'image.png', content)
            return True, None
        except ValueError as error:
            return False, error


class SharedUploadConfigTests(unittest.TestCase):
    def test_shared_directory_without_history_socket_fails_closed(self):
        with tempfile.TemporaryDirectory(prefix='awp-shared-upload-config-') as folder:
            base = Path(folder)
            home = base / 'codex-home'
            workspace = base / 'workspace'
            data = base / 'data'
            home.mkdir(mode=0o700)
            workspace.mkdir(mode=0o700)
            with patch('bridge.clients.codex.standalone.SessionStore',
                       return_value=SimpleNamespace(home=home)):
                with self.assertRaisesRegex(ValueError, '共享附件目录需要已配置的共享历史运行时'):
                    StandaloneBridge(
                        str(home), str(data), str(workspace), '/synthetic/codex',
                        shared_uploads_directory=str(base / 'shared-uploads'),
                        shared_uploads_max_bytes=1024,
                    )

    def test_standalone_config_forwards_optional_shared_upload_directory(self):
        from standalone_main import main

        with tempfile.TemporaryDirectory(prefix='awp-shared-upload-config-') as folder:
            config_path = Path(folder) / 'config.json'
            config_path.write_text(json.dumps({
                'codexHome': '/synthetic/codex-home', 'dataDirectory': '/synthetic/data',
                'workspace': '/synthetic/workspace', 'executable': '/synthetic/codex',
                'port': 19321, 'sharedUploadsDirectory': '/synthetic/shared-uploads',
                'sharedUploadsMaxBytes': 1024,
            }))
            bridge = SimpleNamespace(
                runtime_updates=SimpleNamespace(enabled=False),
                closed=SimpleNamespace(is_set=lambda: False),
                close=Mock(),
            )
            server = SimpleNamespace(timeout=None, server_close=Mock(), handle_request=Mock())
            stop = SimpleNamespace(is_set=lambda: True)
            with patch('argparse.ArgumentParser.parse_args', return_value=SimpleNamespace(config=str(config_path))), \
                 patch('standalone_main.gateway_address', return_value=('127.0.0.1', 19321)), \
                 patch('standalone_main.StandaloneBridge', return_value=bridge) as create_bridge, \
                 patch('standalone_main.GatewayServer', return_value=server), \
                 patch('standalone_main.threading.Event', return_value=stop), \
                 patch('standalone_main.signal.signal'), \
                 patch('standalone_main.logging.basicConfig'):
                self.assertEqual(main(), 0)

            self.assertEqual(create_bridge.call_args.kwargs['shared_uploads_directory'],
                             '/synthetic/shared-uploads')
            self.assertEqual(create_bridge.call_args.kwargs['shared_uploads_max_bytes'], 1024)
            server.handle_request.assert_not_called()
            bridge.close.assert_called_once()


if __name__ == '__main__':
    unittest.main()
