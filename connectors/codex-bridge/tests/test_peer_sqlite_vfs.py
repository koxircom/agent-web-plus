"""Focused checks for the restricted, named peer SQLite VFS."""
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock

from bridge.clients.codex import peer_sqlite_vfs as peer


class PeerSqliteVfsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='awp-peer-vfs-', dir='/home/koxir/Work/tmp')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)

    def test_invalid_paths_are_rejected_before_loading(self):
        with mock.patch.object(peer, '_register') as register:
            for value in (Path('/etc/passwd'), Path('/proc/self/fd') / str(self.fd) / '..' / 'outside'):
                with self.assertRaises(peer.PeerVfsUnavailable):
                    peer.readonly_uri(value, self.fd)
            register.assert_not_called()

    def test_closed_or_non_directory_fd_is_rejected(self):
        file = self.root / 'ordinary-file'
        file.write_text('fixture', encoding='utf-8')
        fd = os.open(file, os.O_RDONLY)
        try:
            with self.assertRaises(peer.PeerVfsUnavailable):
                peer.readonly_uri(Path('/proc/self/fd') / str(fd) / 'state.sqlite', fd)
        finally:
            os.close(fd)
        with self.assertRaises(peer.PeerVfsUnavailable):
            peer.readonly_uri(Path('/proc/self/fd') / str(fd) / 'state.sqlite', fd)

    def test_missing_library_and_other_platform_fail_closed(self):
        with mock.patch.object(peer, '_REGISTERED_PID', None), mock.patch.object(peer, '_LIBRARY', self.root / 'missing.so'):
            with self.assertRaises(peer.PeerVfsUnavailable):
                peer._register()
        with mock.patch.object(peer.sys, 'platform', 'darwin'):
            with self.assertRaises(peer.PeerVfsUnavailable):
                peer._register()

    def test_native_vfs_preserves_path_and_read_only_access(self):
        library = Path(os.environ.get('AWP_PEER_VFS_TEST_LIBRARY', str(peer._LIBRARY)))
        if not library.is_file():
            self.skipTest('build the peer VFS and set AWP_PEER_VFS_TEST_LIBRARY')
        database = self.root / 'space ? #.sqlite'
        with closing(sqlite3.connect(database)) as connection:
            connection.execute('create table fixture (value integer)')
            connection.execute('insert into fixture values (7)')
            connection.commit()
        view = Path('/proc/self/fd') / str(self.fd) / database.name
        with mock.patch.object(peer, '_LIBRARY', library):
            uri = peer.readonly_uri(view, self.fd)
            with closing(sqlite3.connect(uri, uri=True)) as connection:
                self.assertEqual(connection.execute('select value from fixture').fetchone()[0], 7)
                self.assertEqual(connection.execute('pragma database_list').fetchone()[2], str(view))
                with self.assertRaises(sqlite3.OperationalError) as error:
                    connection.execute('insert into fixture values (8)')
                self.assertEqual(error.exception.sqlite_errorname, 'SQLITE_READONLY')
            # The VFS must reject a writable main database even if an internal
            # caller constructs a URI without using readonly_uri().
            with self.assertRaises(sqlite3.OperationalError) as error:
                sqlite3.connect(view.as_uri() + '?mode=rw&vfs=awp-peer-v1', uri=True)
            self.assertEqual(error.exception.sqlite_errorname, 'SQLITE_READONLY')
        # Registering the named VFS does not change SQLite's default VFS.
        with closing(sqlite3.connect(':memory:')) as connection:
            self.assertEqual(connection.execute('select 1').fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
