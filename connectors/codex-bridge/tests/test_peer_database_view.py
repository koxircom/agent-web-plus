"""Regressions for reading Codex SQLite databases through a peer mount view."""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import unquote, urlsplit
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.features.sessions import store as store_module
from bridge.features.sessions.store import SessionStore, StoreUnavailable
from bridge.clients.codex import peer_sqlite_vfs


SYNTHETIC_ROOT = Path('/home/koxir/Work/tmp')


class PeerDatabaseViewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        library = Path(os.environ.get('AWP_PEER_VFS_TEST_LIBRARY', str(peer_sqlite_vfs._LIBRARY)))
        if not library.is_file():
            raise unittest.SkipTest('build the peer VFS and set AWP_PEER_VFS_TEST_LIBRARY')
        cls.library_patch = mock.patch.object(peer_sqlite_vfs, '_LIBRARY', library)
        cls.library_patch.start()
        peer_sqlite_vfs._register()

    @classmethod
    def tearDownClass(cls):
        cls.library_patch.stop()

    def setUp(self):
        SYNTHETIC_ROOT.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='awp-peer-database-view-', dir=SYNTHETIC_ROOT)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.home = self.root / 'codex-home'
        self.view_home = self.root / 'peer-view'
        self.home.mkdir()
        self.view_home.mkdir()

    def make_database(self, home, name='state_5.sqlite', value=1, wal=False):
        path = home / name
        connection = sqlite3.connect(path)
        try:
            if wal:
                self.assertEqual(connection.execute('PRAGMA journal_mode=WAL').fetchone()[0], 'wal')
            connection.execute('CREATE TABLE fixture (value INTEGER NOT NULL)')
            connection.execute('INSERT INTO fixture VALUES (?)', (value,))
            connection.commit()
        finally:
            connection.close()
        return path

    def peer_alias(self):
        """Expose the same directory and its WAL sidecars through another path."""
        self.view_home.rmdir()
        self.view_home.symlink_to(self.home, target_is_directory=True)

    def view_manager(self, *, on_enter=None, on_exit=None):
        @contextmanager
        def provide_view():
            if on_enter:
                on_enter()
            fd = os.open(self.view_home, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
            try:
                yield Path('/proc/self/fd') / str(fd), fd
            finally:
                os.close(fd)
                if on_exit:
                    on_exit()
        return provide_view

    @staticmethod
    def sqlite_path(uri):
        return Path(unquote(urlsplit(uri).path))

    def test_matching_view_opens_latest_database_from_view_and_reads_live_wal(self):
        self.peer_alias()
        self.make_database(self.home, 'state_1.sqlite', value=11)
        latest = self.make_database(self.home, 'state_9.sqlite', value=90, wal=True)
        older = self.home / 'state_1.sqlite'
        os.utime(older, ns=(1_000_000_000, 1_000_000_000))
        os.utime(latest, ns=(2_000_000_000, 2_000_000_000))
        writer = sqlite3.connect(latest)
        try:
            writer.execute('UPDATE fixture SET value=91')
            writer.commit()
            self.assertTrue(Path(str(latest) + '-wal').exists(), 'fixture must retain a live WAL')

            store = SessionStore(self.home, database_view=self.view_manager())
            opened = []
            real_connect = sqlite3.connect

            def recording_connect(database, *args, **kwargs):
                opened.append(self.sqlite_path(database))
                return real_connect(database, *args, **kwargs)

            with mock.patch.object(store_module.sqlite3, 'connect', side_effect=recording_connect):
                with store._connect() as connection:
                    self.assertEqual(connection.execute('SELECT value FROM fixture').fetchone()[0], 91)

            self.assertEqual(len(opened), 1)
            self.assertTrue(str(opened[0]).startswith('/proc/self/fd/'))
            self.assertEqual(opened[0].name, 'state_9.sqlite')
            self.assertNotEqual(opened[0], self.home / 'state_9.sqlite')
        finally:
            writer.close()

    def test_different_main_database_identity_is_rejected_before_open(self):
        self.make_database(self.home, value=10)
        self.make_database(self.view_home, value=20)
        source = self.home / 'state_5.sqlite'
        viewed = self.view_home / 'state_5.sqlite'
        self.assertNotEqual((source.stat().st_dev, source.stat().st_ino),
                            (viewed.stat().st_dev, viewed.stat().st_ino))

        opened = []
        real_connect = sqlite3.connect

        def recording_connect(database, *args, **kwargs):
            opened.append(self.sqlite_path(database))
            return real_connect(database, *args, **kwargs)

        store = SessionStore(self.home, database_view=self.view_manager())
        with mock.patch.object(store_module.sqlite3, 'connect', side_effect=recording_connect):
            with self.assertRaises(StoreUnavailable):
                with store._connect():
                    self.fail('a different peer database identity must not be read')
        self.assertEqual(opened, [], 'identity mismatch must be rejected before SQLite opens either path')

    def test_view_enter_failure_fails_closed_without_opening_original_database(self):
        self.make_database(self.home)
        attempted = []

        def fail_enter():
            raise OSError('synthetic peer view unavailable')

        store = SessionStore(self.home, database_view=self.view_manager(on_enter=fail_enter))
        real_connect = sqlite3.connect

        def recording_connect(database, *args, **kwargs):
            attempted.append(self.sqlite_path(database))
            return real_connect(database, *args, **kwargs)

        with mock.patch.object(store_module.sqlite3, 'connect', side_effect=recording_connect):
            with self.assertRaises(StoreUnavailable):
                with store._connect():
                    self.fail('failed view entry must not fall back to the original mount')
        self.assertEqual(attempted, [])

    def test_missing_view_database_fails_closed_without_falling_back(self):
        self.make_database(self.home, value=10)
        store = SessionStore(self.home, database_view=self.view_manager())
        attempted = []
        real_connect = sqlite3.connect

        def recording_connect(database, *args, **kwargs):
            attempted.append(self.sqlite_path(database))
            return real_connect(database, *args, **kwargs)

        with mock.patch.object(store_module.sqlite3, 'connect', side_effect=recording_connect):
            with self.assertRaises(StoreUnavailable):
                with store._connect():
                    self.fail('a missing peer copy must not fall back to the source database')
        self.assertEqual(attempted, [])

    def test_view_exit_failure_fails_closed_after_read_and_does_not_retry_original(self):
        self.peer_alias()
        self.make_database(self.home, value=30)
        exits = []

        def fail_exit():
            exits.append(True)
            raise OSError('synthetic peer view teardown failure')

        store = SessionStore(self.home, database_view=self.view_manager(on_exit=fail_exit))
        opened = []
        real_connect = sqlite3.connect

        def recording_connect(database, *args, **kwargs):
            opened.append(self.sqlite_path(database))
            return real_connect(database, *args, **kwargs)

        with mock.patch.object(store_module.sqlite3, 'connect', side_effect=recording_connect):
            with self.assertRaises(StoreUnavailable):
                with store._connect() as connection:
                    self.assertEqual(connection.execute('SELECT value FROM fixture').fetchone()[0], 30)
        self.assertEqual(exits, [True])
        self.assertEqual(len(opened), 1)
        self.assertTrue(str(opened[0]).startswith('/proc/self/fd/'))
        self.assertEqual(opened[0].name, 'state_5.sqlite')

    @unittest.skipUnless(os.name == 'posix' and hasattr(subprocess, 'run'),
                         'requires POSIX descriptor inheritance')
    def test_no_wal_header_probe_inherits_view_fd_and_keeps_it_open(self):
        self.peer_alias()
        database = self.make_database(self.home, wal=True)
        self.assertFalse(Path(str(database) + '-wal').exists())
        active_fds = []

        @contextmanager
        def view_with_observable_fd():
            fd = os.open(self.view_home, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
            active_fds.append(fd)
            try:
                yield Path('/proc/self/fd') / str(fd), fd
            finally:
                os.close(fd)

        real_run = subprocess.run
        child_checks = []

        def checked_run(args, *positional, **kwargs):
            if args and args[0] in ('/bin/dd', '/bin/cp'):
                fd = active_fds[-1]
                os.fstat(fd)
                inherited = tuple(kwargs.get('pass_fds', ()))
                self.assertIn(fd, inherited, 'peer-view helper must inherit the peer-view descriptor')
                if args[0] == '/bin/dd':
                    self.assertIn('if=' + str(Path('/proc/self/fd') / str(fd) / 'state_5.sqlite'), args)
                else:
                    self.assertEqual(args[1], str(Path('/proc/self/fd') / str(fd) / 'state_5.sqlite'))
                    self.assertTrue(Path(args[2]).parent.is_relative_to(self.root))
                probe = real_run(
                    [sys.executable, '-c', 'import os,sys; os.fstat(int(sys.argv[1]))', str(fd)],
                    pass_fds=inherited, capture_output=True, timeout=5)
                self.assertEqual(probe.returncode, 0, probe.stderr)
                child_checks.append(fd)
                result = real_run(args, *positional, **kwargs)
                os.fstat(fd)
                return result
            return real_run(args, *positional, **kwargs)

        store = SessionStore(self.home, database_view=view_with_observable_fd)
        opened = []
        real_connect = sqlite3.connect

        def checked_connect(database, *args, **kwargs):
            fd = active_fds[-1]
            os.fstat(fd)
            opened.append(self.sqlite_path(database))
            result = real_connect(database, *args, **kwargs)
            os.fstat(fd)
            return result

        real_temporary_directory = tempfile.TemporaryDirectory

        def fixture_temporary_directory(*args, **kwargs):
            kwargs.setdefault('dir', self.root)
            return real_temporary_directory(*args, **kwargs)

        with mock.patch.object(store_module.subprocess, 'run', side_effect=checked_run), \
             mock.patch.object(store_module.sqlite3, 'connect', side_effect=checked_connect), \
             mock.patch.object(store_module.tempfile, 'TemporaryDirectory', side_effect=fixture_temporary_directory):
            with store._connect() as connection:
                self.assertEqual(connection.execute('SELECT value FROM fixture').fetchone()[0], 1)
                os.fstat(active_fds[-1])

        self.assertEqual(child_checks, active_fds * 2)
        self.assertEqual(len(opened), 1)
        self.assertNotEqual(opened[0], self.home / 'state_5.sqlite')
        with self.assertRaises(OSError):
            os.fstat(active_fds[-1])

    def test_without_database_view_preserves_direct_mount_behavior(self):
        database = self.make_database(self.home, value=44)
        opened = []
        real_connect = sqlite3.connect

        def recording_connect(database_arg, *args, **kwargs):
            opened.append(self.sqlite_path(database_arg))
            return real_connect(database_arg, *args, **kwargs)

        with mock.patch.object(store_module.sqlite3, 'connect', side_effect=recording_connect):
            with SessionStore(self.home)._connect() as connection:
                self.assertEqual(connection.execute('SELECT value FROM fixture').fetchone()[0], 44)
        self.assertEqual(opened, [database])


if __name__ == '__main__':
    unittest.main()
