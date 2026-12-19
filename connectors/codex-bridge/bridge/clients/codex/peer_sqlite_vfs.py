"""Restricted SQLite VFS for a verified peer's pinned root directory.

This is used only by the shared Linux Codex history connection. The default
SQLite VFS is never replaced, and application requests cannot select a VFS or
an arbitrary path through this module.
"""
import os
import sqlite3
import stat
import sys
import threading
from pathlib import Path


class PeerVfsUnavailable(RuntimeError):
    pass


_LIBRARY = Path(__file__).resolve().parents[3] / 'native' / 'awp_peer_vfs.so'
_LOCK = threading.Lock()
_REGISTERED_PID = None


def _register():
    global _REGISTERED_PID
    if not sys.platform.startswith('linux'):
        raise PeerVfsUnavailable('共享数据库视图仅支持 Linux')
    with _LOCK:
        if _REGISTERED_PID == os.getpid():
            return
        connection = None
        try:
            info = _LIBRARY.lstat()
            if not stat.S_ISREG(info.st_mode):
                raise PeerVfsUnavailable('共享数据库组件不可用')
            connection = sqlite3.connect(':memory:')
            connection.enable_load_extension(True)
            try:
                connection.load_extension(str(_LIBRARY))
            finally:
                connection.enable_load_extension(False)
            _REGISTERED_PID = os.getpid()
        except (OSError, sqlite3.Error, AttributeError) as exc:
            raise PeerVfsUnavailable('共享数据库组件不可用或版本不兼容') from exc
        finally:
            if connection is not None:
                connection.close()


def readonly_uri(database, root_fd):
    """Return an SQLite URI only for a path rooted at the supplied open fd."""
    if not isinstance(root_fd, int) or root_fd < 0:
        raise PeerVfsUnavailable('共享数据库目录未固定')
    try:
        if not stat.S_ISDIR(os.fstat(root_fd).st_mode):
            raise PeerVfsUnavailable('共享数据库目录无效')
    except OSError as exc:
        raise PeerVfsUnavailable('共享数据库目录已失效') from exc
    path = Path(database)
    root = Path('/proc/self/fd') / str(root_fd)
    try:
        relative = path.relative_to(root)
    except ValueError as exc:
        raise PeerVfsUnavailable('共享数据库路径无效') from exc
    if not relative.parts or any(part in ('.', '..') for part in relative.parts):
        raise PeerVfsUnavailable('共享数据库路径无效')
    _register()
    return path.as_uri() + '?mode=ro&vfs=awp-peer-v1'
