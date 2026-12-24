"""Cross-thread SQLite lock and stable-copy regressions using synthetic databases."""
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock
from pathlib import Path

from bridge.features.sessions import store as store_module
from bridge.features.sessions.store import SessionStore, StoreUnavailable


class SessionStoreLockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / 'one'
        self.home.mkdir()
        self.db = self.home / 'state_5.sqlite'
        with sqlite3.connect(self.db) as connection:
            connection.execute('PRAGMA journal_mode=DELETE')
            connection.execute('CREATE TABLE fixture (value INTEGER)')
            connection.execute('INSERT INTO fixture VALUES (0)')

    def writer_result(self):
        script = '''import sqlite3, sys
try:
    with sqlite3.connect(sys.argv[1], timeout=.15) as c:
        c.execute('UPDATE fixture SET value = value + 1')
    print('committed')
except sqlite3.OperationalError as e:
    print('locked' if 'locked' in str(e) else type(e).__name__)
'''
        proc = subprocess.run([sys.executable, '-c', script, str(self.db)],
                              capture_output=True, text=True, timeout=5, check=True)
        return proc.stdout.strip()

    def read_in_thread(self, store):
        errors = []
        def read():
            try:
                with store._connect() as connection:
                    self.assertEqual(connection.execute('SELECT value FROM fixture').fetchone()[0], 0)
            except BaseException as exc:
                errors.append(exc)
        thread = threading.Thread(target=read)
        thread.start()
        thread.join(5)
        self.assertFalse(thread.is_alive(), 'unrelated read failed to finish')
        if errors:
            raise errors[0]

    @unittest.skipUnless(sys.platform.startswith('linux'), 'Linux POSIX advisory locks')
    def test_other_store_does_not_drop_an_existing_store_read_lock(self):
        with SessionStore(self.home)._connect() as connection:
            connection.execute('BEGIN')
            connection.execute('SELECT value FROM fixture').fetchone()
            self.assertEqual(self.writer_result(), 'locked')
            self.read_in_thread(SessionStore(self.home))
            self.assertTrue(connection.in_transaction)
            self.assertEqual(self.writer_result(), 'locked')

    @unittest.skipUnless(sys.platform.startswith('linux'), 'Linux POSIX advisory locks')
    def test_store_read_does_not_drop_external_sqlite_connection_lock(self):
        with sqlite3.connect(self.db) as connection:
            connection.execute('BEGIN')
            connection.execute('SELECT value FROM fixture').fetchone()
            self.assertEqual(self.writer_result(), 'locked')
            self.read_in_thread(SessionStore(self.home))
            self.assertTrue(connection.in_transaction)
            self.assertEqual(self.writer_result(), 'locked')

    @unittest.skipUnless(sys.platform.startswith('linux'), 'Linux POSIX advisory locks')
    def test_snapshot_copy_does_not_drop_existing_sqlite_lock(self):
        # Force the no-WAL snapshot branch while retaining a real rollback-mode
        # reader, so an external writer detects any accidental process lock loss.
        header = b'0' * 18 + b'\x02\x02'
        original = store_module._copy_database
        seen = []
        def copying(database, target):
            seen.append(self.writer_result())
            original(database, target)
            seen.append(self.writer_result())
        with sqlite3.connect(self.db) as connection:
            connection.execute('BEGIN')
            connection.execute('SELECT value FROM fixture').fetchone()
            with mock.patch.object(store_module, '_read_database_header', return_value=header), \
                 mock.patch.object(store_module, '_copy_database', side_effect=copying):
                self.read_in_thread(SessionStore(self.home))
            self.assertEqual(seen, ['locked', 'locked'])
            self.assertEqual(self.writer_result(), 'locked')

    def start_wal_writer(self):
        script = """import sqlite3,sys
c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE fixture SET value=value+1');c.commit()
print('ready',flush=True);sys.stdin.read();c.close()
"""
        process = subprocess.Popen([sys.executable, '-u', '-c', script, str(self.db)],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   text=True)
        def close_process():
            if process.poll() is None:
                process.stdin.close()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            process.stdout.close()
            process.stderr.close()
        self.addCleanup(close_process)
        self.assertEqual(process.stdout.readline().strip(), 'ready')
        self.assertTrue(Path(str(self.db) + '-wal').exists())
        return close_process

    def test_wal_appearing_before_during_or_after_copy_is_rejected(self):
        for stage in ('before', 'during', 'after'):
            with self.subTest(stage=stage):
                with sqlite3.connect(self.db) as connection:
                    self.assertEqual(connection.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
                # Context-manager exit does not close a sqlite3 connection.
                connection.close()
                wal = Path(str(self.db) + '-wal')
                self.assertFalse(wal.exists())
                header = store_module._read_database_header
                copy = store_module._copy_database
                stop_writer = None
                def header_hook(path):
                    nonlocal stop_writer
                    value = header(path)
                    if stage == 'before':
                        stop_writer = self.start_wal_writer()
                    return value
                def copy_hook(source, target):
                    nonlocal stop_writer
                    if stage == 'during':
                        # Pause a real child-process copy halfway, then make a
                        # separate SQLite writer create the WAL before it ends.
                        script = """import os,sys
with open(sys.argv[1], 'rb') as src, open(sys.argv[2], 'wb') as dst:
    first = src.read(max(1, os.path.getsize(sys.argv[1]) // 2))
    dst.write(first);dst.flush();print('half', flush=True)
    sys.stdin.readline();dst.write(src.read())
"""
                        child = subprocess.Popen([sys.executable, '-u', '-c', script,
                                                  str(source), str(target)],
                                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                                 stderr=subprocess.PIPE, text=True)
                        try:
                            self.assertEqual(child.stdout.readline().strip(), 'half')
                            stop_writer = self.start_wal_writer()
                            child.communicate('continue\n', timeout=5)
                            self.assertEqual(child.returncode, 0)
                        finally:
                            if child.poll() is None:
                                child.kill()
                                child.communicate(timeout=5)
                    else:
                        copy(source, target)
                    if stage == 'after':
                        stop_writer = self.start_wal_writer()
                with mock.patch.object(store_module, '_read_database_header', side_effect=header_hook), \
                     mock.patch.object(store_module, '_copy_database', side_effect=copy_hook):
                    with self.assertRaises(StoreUnavailable):
                        with SessionStore(self.home)._connect():
                            self.fail('a snapshot was accepted after WAL appeared')
                self.assertIsNotNone(stop_writer)
                stop_writer()

    @unittest.skipUnless(sys.platform.startswith('linux'), 'Linux child-process helpers')
    def test_missing_helper_and_timeout_fail_closed(self):
        for error in (FileNotFoundError('missing synthetic tool'),
                      subprocess.TimeoutExpired('synthetic tool', 30)):
            with self.subTest(error=type(error).__name__):
                with mock.patch.object(store_module.subprocess, 'run', side_effect=error):
                    with self.assertRaises(StoreUnavailable):
                        with SessionStore(self.home)._connect():
                            self.fail('helper failure must not fall back to a raw open')
        # Failure must not prevent a later independent attempt.
        self.read_in_thread(SessionStore(self.home))

    @unittest.skipUnless(sys.platform.startswith('linux'), 'Linux child-process helpers')
    def test_missing_copy_command_and_copy_timeout_fail_closed(self):
        connection = sqlite3.connect(self.db)
        self.assertEqual(connection.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
        connection.close()
        real_run = subprocess.run
        for error in (FileNotFoundError('missing synthetic cp'),
                      subprocess.TimeoutExpired('synthetic cp', 30)):
            with self.subTest(error=type(error).__name__):
                def run(args, **kwargs):
                    if args[0] == '/bin/cp':
                        raise error
                    return real_run(args, **kwargs)
                with mock.patch.object(store_module.subprocess, 'run', side_effect=run):
                    with self.assertRaises(StoreUnavailable):
                        with SessionStore(self.home)._connect():
                            self.fail('failed copy must not be returned')
        with SessionStore(self.home)._connect() as snapshot:
            self.assertEqual(snapshot.execute('SELECT value FROM fixture').fetchone()[0], 0)

    def test_no_wal_snapshot_reads_without_touching_original(self):
        connection = sqlite3.connect(self.db)
        self.assertEqual(connection.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
        connection.close()
        wal = Path(str(self.db) + '-wal')
        self.assertFalse(wal.exists())
        with SessionStore(self.home)._connect() as snapshot:
            self.assertEqual(snapshot.execute('SELECT value FROM fixture').fetchone()[0], 0)
            self.assertFalse(wal.exists())
        self.assertFalse(wal.exists())

    def test_existing_wal_skips_header_helper_and_reads_latest(self):
        writer = sqlite3.connect(self.db)
        try:
            self.assertEqual(writer.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
            writer.execute('UPDATE fixture SET value=7')
            writer.commit()
            with mock.patch.object(store_module, '_read_database_header', side_effect=AssertionError('unexpected probe')):
                with SessionStore(self.home)._connect() as reader:
                    self.assertEqual(reader.execute('SELECT value FROM fixture').fetchone()[0], 7)
        finally:
            writer.close()

    def test_copy_failure_cleans_snapshot_and_fails_closed(self):
        connection = sqlite3.connect(self.db)
        self.assertEqual(connection.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
        connection.close()
        targets = []
        def fail(source, target):
            targets.append(target)
            target.write_bytes(b'synthetic partial copy')
            raise OSError('synthetic copy failure')
        with mock.patch.object(store_module, '_copy_database', side_effect=fail):
            with self.assertRaises(StoreUnavailable):
                with SessionStore(self.home)._connect():
                    self.fail('partial snapshot must not be returned')
        self.assertEqual(len(targets), 1)
        self.assertFalse(targets[0].exists())
        with SessionStore(self.home)._connect() as snapshot:
            self.assertEqual(snapshot.execute('SELECT value FROM fixture').fetchone()[0], 0)

    def test_exception_releases_connection_and_other_database_can_run(self):
        other = Path(self.temp.name) / 'two'
        other.mkdir()
        with sqlite3.connect(other / 'state_5.sqlite') as connection:
            connection.execute('CREATE TABLE fixture (value INTEGER)')
            connection.execute('INSERT INTO fixture VALUES (0)')
        with self.assertRaisesRegex(RuntimeError, 'synthetic'):
            with SessionStore(self.home)._connect() as connection:
                connection.execute('BEGIN')
                connection.execute('SELECT value FROM fixture').fetchone()
                self.read_in_thread(SessionStore(other))
                raise RuntimeError('synthetic')
        self.assertEqual(self.writer_result(), 'committed')


if __name__ == '__main__':
    unittest.main()
