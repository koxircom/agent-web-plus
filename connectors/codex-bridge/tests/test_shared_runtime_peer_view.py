"""Security tests for the shared runtime's pinned peer-root database view."""
import os
import socket
import stat
import struct
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bridge.clients.codex.shared_runtime import SharedRuntime, _Connection
from bridge.features.sessions.store import StoreUnavailable


_TEST_TMP_ROOT = Path('/home/koxir/Work/tmp')


@unittest.skipUnless(sys.platform.startswith('linux') and hasattr(socket, 'SO_PEERCRED'),
                     'peer-root views require Linux SO_PEERCRED')
class SharedRuntimePeerViewTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(
            prefix='shared-runtime-peer-view-', dir=str(_TEST_TMP_ROOT))
        self.home = Path(self.folder.name)
        (self.home / 'fixture.db').write_text('synthetic database fixture', encoding='utf-8')

        self.runtime = SharedRuntime(str(self.home / 'unused.sock'), lambda _event: None,
                                     home=self.home)
        self.client_socket, self.peer_socket = socket.socketpair(
            socket.AF_UNIX, socket.SOCK_STREAM)
        self.runtime._generation = 1
        self.connection = _Connection(self.runtime, self.client_socket, 1)
        with self.runtime._lock:
            self.runtime._active = self.connection
            self.runtime._last = self.connection

    def tearDown(self):
        try:
            self.peer_socket.close()
        except OSError:
            pass
        if self.connection.reader.ident is not None:
            self.connection.reader.join(timeout=2)
        with self.connection.lock:
            self.connection.alive = False
        try:
            self.client_socket.close()
        except OSError:
            pass
        with self.runtime._lock:
            self.runtime._active = None
        self.folder.cleanup()

    def test_same_user_socketpair_reads_only_configured_home_and_closes_root_fd(self):
        with self.runtime.database_view(self.home) as (view, rootfd):
            self.assertEqual(view, Path('/proc/self/fd') / str(rootfd) /
                             self.home.relative_to('/'))
            self.assertEqual((view / 'fixture.db').read_text(encoding='utf-8'),
                             'synthetic database fixture')
            self.assertTrue(stat.S_ISDIR(os.fstat(rootfd).st_mode))

        with self.assertRaises(OSError):
            os.fstat(rootfd)

    def test_peer_uid_mismatch_is_rejected(self):
        original_getsockopt = socket.socket.getsockopt

        def mismatched_peer_uid(stream, level, option, buflen=0):
            if level == socket.SOL_SOCKET and option == socket.SO_PEERCRED:
                return struct.pack('3i', os.getpid(), os.getuid() + 1, os.getgid())
            return original_getsockopt(stream, level, option, buflen)

        with patch.object(socket.socket, 'getsockopt', mismatched_peer_uid):
            with self.assertRaises(StoreUnavailable):
                with self.runtime.database_view(self.home):
                    self.fail('a peer with a different UID must not get a database view')

    def test_unavailable_proc_peer_entry_is_rejected(self):
        real_open = os.open

        def unavailable_proc(path, flags, mode=0o777, *, dir_fd=None):
            if os.fspath(path).startswith('/proc/'):
                raise FileNotFoundError('synthetic procfs entry unavailable')
            return real_open(path, flags, mode, dir_fd=dir_fd)

        with patch('bridge.clients.codex.shared_runtime.os.open', unavailable_proc):
            with self.assertRaises(StoreUnavailable):
                with self.runtime.database_view(self.home):
                    self.fail('a missing peer process entry must not get a database view')

    def test_peer_disconnect_during_view_is_rejected(self):
        self.client_socket.settimeout(0.25)
        self.connection.reader.start()
        rootfd = None

        with self.assertRaises(StoreUnavailable):
            with self.runtime.database_view(self.home) as (_view, rootfd):
                self.peer_socket.close()
                deadline = time.monotonic() + 2
                while self.connection.alive and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertFalse(self.connection.alive, 'socketpair peer did not disconnect')

        self.assertIsNotNone(rootfd)
        with self.assertRaises(OSError):
            os.fstat(rootfd)

    def test_connection_generation_change_during_view_is_rejected(self):
        rootfd = None

        with self.assertRaises(StoreUnavailable):
            with self.runtime.database_view(self.home) as (_view, rootfd):
                with self.runtime._lock:
                    self.runtime._generation += 1

        self.assertIsNotNone(rootfd)
        with self.assertRaises(OSError):
            os.fstat(rootfd)

    def test_relative_home_is_rejected_without_connecting(self):
        with patch.object(self.runtime, 'start') as start:
            with self.assertRaises(StoreUnavailable):
                with self.runtime.database_view(Path('relative-home')):
                    self.fail('a relative database home must be rejected')
        start.assert_not_called()


if __name__ == '__main__':
    unittest.main()
