"""Read-only verification of thread-scoped native image uploads."""
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from bridge.features.workspace import uploads as uploads_module
from bridge.features.workspace.uploads import Uploads


THREAD = '01901234-5678-7000-8000-000000000101'
PNG_ID = '01901234-5678-7000-8000-000000000102'
JPEG_ID = '01901234-5678-7000-8000-000000000103'
MISSING_ID = '01901234-5678-7000-8000-000000000104'
PNG = b'\x89PNG\r\n\x1a\nsynthetic verifier png'
JPEG = b'\xff\xd8\xffsynthetic verifier jpeg'


class DeliveredImageVerificationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='awp-upload-verify-')
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        os.chmod(self.base, 0o700)
        self.data = self.base / 'gateway-data'
        self.data.mkdir(mode=0o700)
        self.codex_home = self.base / 'codex-home'
        self.codex_home.mkdir(mode=0o700)
        self.native_home = self.base / 'native-home'
        self.native_home.mkdir(mode=0o700)
        self.shared = self.native_home / 'awp-uploads'
        self.shared.mkdir(mode=0o700)
        self.store = Uploads(self.data, shared_root=self.shared,
                             protected_roots=(self.codex_home, self.native_home),
                             shared_max_bytes=2 * 1024 * 1024)
        self.store.put(THREAD, PNG_ID, '画面.png', PNG)
        self.store.put(THREAD, JPEG_ID, '照片.jpg', JPEG)

    def _metadata(self, identifier):
        return self.data / 'uploads' / THREAD / (identifier + '.json')

    def _native_file(self, identifier, name):
        return self.shared / THREAD / identifier / 'internal' / name

    def _snapshot(self):
        result = []
        for root in (self.data, self.shared):
            for path in [root, *root.rglob('*')]:
                details = path.lstat()
                content = path.read_bytes() if path.is_file() and not path.is_symlink() else None
                result.append((str(path.relative_to(self.base)), details.st_mode,
                               details.st_dev, details.st_ino, details.st_size,
                               details.st_mtime_ns, details.st_ctime_ns, content))
        return sorted(result, key=lambda item: item[0])

    def test_verifies_local_and_native_bytes_for_png_and_jpeg(self):
        before = self._snapshot()
        for identifier, name, data, mime in (
                (PNG_ID, '画面.png', PNG, 'image/png'),
                (JPEG_ID, '照片.jpg', JPEG, 'image/jpeg')):
            with self.subTest(name=name):
                result = self.store.verify_delivered_image(
                    THREAD, identifier, hashlib.sha256(data).hexdigest(), mime)
                self.assertEqual(result, {
                    'name': name,
                    'path': str(self._native_file(identifier, 'original' + ('.png' if mime == 'image/png' else '.jpg'))),
                })
        self.assertEqual(before, self._snapshot())

    def test_hash_mime_missing_and_metadata_mismatch_fail_without_writes(self):
        before = self._snapshot()
        digest = hashlib.sha256(PNG).hexdigest()
        self.assertIsNone(self.store.verify_delivered_image(THREAD, PNG_ID, '0' * 64, 'image/png'))
        self.assertIsNone(self.store.verify_delivered_image(THREAD, PNG_ID, digest, 'image/jpeg'))
        self.assertIsNone(self.store.verify_delivered_image(THREAD, MISSING_ID, digest, 'image/png'))
        self.assertFalse((self.data / 'uploads' / THREAD / MISSING_ID).exists())
        self.assertFalse((self.shared / THREAD / MISSING_ID).exists())
        self.assertEqual(before, self._snapshot())

        native_file = self._native_file(PNG_ID, 'original.png')
        native_file.unlink()
        before_missing_copy = self._snapshot()
        self.assertIsNone(self.store.verify_delivered_image(THREAD, PNG_ID, digest, 'image/png'))
        self.assertEqual(before_missing_copy, self._snapshot())

        with tempfile.TemporaryDirectory(prefix='awp-upload-verify-remote-') as remote_folder:
            remote_folder = Path(remote_folder)
            local_only = Uploads(remote_folder / 'gateway-data')
            local_only.put(THREAD, MISSING_ID, 'remote.png', PNG)
            self.assertIsNone(local_only.verify_delivered_image(
                THREAD, MISSING_ID, hashlib.sha256(PNG).hexdigest(), 'image/png'))
            remote_store = Uploads(
                remote_folder / 'gateway-remote-data',
                remote=lambda *_args: str(remote_folder / 'unproven-native.png'))
            remote_store.put(THREAD, MISSING_ID, 'remote.png', PNG)
            self.assertIsNone(remote_store.verify_delivered_image(
                THREAD, MISSING_ID, hashlib.sha256(PNG).hexdigest(), 'image/png'))

        metadata = self._metadata(JPEG_ID)
        row = json.loads(metadata.read_text(encoding='utf-8'))
        row['path'] = str(self.base / 'outside.jpg')
        metadata.write_text(json.dumps(row, ensure_ascii=False), encoding='utf-8')
        metadata.chmod(0o600)
        outside = self.base / 'outside.jpg'
        outside.write_bytes(b'outside sentinel')
        before_mismatch = self._snapshot()
        self.assertIsNone(self.store.verify_delivered_image(
            THREAD, JPEG_ID, hashlib.sha256(JPEG).hexdigest(), 'image/jpeg'))
        self.assertEqual(outside.read_bytes(), b'outside sentinel')
        after_mismatch = self._snapshot()
        self.assertEqual(before_mismatch, after_mismatch)

    def test_native_target_symlink_is_rejected_without_reading_outside_target(self):
        outside = self.base / 'outside-target.png'
        outside.write_bytes(b'outside sentinel')
        target = self._native_file(PNG_ID, 'original.png')
        target.unlink()
        target.symlink_to(outside)

        result = self.store.verify_delivered_image(
            THREAD, PNG_ID, hashlib.sha256(PNG).hexdigest(), 'image/png')

        self.assertIsNone(result)
        self.assertEqual(outside.read_bytes(), b'outside sentinel')

    def test_corrupt_native_bytes_are_rejected_without_repair(self):
        target = self._native_file(PNG_ID, 'original.png')
        target.write_bytes(b'corrupted native copy')
        target.chmod(0o600)
        before = self._snapshot()

        result = self.store.verify_delivered_image(
            THREAD, PNG_ID, hashlib.sha256(PNG).hexdigest(), 'image/png')

        self.assertIsNone(result)
        self.assertEqual(before, self._snapshot())

    def test_thread_path_symlink_escape_is_rejected(self):
        outside = self.base / 'outside-thread'
        outside.mkdir(mode=0o700)
        sentinel = outside / 'sentinel'
        sentinel.write_bytes(b'untouched')
        original_thread = self.shared / THREAD
        detached_thread = self.shared / (THREAD + '-detached')
        original_thread.rename(detached_thread)
        original_thread.symlink_to(outside, target_is_directory=True)

        result = self.store.verify_delivered_image(
            THREAD, PNG_ID, hashlib.sha256(PNG).hexdigest(), 'image/png')

        self.assertIsNone(result)
        self.assertEqual(sentinel.read_bytes(), b'untouched')
        self.assertEqual(sorted(p.name for p in outside.iterdir()), ['sentinel'])

    def test_native_target_replacement_during_read_is_rejected(self):
        target = self._native_file(PNG_ID, 'original.png')
        detached = target.with_name('original.detached')
        initial = target.stat()
        identity = (initial.st_dev, initial.st_ino)
        real_read = uploads_module.os.read
        replaced = False

        def replace_during_read(descriptor, size):
            nonlocal replaced
            data = real_read(descriptor, size)
            opened = os.fstat(descriptor)
            if data and not replaced and (opened.st_dev, opened.st_ino) == identity:
                replaced = True
                target.rename(detached)
                target.write_bytes(b'changed after descriptor open')
                target.chmod(0o600)
            return data

        with patch.object(uploads_module.os, 'read', side_effect=replace_during_read):
            result = self.store.verify_delivered_image(
                THREAD, PNG_ID, hashlib.sha256(PNG).hexdigest(), 'image/png')

        self.assertTrue(replaced)
        self.assertIsNone(result)


if __name__ == '__main__':
    unittest.main()
