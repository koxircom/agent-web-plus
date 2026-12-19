"""Private, immutable uploads scoped to a host and an existing chat."""
import hashlib
import json
import os
import re
import shutil
import stat
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

try:
    import fcntl
except ImportError:  # Shared-root mode fails closed; legacy local mode remains available.
    fcntl = None

MAX_FILE = 20 * 1024 * 1024
MAX_FILES = 10
MAX_TOTAL = 100 * 1024 * 1024
MAX_METADATA_BYTES = 1024 * 1024
QUOTA_LOCK_NAME = '.awp-upload-quota.lock'


def file_name(value):
    if not isinstance(value, str) or not value or len(value.encode('utf-8')) > 200 or value in ('.', '..') or re.search(r'[\\/\x00-\x1f\x7f]', value):
        raise ValueError('文件名无效')
    return value


def image_type(data):
    if data.startswith(b'\x89PNG\r\n\x1a\n'): return 'image/png'
    if data.startswith(b'\xff\xd8\xff'): return 'image/jpeg'
    if data.startswith((b'GIF87a', b'GIF89a')): return 'image/gif'
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP': return 'image/webp'
    return None


def _stored_suffix(name, mime=None):
    known = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp'}
    if mime in known:
        return known[mime]
    suffix = Path(name).suffix.lower()
    return suffix if re.fullmatch(r'\.[a-z0-9]{1,16}', suffix) else '.bin'


def _internal_dir(folder, root):
    upload_dir = folder.resolve()
    upload_dir.relative_to(Path(root).resolve())
    directory = folder / 'internal'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory.resolve().relative_to(Path(root).resolve())
    return directory


class Uploads:
    def __init__(self, directory, remote=None, shared_root=None, protected_roots=(), shared_max_bytes=None):
        self.root = Path(directory)/'uploads'
        self.remote = remote
        self.shared_root = self._shared_root(shared_root) if shared_root is not None else None
        if self.shared_root is not None and remote is not None:
            raise ValueError('共享附件目录不能与远程上传目标同时配置')
        if self.shared_root is not None:
            if (not isinstance(shared_max_bytes, int) or isinstance(shared_max_bytes, bool)
                    or not 0 < shared_max_bytes <= (1 << 63) - 1 or fcntl is None):
                raise ValueError('共享附件目录必须设置受支持的正整数容量上限')
            if not isinstance(protected_roots, (tuple, list)) or not protected_roots:
                raise ValueError('共享附件目录需要明确 Codex Home 边界')
            for protected_root in protected_roots:
                try:
                    home = Path(protected_root).resolve(strict=True)
                except OSError as error:
                    raise ValueError('Codex Home 不可用') from error
                if self.shared_root == home or home.is_relative_to(self.shared_root):
                    raise ValueError('共享附件目录不能指向或包含整个 Codex Home')
            local_root = self.root.resolve(strict=False)
            if (local_root == self.shared_root or local_root.is_relative_to(self.shared_root)
                    or self.shared_root.is_relative_to(local_root)):
                raise ValueError('共享附件目录必须与本地附件目录隔离')
        elif shared_max_bytes is not None:
            raise ValueError('共享附件容量只能与共享附件目录同时配置')
        self.shared_max_bytes = shared_max_bytes
        self.lock = threading.RLock()

    @staticmethod
    def _shared_root(value):
        if not isinstance(value, (str, os.PathLike)):
            raise ValueError('共享附件目录配置无效')
        path = Path(value)
        if (not path.is_absolute() or not hasattr(os, 'O_NOFOLLOW') or not hasattr(os, 'O_DIRECTORY')
                or not hasattr(os, 'getuid') or os.open not in os.supports_dir_fd
                or os.listdir not in os.supports_fd):
            raise ValueError('共享附件目录必须是支持安全文件操作的绝对路径')
        descriptor = None
        try:
            resolved = path.resolve(strict=True)
            descriptor = Uploads._open_absolute_directory(path)
            details = os.fstat(descriptor)
        except OSError as error:
            raise ValueError('共享附件目录不可用') from error
        finally:
            if descriptor is not None:
                os.close(descriptor)
        if (resolved != path or not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid()
                or stat.S_IMODE(details.st_mode) != 0o700):
            raise ValueError('共享附件目录必须由当前服务用户独占并设为 0700')
        return resolved

    @staticmethod
    def _directory_flags():
        return os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0)

    @staticmethod
    def _open_absolute_directory(path):
        """Open an absolute directory without following any path component."""
        path = Path(path)
        if not path.is_absolute() or any(part in ('.', '..') for part in path.parts[1:]):
            raise ValueError('共享附件路径无效')
        current = os.open('/', Uploads._directory_flags())
        try:
            for component in path.parts[1:]:
                following = os.open(component, Uploads._directory_flags(), dir_fd=current)
                os.close(current)
                current = following
            return current
        except BaseException:
            os.close(current)
            raise

    @staticmethod
    def _same_directory(first, second):
        left, right = os.fstat(first), os.fstat(second)
        return (left.st_dev, left.st_ino) == (right.st_dev, right.st_ino)

    def _validate_shared_root_fd(self, descriptor):
        details = os.fstat(descriptor)
        if (not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid()
                or stat.S_IMODE(details.st_mode) != 0o700):
            raise ValueError('共享附件根目录权限已变化')

    @contextmanager
    def _shared_capacity_lock(self):
        if self.shared_root is None or self.shared_max_bytes is None or fcntl is None:
            raise ValueError('共享附件容量门禁不可用')
        root_fd = self._open_absolute_directory(self.shared_root)
        lock_fd = None
        try:
            self._validate_shared_root_fd(root_fd)
            flags = (os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
                     | getattr(os, 'O_CLOEXEC', 0))
            try:
                lock_fd = os.open(QUOTA_LOCK_NAME, flags | os.O_EXCL, 0o600, dir_fd=root_fd)
                created = True
            except FileExistsError:
                lock_fd = os.open(QUOTA_LOCK_NAME, flags, dir_fd=root_fd)
                created = False
            details = os.fstat(lock_fd)
            if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
                    or details.st_nlink != 1 or details.st_size != 0):
                raise ValueError('共享附件容量锁文件无效')
            if created:
                os.fchmod(lock_fd, 0o600)
                details = os.fstat(lock_fd)
            if stat.S_IMODE(details.st_mode) != 0o600:
                raise ValueError('共享附件容量锁文件权限无效')
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
            self._verify_quota_lock(root_fd, lock_fd)
            yield root_fd
            self._verify_quota_lock(root_fd, lock_fd)
        except OSError as error:
            raise ValueError('共享附件容量锁不可用') from error
        finally:
            if lock_fd is not None:
                try:
                    fcntl.flock(lock_fd, fcntl.LOCK_UN)
                finally:
                    os.close(lock_fd)
            os.close(root_fd)

    @staticmethod
    def _verify_quota_lock(root_fd, lock_fd):
        descriptor = os.fstat(lock_fd)
        try:
            named = os.stat(QUOTA_LOCK_NAME, dir_fd=root_fd, follow_symlinks=False)
        except OSError as error:
            raise ValueError('共享附件容量锁身份已变化') from error
        if ((descriptor.st_dev, descriptor.st_ino) != (named.st_dev, named.st_ino)
                or not stat.S_ISREG(named.st_mode) or named.st_uid != os.getuid()
                or named.st_nlink != 1 or named.st_size != 0
                or stat.S_IMODE(named.st_mode) != 0o600):
            raise ValueError('共享附件容量锁身份已变化')

    def _tree_usage(self, root_fd, skip_quota_lock=False, allow_readable_directories=False):
        seen = set()

        def scan(directory_fd, root=False):
            before = os.fstat(directory_fd)
            total = 0
            for name in os.listdir(directory_fd):
                if root and skip_quota_lock and name == QUOTA_LOCK_NAME:
                    continue
                details = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
                if stat.S_ISDIR(details.st_mode):
                    directory_mode = stat.S_IMODE(details.st_mode)
                    if (details.st_uid != os.getuid() or directory_mode & 0o022
                            or (not allow_readable_directories and directory_mode != 0o700)):
                        raise ValueError('共享附件容量目录权限无效')
                    child_fd = os.open(name, self._directory_flags(), dir_fd=directory_fd)
                    try:
                        opened = os.fstat(child_fd)
                        if (opened.st_dev, opened.st_ino) != (details.st_dev, details.st_ino):
                            raise ValueError('共享附件容量目录身份已变化')
                        total += scan(child_fd)
                    finally:
                        os.close(child_fd)
                    current = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
                    if (current.st_dev, current.st_ino) != (details.st_dev, details.st_ino):
                        raise ValueError('共享附件容量目录身份已变化')
                elif stat.S_ISREG(details.st_mode):
                    descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                                          | getattr(os, 'O_CLOEXEC', 0), dir_fd=directory_fd)
                    try:
                        opened = os.fstat(descriptor)
                        if ((opened.st_dev, opened.st_ino) != (details.st_dev, details.st_ino)
                                or opened.st_uid != os.getuid() or stat.S_IMODE(opened.st_mode) != 0o600):
                            raise ValueError('共享附件容量文件身份或权限无效')
                        identity = (opened.st_dev, opened.st_ino)
                        size, modified, changed = opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns
                        after = os.fstat(descriptor)
                        current = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
                        stable = (size, modified, changed) == (after.st_size, after.st_mtime_ns, after.st_ctime_ns)
                        named = (current.st_dev, current.st_ino) == identity
                        if not stable or not named:
                            raise ValueError('共享附件容量文件读取期间发生变化')
                        if identity not in seen:
                            seen.add(identity)
                            total += size
                    finally:
                        os.close(descriptor)
                else:
                    raise ValueError('共享附件容量目录含非普通文件')
            after_directory = os.fstat(directory_fd)
            if ((before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns)
                    != (after_directory.st_dev, after_directory.st_ino,
                        after_directory.st_mtime_ns, after_directory.st_ctime_ns)):
                raise ValueError('共享附件容量扫描期间目录发生变化')
            return total

        try:
            return scan(root_fd, root=True)
        except OSError as error:
            raise ValueError('附件容量扫描失败') from error

    def _shared_usage(self, root_fd):
        return self._tree_usage(root_fd, skip_quota_lock=True)

    def _local_usage(self):
        parent_fd = self._open_absolute_directory(self.root.parent)
        try:
            try:
                root_fd = os.open(self.root.name, self._directory_flags(), dir_fd=parent_fd)
            except FileNotFoundError:
                return 0
            try:
                details = os.fstat(root_fd)
                if (details.st_uid != os.getuid() or not stat.S_ISDIR(details.st_mode)
                        or stat.S_IMODE(details.st_mode) & 0o022):
                    raise ValueError('本地附件根目录权限无效')
                return self._tree_usage(root_fd, allow_readable_directories=True)
            finally:
                os.close(root_fd)
        finally:
            os.close(parent_fd)

    def _check_capacity(self, shared_root_fd, local_additional=0, shared_additional=0):
        if not local_additional and not shared_additional:
            return
        used = self._local_usage() + self._shared_usage(shared_root_fd)
        if used + local_additional + shared_additional > self.shared_max_bytes:
            raise ValueError('本地与共享附件总容量已满')

    @staticmethod
    def _open_child_directory(parent_fd, name, create):
        created = False
        if create:
            try:
                os.mkdir(name, mode=0o700, dir_fd=parent_fd)
                created = True
            except FileExistsError:
                pass
        created_details = os.stat(name, dir_fd=parent_fd, follow_symlinks=False) if created else None
        descriptor = os.open(name, Uploads._directory_flags(), dir_fd=parent_fd)
        try:
            details = os.fstat(descriptor)
            if (not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid()
                    or (created_details is not None
                        and (created_details.st_dev, created_details.st_ino) != (details.st_dev, details.st_ino))):
                raise ValueError('附件目录身份无效')
            if created:
                os.fchmod(descriptor, 0o700)
                details = os.fstat(descriptor)
            directory_mode = stat.S_IMODE(details.st_mode)
            if ((created and directory_mode != 0o700) or (not created and directory_mode & 0o022)):
                raise ValueError('附件目录权限无效')
            return descriptor
        except BaseException:
            os.close(descriptor)
            raise

    @contextmanager
    def _local_directory(self, thread=None, identifier=None, internal=False, create=False):
        if thread is not None:
            thread = str(uuid.UUID(thread))
        if identifier is not None:
            identifier = str(uuid.UUID(identifier))
        if internal and identifier is None:
            raise ValueError('附件 internal 目录需要附件标识')
        descriptors, names, verified_file = [], [], []
        try:
            descriptors.append(self._open_absolute_directory(self.root.parent))
            names.append(self.root.name)
            descriptors.append(self._open_child_directory(descriptors[-1], self.root.name, create))
            current_path = self.root
            components = ([thread] if thread is not None else [])
            if identifier is not None:
                components.append(identifier)
            if internal:
                components.append('internal')
            for component in components:
                names.append(component)
                descriptors.append(self._open_child_directory(descriptors[-1], component, create))
                current_path = current_path / component
            yield descriptors[-1], current_path, verified_file, descriptors
            current = self._open_absolute_directory(self.root.parent)
            try:
                if not self._same_directory(current, descriptors[0]):
                    raise ValueError('本地附件根目录身份已变化')
                for index, name in enumerate(names, start=1):
                    following = os.open(name, self._directory_flags(), dir_fd=current)
                    try:
                        if not self._same_directory(following, descriptors[index]):
                            raise ValueError('本地附件目录身份已变化')
                    except BaseException:
                        os.close(following)
                        raise
                    os.close(current)
                    current = following
                for name, identity in verified_file:
                    named = os.stat(name, dir_fd=current, follow_symlinks=False)
                    if ((named.st_dev, named.st_ino) != identity or not stat.S_ISREG(named.st_mode)
                            or named.st_uid != os.getuid() or stat.S_IMODE(named.st_mode) != 0o600):
                        raise ValueError('本地附件目标在读回后发生变化')
            finally:
                os.close(current)
        except OSError as error:
            raise ValueError('本地附件路径无效') from error
        finally:
            for descriptor in reversed(descriptors):
                os.close(descriptor)

    @staticmethod
    def _metadata_bytes(row):
        data = json.dumps(row, ensure_ascii=False).encode('utf-8')
        if len(data) > MAX_METADATA_BYTES:
            raise ValueError('附件元数据过大')
        return data

    def _metadata_exists(self, thread, identifier):
        filename = str(uuid.UUID(identifier)) + '.json'
        with self._local_directory(thread, create=True) as (directory_fd, _, verified_file, _):
            try:
                details = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
            except FileNotFoundError:
                return False
            if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
                    or stat.S_IMODE(details.st_mode) != 0o600):
                raise ValueError('附件元数据权限或类型无效')
            verified_file.append((filename, (details.st_dev, details.st_ino)))
            return True

    def _read_metadata(self, thread, identifier):
        filename = str(uuid.UUID(identifier)) + '.json'
        with self._local_directory(thread, create=False) as (directory_fd, _, verified_file, _):
            try:
                details = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
            except OSError as error:
                raise ValueError('附件已不可用，请重新上传') from error
            if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
                    or stat.S_IMODE(details.st_mode) != 0o600 or details.st_size > MAX_METADATA_BYTES):
                raise ValueError('附件元数据权限或类型无效')
            data, identity = self._read_shared_file(directory_fd, filename, expected_size=details.st_size)
            verified_file.append((filename, identity))
            try:
                row = json.loads(data.decode('utf-8'))
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise ValueError('附件元数据无效') from error
            return row

    def _write_metadata(self, meta, row, replace):
        thread, identifier = meta.parent.name, meta.stem
        thread = str(uuid.UUID(thread))
        identifier = str(uuid.UUID(identifier))
        if meta != self.root / thread / (identifier + '.json'):
            raise ValueError('附件元数据路径无效')
        data = self._metadata_bytes(row)
        filename = identifier + '.json'
        temporary = '.' + filename + '.' + uuid.uuid4().hex + '.part'
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0)
        with self._local_directory(thread, create=True) as (directory_fd, _, verified_file, _):
            try:
                if replace:
                    current = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
                    if (not stat.S_ISREG(current.st_mode) or current.st_uid != os.getuid()
                            or stat.S_IMODE(current.st_mode) != 0o600):
                        raise ValueError('附件元数据权限或类型无效')
                descriptor = os.open(temporary, flags, 0o600, dir_fd=directory_fd)
                with os.fdopen(descriptor, 'wb') as stream:
                    stream.write(data)
                    stream.flush()
                    os.fchmod(stream.fileno(), 0o600)
                    os.fsync(stream.fileno())
                if replace:
                    os.replace(temporary, filename, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
                else:
                    os.link(temporary, filename, src_dir_fd=directory_fd,
                            dst_dir_fd=directory_fd, follow_symlinks=False)
                    os.unlink(temporary, dir_fd=directory_fd)
                os.fsync(directory_fd)
                final = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
                if (not stat.S_ISREG(final.st_mode) or final.st_uid != os.getuid()
                        or stat.S_IMODE(final.st_mode) != 0o600):
                    raise ValueError('附件元数据保存校验失败')
                verified_file.append((filename, (final.st_dev, final.st_ino)))
            except FileExistsError:
                raise
            except OSError as error:
                raise ValueError('附件元数据保存失败') from error
            finally:
                try:
                    os.unlink(temporary, dir_fd=directory_fd)
                except FileNotFoundError:
                    pass

    @contextmanager
    def _shared_directory(self, thread, identifier, root_fd):
        if self.shared_root is None:
            raise ValueError('未配置共享附件目录')
        components = (str(uuid.UUID(thread)), str(uuid.UUID(identifier)), 'internal')
        descriptors = []
        verified_file = []
        try:
            descriptors.append(os.dup(root_fd))
            root_details = os.fstat(root_fd)
            if (not stat.S_ISDIR(root_details.st_mode) or root_details.st_uid != os.getuid()
                    or stat.S_IMODE(root_details.st_mode) != 0o700):
                raise ValueError('共享附件根目录权限已变化')
            current_path = self.shared_root
            for component in components:
                parent_fd = descriptors[-1]
                created = True
                try:
                    os.mkdir(component, mode=0o700, dir_fd=parent_fd)
                except FileExistsError:
                    created = False
                created_details = None
                if created:
                    created_details = os.stat(component, dir_fd=parent_fd, follow_symlinks=False)
                child_fd = os.open(component, self._directory_flags(), dir_fd=parent_fd)
                descriptors.append(child_fd)
                details = os.fstat(child_fd)
                if (not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid()
                        or (created_details is not None and
                            (created_details.st_dev, created_details.st_ino) != (details.st_dev, details.st_ino))):
                    raise ValueError('共享附件路径身份无效')
                if created:
                    os.fchmod(child_fd, 0o700)
                    details = os.fstat(child_fd)
                if stat.S_IMODE(details.st_mode) != 0o700:
                    raise ValueError('共享附件路径权限无效')
                current_path = current_path / component
            yield descriptors[-1], current_path, verified_file
            self._verify_shared_directory(components, descriptors, verified_file[0] if verified_file else None)
        except OSError as error:
            raise ValueError('共享附件路径无效') from error
        finally:
            for descriptor in reversed(descriptors):
                os.close(descriptor)

    @contextmanager
    def _existing_shared_directory(self, thread, identifier):
        """Open an existing native upload directory without creating anything."""
        if self.shared_root is None:
            raise ValueError('未配置共享附件目录')
        components = (str(uuid.UUID(thread)), str(uuid.UUID(identifier)), 'internal')
        descriptors = []
        verified_file = []
        try:
            descriptors.append(self._open_absolute_directory(self.shared_root))
            self._validate_shared_root_fd(descriptors[0])
            current_path = self.shared_root
            for component in components:
                parent_fd = descriptors[-1]
                try:
                    named = os.stat(component, dir_fd=parent_fd, follow_symlinks=False)
                except OSError as error:
                    raise ValueError('共享附件路径不可用') from error
                if not stat.S_ISDIR(named.st_mode):
                    raise ValueError('共享附件路径类型无效')
                child_fd = os.open(component, self._directory_flags(), dir_fd=parent_fd)
                descriptors.append(child_fd)
                details = os.fstat(child_fd)
                if ((named.st_dev, named.st_ino) != (details.st_dev, details.st_ino)
                        or not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid()
                        or stat.S_IMODE(details.st_mode) != 0o700):
                    raise ValueError('共享附件路径身份或权限无效')
                current_path = current_path / component
            yield descriptors[-1], current_path, verified_file
            self._verify_shared_directory(components, descriptors,
                                          verified_file[0] if verified_file else None)
            for descriptor in descriptors:
                details = os.fstat(descriptor)
                if (not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid()
                        or stat.S_IMODE(details.st_mode) != 0o700):
                    raise ValueError('共享附件目录在读回后发生变化')
        except OSError as error:
            raise ValueError('共享附件路径不可用') from error
        finally:
            for descriptor in reversed(descriptors):
                os.close(descriptor)

    def _verify_shared_directory(self, components, descriptors, expected_file=None):
        """Ensure the opened directory chain is still named beneath shared_root."""
        current = self._open_absolute_directory(self.shared_root)
        try:
            if not self._same_directory(current, descriptors[0]):
                raise ValueError('共享附件根目录身份已变化')
            for index, component in enumerate(components, start=1):
                following = os.open(component, self._directory_flags(), dir_fd=current)
                try:
                    if not self._same_directory(following, descriptors[index]):
                        raise ValueError('共享附件路径身份已变化')
                except BaseException:
                    os.close(following)
                    raise
                os.close(current)
                current = following
            if expected_file is not None:
                name, identity = expected_file
                named = os.stat(name, dir_fd=current, follow_symlinks=False)
                if ((named.st_dev, named.st_ino) != identity or not stat.S_ISREG(named.st_mode)
                        or named.st_uid != os.getuid() or stat.S_IMODE(named.st_mode) != 0o600):
                    raise ValueError('共享附件目标在读回后发生变化')
        except OSError as error:
            raise ValueError('共享附件路径身份已变化') from error
        finally:
            os.close(current)

    @staticmethod
    def _read_shared_file(directory_fd, name, expected_hash=None, expected_size=None):
        try:
            descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                                 | getattr(os, 'O_CLOEXEC', 0), dir_fd=directory_fd)
        except OSError as error:
            raise ValueError('共享附件副本不可用') from error
        try:
            details = os.fstat(descriptor)
            if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
                    or stat.S_IMODE(details.st_mode) != 0o600):
                raise ValueError('共享附件副本权限或类型不符')
            digest = hashlib.sha256()
            data = bytearray()
            while True:
                chunk = os.read(descriptor, 1024 * 1024)
                if not chunk:
                    break
                data.extend(chunk)
                digest.update(chunk)
                if expected_size is not None and len(data) > expected_size:
                    raise ValueError('共享附件大小校验失败')
            after = os.fstat(descriptor)
            if ((details.st_dev, details.st_ino, details.st_size, details.st_mtime_ns, details.st_ctime_ns)
                    != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)):
                raise ValueError('共享附件读取期间发生变化')
            if expected_size is not None and len(data) != expected_size:
                raise ValueError('共享附件大小校验失败')
            if expected_hash is not None and digest.hexdigest() != expected_hash:
                raise ValueError('共享附件 SHA256 校验失败')
            try:
                current = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
            except OSError as error:
                raise ValueError('共享附件副本已变化') from error
            if ((current.st_dev, current.st_ino) != (details.st_dev, details.st_ino)
                    or not stat.S_ISREG(current.st_mode) or current.st_uid != os.getuid()
                    or stat.S_IMODE(current.st_mode) != 0o600):
                raise ValueError('共享附件副本已变化')
            return bytes(data), (details.st_dev, details.st_ino)
        finally:
            os.close(descriptor)

    def _shared_directory_path(self, thread, identifier, name):
        return self.shared_root / str(uuid.UUID(thread)) / str(uuid.UUID(identifier)) / 'internal' / name

    @staticmethod
    def _read_file(path, expected_hash=None, expected_size=None):
        try:
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        except OSError as error:
            raise ValueError('附件副本不可用') from error
        try:
            details = os.fstat(descriptor)
            if not stat.S_ISREG(details.st_mode):
                raise ValueError('附件副本必须是普通文件')
            digest = hashlib.sha256()
            data = bytearray()
            while True:
                chunk = os.read(descriptor, 1024 * 1024)
                if not chunk:
                    break
                data.extend(chunk)
                digest.update(chunk)
                if expected_size is not None and len(data) > expected_size:
                    raise ValueError('附件大小校验失败')
            if expected_size is not None and len(data) != expected_size:
                raise ValueError('附件大小校验失败')
            if expected_hash is not None and digest.hexdigest() != expected_hash:
                raise ValueError('附件 SHA256 校验失败')
            return bytes(data)
        finally:
            os.close(descriptor)

    def _read_local(self, row, thread, identifier):
        self._validate_shared_metadata(row, identifier)
        if self.shared_root is not None:
            filename = 'original' + _stored_suffix(row['name'], row.get('image'))
            with self._local_directory(thread, identifier, internal=True, create=False) as (
                    directory_fd, directory, verified_file, _):
                path = directory / filename
                if Path(row['localPath']) != path:
                    raise ValueError('附件本地路径与元数据不匹配')
                data, identity = self._read_shared_file(directory_fd, filename, row.get('sha256'), row.get('size'))
                if image_type(data) != row.get('image'):
                    raise ValueError('附件格式校验失败')
                verified_file.append((filename, identity))
                return data
        folder = self.root / thread / identifier
        internal = folder / 'internal'
        path = Path(row['localPath'])
        try:
            for directory in (self.root, self.root / thread, folder, internal):
                if directory.is_symlink():
                    raise ValueError('附件路径无效')
            resolved_folder = folder.resolve(strict=True)
            resolved_folder.relative_to(self.root.resolve(strict=True))
            resolved = path.resolve(strict=True)
            resolved.relative_to(resolved_folder)
        except (OSError, ValueError) as error:
            raise ValueError('附件路径无效') from error
        if path.is_symlink() or not path.is_file():
            raise ValueError('附件已不可用，请重新上传')
        data = self._read_file(path, row.get('sha256'), row.get('size'))
        if image_type(data) != row.get('image'):
            raise ValueError('附件格式校验失败')
        return data

    def verify_delivered_image(self, thread, identifier, expected_sha256, expected_mime):
        """Return the verified native shared image path, or None if unprovable.

        This is deliberately read-only: it never creates shared directories,
        repairs a missing native copy, or updates upload metadata.
        """
        if (not isinstance(thread, str) or not isinstance(identifier, str)
                or not isinstance(expected_sha256, str)
                or not re.fullmatch(r'[0-9a-f]{64}', expected_sha256)
                or expected_mime not in ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
                or self.shared_root is None or self.remote is not None):
            return None
        try:
            thread = str(uuid.UUID(thread))
            identifier = str(uuid.UUID(identifier))
            with self.lock:
                row = self.get(thread, identifier)
                self._validate_shared_metadata(row, identifier)
                if (row['sha256'] != expected_sha256 or row['image'] != expected_mime):
                    return None

                filename = 'original' + _stored_suffix(row['name'], row.get('image'))
                native_path = self._shared_directory_path(thread, identifier, filename)
                if not isinstance(row.get('path'), str) or Path(row['path']) != native_path:
                    return None

                local_data = self._read_local(row, thread, identifier)
                if (len(local_data) != row['size']
                        or hashlib.sha256(local_data).hexdigest() != expected_sha256
                        or image_type(local_data) != expected_mime):
                    return None

                with self._existing_shared_directory(thread, identifier) as (
                        directory_fd, directory, verified_file):
                    if directory / filename != native_path:
                        return None
                    native_data, identity = self._read_shared_file(
                        directory_fd, filename, expected_sha256, row['size'])
                    if (native_data != local_data or image_type(native_data) != expected_mime):
                        return None
                    verified_file.append((filename, identity))

                # Detect ordinary metadata replacement during the file checks.
                if self._read_metadata(thread, identifier) != row:
                    return None
                return {'name': row['name'], 'path': str(native_path)}
        except (OSError, ValueError, KeyError, TypeError, UnicodeError):
            return None

    @staticmethod
    def _validate_shared_metadata(row, identifier):
        if (row.get('id') != identifier or not isinstance(row.get('name'), str)
                or not isinstance(row.get('size'), int) or isinstance(row.get('size'), bool)
                or not 0 < row['size'] <= MAX_FILE
                or not isinstance(row.get('sha256'), str)
                or not re.fullmatch(r'[0-9a-f]{64}', row['sha256'])
                or not isinstance(row.get('localPath'), str) or not Path(row['localPath']).is_absolute()
                or row.get('image') not in (None, 'image/png', 'image/jpeg', 'image/gif', 'image/webp')):
            raise ValueError('附件元数据校验失败')
        file_name(row['name'])

    def _shared_target_matches(self, root_fd, thread, identifier, name, image, data, digest):
        filename = 'original' + _stored_suffix(name, image)
        with self._shared_directory(thread, identifier, root_fd) as (directory_fd, path, verified_file):
            try:
                details = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
            except FileNotFoundError:
                return False
            if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
                    or stat.S_IMODE(details.st_mode) != 0o600):
                raise ValueError('共享附件目标已存在但权限或类型不符')
            verified, identity = self._read_shared_file(directory_fd, filename, digest, len(data))
            if verified != data:
                raise ValueError('共享附件 SHA256 校验失败')
            verified_file.append((filename, identity))
            return True

    def _shared_file(self, thread, identifier, name, image, data, digest, root_fd, capacity_reserved=False):
        filename = 'original' + _stored_suffix(name, image)
        temporary = '.original.' + uuid.uuid4().hex + '.part'
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0)
        with self._shared_directory(thread, identifier, root_fd) as (directory_fd, directory, verified_file):
            try:
                try:
                    details = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
                except FileNotFoundError:
                    details = None
                if details is not None:
                    verified, identity = self._read_shared_file(directory_fd, filename, digest, len(data))
                    if verified != data:
                        raise ValueError('共享附件 SHA256 校验失败')
                    verified_file.append((filename, identity))
                    result = str(directory / filename)
                else:
                    if not capacity_reserved:
                        self._check_capacity(root_fd, shared_additional=len(data))
                    descriptor = os.open(temporary, flags, 0o600, dir_fd=directory_fd)
                    with os.fdopen(descriptor, 'wb') as stream:
                        stream.write(data)
                        stream.flush()
                        os.fchmod(stream.fileno(), 0o600)
                        os.fsync(stream.fileno())
                    try:
                        # linkat is atomic and will not replace another writer's target.
                        os.link(temporary, filename, src_dir_fd=directory_fd,
                                dst_dir_fd=directory_fd, follow_symlinks=False)
                    except FileExistsError:
                        pass
                    finally:
                        try:
                            os.unlink(temporary, dir_fd=directory_fd)
                        except FileNotFoundError:
                            pass
                    os.fsync(directory_fd)
                    verified, identity = self._read_shared_file(directory_fd, filename, digest, len(data))
                    if verified != data:
                        raise ValueError('共享附件 SHA256 校验失败')
                    verified_file.append((filename, identity))
                    result = str(directory / filename)
            except OSError as error:
                raise ValueError('共享附件复制或校验失败') from error
            finally:
                try:
                    os.unlink(temporary, dir_fd=directory_fd)
                except FileNotFoundError:
                    pass
        return result

    def _local_target_matches(self, thread, identifier, name, image, data, digest):
        filename = 'original' + _stored_suffix(name, image)
        with self._local_directory(thread, identifier, internal=True, create=True) as (
                directory_fd, path, verified_file, _):
            try:
                details = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
            except FileNotFoundError:
                return False, str(path / filename)
            if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
                    or stat.S_IMODE(details.st_mode) != 0o600):
                raise ValueError('附件本地目标已存在但权限或类型不符')
            verified, identity = self._read_shared_file(directory_fd, filename, digest, len(data))
            if verified != data or image_type(verified) != image:
                raise ValueError('附件本地原件校验失败')
            verified_file.append((filename, identity))
            return True, str(path / filename)

    def _local_file(self, thread, identifier, name, image, data, digest):
        filename = 'original' + _stored_suffix(name, image)
        temporary = '.original.' + uuid.uuid4().hex + '.part'
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0)
        with self._local_directory(thread, identifier, internal=True, create=True) as (
                directory_fd, directory, verified_file, _):
            try:
                try:
                    details = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
                except FileNotFoundError:
                    details = None
                if details is not None:
                    verified, identity = self._read_shared_file(directory_fd, filename, digest, len(data))
                    if verified != data or image_type(verified) != image:
                        raise ValueError('附件本地原件校验失败')
                    verified_file.append((filename, identity))
                else:
                    descriptor = os.open(temporary, flags, 0o600, dir_fd=directory_fd)
                    with os.fdopen(descriptor, 'wb') as stream:
                        stream.write(data)
                        stream.flush()
                        os.fchmod(stream.fileno(), 0o600)
                        os.fsync(stream.fileno())
                    try:
                        os.link(temporary, filename, src_dir_fd=directory_fd,
                                dst_dir_fd=directory_fd, follow_symlinks=False)
                    except FileExistsError:
                        pass
                    finally:
                        try:
                            os.unlink(temporary, dir_fd=directory_fd)
                        except FileNotFoundError:
                            pass
                    os.fsync(directory_fd)
                    verified, identity = self._read_shared_file(directory_fd, filename, digest, len(data))
                    if verified != data or image_type(verified) != image:
                        raise ValueError('附件本地原件校验失败')
                    verified_file.append((filename, identity))
                return str(directory / filename)
            except OSError as error:
                raise ValueError('附件本地保存失败') from error
            finally:
                try:
                    os.unlink(temporary, dir_fd=directory_fd)
                except FileNotFoundError:
                    pass

    def _ensure_shared(self, row, thread, identifier, root_fd):
        data = self._read_local(row, thread, identifier)
        digest = hashlib.sha256(data).hexdigest()
        shared_exists = self._shared_target_matches(
            root_fd, thread, identifier, row['name'], row.get('image'), data, digest)
        native_path = str(self._shared_directory_path(thread, identifier,
                                                       'original' + _stored_suffix(row['name'], row.get('image'))))
        updated = {**row, 'path': native_path} if row.get('path') != native_path else row
        local_additional = len(self._metadata_bytes(updated)) if updated is not row else 0
        shared_additional = 0 if shared_exists else len(data)
        self._check_capacity(root_fd, local_additional, shared_additional)
        self._shared_file(thread, identifier, row['name'], row.get('image'), data, digest,
                          root_fd, capacity_reserved=True)
        if updated is not row:
            self._write_metadata(self.root / thread / (identifier + '.json'), updated, replace=True)
        row = updated
        return row

    def put(self, thread, identifier, name, data):
        uuid.UUID(thread); uuid.UUID(identifier); file_name(name)
        if not isinstance(data, bytes) or not 0 < len(data) <= MAX_FILE:
            raise ValueError('每个附件需为 1 字节至 20 MB')
        digest = hashlib.sha256(data).hexdigest()
        with self.lock:
            if self.shared_root is not None:
                with self._shared_capacity_lock() as root_fd:
                    if self._metadata_exists(thread, identifier):
                        row = self.get(thread, identifier)
                        if row['sha256'] != digest or row['name'] != name:
                            raise ValueError('同一附件标识不能用于不同文件')
                        return self.public(self._ensure_shared(row, thread, identifier, root_fd))

                    image = image_type(data)
                    local_exists, local_path = self._local_target_matches(
                        thread, identifier, name, image, data, digest)
                    shared_exists = self._shared_target_matches(
                        root_fd, thread, identifier, name, image, data, digest)
                    shared_path = str(self._shared_directory_path(
                        thread, identifier, 'original' + _stored_suffix(name, image)))
                    row = {'id': identifier, 'name': name, 'size': len(data), 'sha256': digest,
                           'createdAt': time.time(), 'image': image, 'path': shared_path,
                           'localPath': local_path}
                    metadata_size = len(self._metadata_bytes(row))
                    local_additional = metadata_size + (0 if local_exists else len(data))
                    shared_additional = 0 if shared_exists else len(data)
                    self._check_capacity(root_fd, local_additional, shared_additional)
                    local_path = self._local_file(thread, identifier, name, image, data, digest)
                    if local_path != row['localPath']:
                        raise ValueError('本地附件路径身份已变化')
                    self._shared_file(thread, identifier, name, image, data, digest,
                                      root_fd, capacity_reserved=True)
                    self._write_metadata(self.root / thread / (identifier + '.json'), row, replace=False)
                    return self.public(row)

            folder = self.root/thread/identifier
            meta = folder.with_suffix('.json')
            if meta.exists():
                row = self.get(thread, identifier)
                if row['sha256'] != digest or row['name'] != name:
                    raise ValueError('同一附件标识不能用于不同文件')
                return self.public(row)
            image = image_type(data)
            if self.shared_root is None:
                # Preserve the existing non-shared/desktop storage path and
                # platform behavior. The stricter installer is for the
                # separately mounted gateway/native upload copy only.
                folder.mkdir(parents=True, exist_ok=True, mode=0o700)
                internal = _internal_dir(folder, self.root)
                path = internal / ('original' + _stored_suffix(name, image))
                if folder.is_symlink() or internal.is_symlink():
                    raise ValueError('附件路径无效')
                temporary = internal / 'original.part'
                with temporary.open('wb') as stream:
                    stream.write(data)
                temporary.chmod(0o600)
                temporary.replace(path)
                local_path = str(path.resolve())
            target = local_path
            if self.remote:
                target = self.remote(thread, identifier, name, data, digest)
            row = {'id': identifier, 'name': name, 'size': len(data), 'sha256': digest, 'createdAt': time.time(),
                   'image': image, 'path': target, 'localPath': local_path}
            tmp_meta = meta.with_suffix('.tmp')
            tmp_meta.write_text(json.dumps(row, ensure_ascii=False), encoding='utf-8')
            tmp_meta.chmod(0o600)
            tmp_meta.replace(meta)
            return self.public(row)

    @staticmethod
    def public(row):
        keys = ('id', 'name', 'size', 'image', 'thumb', 'thumbWidth', 'thumbHeight')
        return {k: row[k] for k in keys if k in row}

    def set_thumb(self, thread, identifier, data, width, height):
        uuid.UUID(thread); uuid.UUID(identifier)
        if not isinstance(data, bytes) or not 0 < len(data) <= 1024 * 1024:
            raise ValueError('缩略图需为 1 字节至 1 MB')
        if not isinstance(width, int) or isinstance(width, bool) or not isinstance(height, int) or isinstance(height, bool) or not 1 <= width <= 8192 or not 1 <= height <= 8192:
            raise ValueError('缩略图尺寸无效')
        mime = image_type(data)
        if mime not in ('image/webp', 'image/jpeg', 'image/png'):
            raise ValueError('缩略图格式无效')
        if self.shared_root is not None:
            with self.lock:
                with self._shared_capacity_lock() as root_fd:
                    row = self.get(thread, identifier)
                    if not row.get('image'):
                        raise ValueError('只有图片附件可以生成缩略图')
                    extension = mime.rsplit('/', 1)[-1].replace('jpeg', 'jpg')
                    filename = 'thumb.' + extension
                    updated = {**row, 'thumb': mime, 'thumbPath': filename, 'thumbMime': mime,
                               'thumbSize': len(data), 'thumbSha256': hashlib.sha256(data).hexdigest(),
                               'thumbWidth': width, 'thumbHeight': height}
                    self._check_capacity(root_fd, len(data) + len(self._metadata_bytes(updated)), 0)
                    temporary = '.thumb.' + uuid.uuid4().hex + '.part'
                    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0)
                    with self._local_directory(thread, identifier, internal=True, create=False) as (
                            directory_fd, _, verified_file, _):
                        try:
                            try:
                                existing = os.stat(filename, dir_fd=directory_fd, follow_symlinks=False)
                            except FileNotFoundError:
                                existing = None
                            if existing is not None and (not stat.S_ISREG(existing.st_mode)
                                    or existing.st_uid != os.getuid()
                                    or stat.S_IMODE(existing.st_mode) != 0o600):
                                raise ValueError('缩略图目标权限或类型无效')
                            descriptor = os.open(temporary, flags, 0o600, dir_fd=directory_fd)
                            with os.fdopen(descriptor, 'wb') as stream:
                                stream.write(data)
                                stream.flush()
                                os.fchmod(stream.fileno(), 0o600)
                                os.fsync(stream.fileno())
                            os.replace(temporary, filename, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
                            os.fsync(directory_fd)
                            verified, identity = self._read_shared_file(directory_fd, filename,
                                                                         updated['thumbSha256'], len(data))
                            if verified != data:
                                raise ValueError('缩略图 SHA256 校验失败')
                            verified_file.append((filename, identity))
                        except OSError as error:
                            raise ValueError('缩略图保存失败') from error
                        finally:
                            try:
                                os.unlink(temporary, dir_fd=directory_fd)
                            except FileNotFoundError:
                                pass
                    self._write_metadata(self.root / thread / (identifier + '.json'), updated, replace=True)
                    return self.public(updated)
        with self.lock:
            row = self.get(thread, identifier)
            if not row.get('image'):
                raise ValueError('只有图片附件可以生成缩略图')
            folder = self.root/thread/identifier
            extension = mime.rsplit('/', 1)[-1].replace('jpeg', 'jpg')
            internal = _internal_dir(folder, self.root)
            path = internal/('thumb.'+extension)
            if folder.is_symlink() or internal.is_symlink():
                raise ValueError('缩略图路径无效')
            temporary = internal/'thumb.part'
            with temporary.open('wb') as stream:
                stream.write(data)
            temporary.chmod(0o600)
            temporary.replace(path)
            row = {**row, 'thumb': mime, 'thumbPath': path.name, 'thumbMime': mime, 'thumbSize': len(data),
                   'thumbSha256': hashlib.sha256(data).hexdigest(), 'thumbWidth': width, 'thumbHeight': height}
            meta = folder.with_suffix('.json')
            temporary_meta = meta.with_suffix('.tmp')
            temporary_meta.write_text(json.dumps(row, ensure_ascii=False), encoding='utf-8')
            temporary_meta.chmod(0o600);temporary_meta.replace(meta)
            return self.public(row)

    def preview(self, thread, identifier, variant='thumb'):
        row = self.get(thread, identifier)
        if not row.get('image'):
            raise KeyError('图片附件不存在')
        if variant != 'original' and row.get('thumbPath'):
            name = row['thumbPath']
            path = self.root/thread/identifier/'internal'/name
            if file_name(name) == name and path.is_file() and not path.is_symlink() and path.resolve().parent == (self.root/thread/identifier/'internal').resolve():
                return {**row, 'previewPath': str(path.resolve()), 'previewMime': row['thumbMime'],
                        'previewSha256': row['thumbSha256']}, 'thumb'
        return {**row, 'previewPath': row['localPath'], 'previewMime': row['image'],
                'previewSha256': row['sha256']}, 'fallback-original' if variant != 'original' else 'original'

    def get(self, thread, identifier):
        uuid.UUID(thread);uuid.UUID(identifier)
        if self.shared_root is not None:
            row = self._read_metadata(thread, identifier)
            self._validate_shared_metadata(row, identifier)
            filename = 'original' + _stored_suffix(row['name'], row.get('image'))
            with self._local_directory(thread, identifier, internal=True, create=False) as (
                    directory_fd, directory, verified_file, _):
                if Path(row['localPath']) != directory / filename:
                    raise ValueError('附件本地路径与元数据不匹配')
                for name in (filename, row.get('thumbPath')):
                    if name is None:
                        continue
                    file_name(name)
                    try:
                        details = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
                    except OSError as error:
                        if name == filename:
                            raise ValueError('附件已不可用，请重新上传') from error
                        continue
                    if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
                            or stat.S_IMODE(details.st_mode) != 0o600):
                        if name == filename:
                            raise ValueError('附件本地目标权限或类型无效')
                        continue
                    verified_file.append((name, (details.st_dev, details.st_ino)))
            return row
        meta = self.root/thread/(identifier+'.json')
        try:
            row = json.loads(meta.read_text(encoding='utf-8'))
            path = Path(row['localPath'])
            folder = self.root/thread/identifier
            upload_dir = folder.resolve()
            upload_dir.relative_to(self.root.resolve())
            if any(part.is_symlink() for part in (self.root/thread, folder, folder/'internal', meta)):
                raise ValueError('附件路径无效')
            resolved = path.resolve()
            try:
                resolved.relative_to(upload_dir)
            except ValueError:
                raise ValueError('附件路径无效')
            if path.is_symlink() or not path.is_file():
                raise ValueError('附件已不可用，请重新上传')
            return row
        except (OSError, KeyError):
            raise ValueError('附件已不可用，请重新上传') from None

    def by_path(self, thread, paths):
        """Map exact attachment paths to metadata for safe phone previews."""
        uuid.UUID(thread)
        wanted = {str(Path(value).resolve()) for value in paths if isinstance(value, str) and value}
        rows = {}
        if not wanted:
            return rows
        folder = self.root/thread
        try:
            candidates = list(folder.glob('*.json'))
        except OSError:
            return rows
        for meta in candidates:
            try:
                row = self.get(thread, meta.stem)
            except ValueError:
                continue
            for key in ('path', 'localPath'):
                value = row.get(key)
                if isinstance(value, str) and str(Path(value).resolve()) in wanted:
                    rows[str(Path(value).resolve())] = row
        return rows

    def collect(self, retention=7 * 24 * 60 * 60, protected=(), now=None):
        """Remove old upload directories unless a pending submission still needs them."""
        now = time.time() if now is None else now
        cutoff = now - retention
        protected = set(protected)
        removed = 0
        with self.lock:
            for meta in list(self.root.glob('*/*.json')):
                thread, identifier = meta.parent.name, meta.stem
                if identifier in protected:
                    continue
                try:
                    row = json.loads(meta.read_text(encoding='utf-8'))
                    created = row.get('createdAt', meta.stat().st_mtime)
                    if not isinstance(created,(int,float)) or created > cutoff:
                        continue
                except (OSError, ValueError, json.JSONDecodeError):
                    continue
                try:
                    if self.shared_root is not None:
                        shared = self.shared_root / str(uuid.UUID(thread)) / str(uuid.UUID(identifier))
                        if shared.is_symlink():
                            raise ValueError('共享附件路径无效')
                        if shared.exists():
                            shared.resolve(strict=True).relative_to(self.shared_root)
                            shutil.rmtree(shared)
                    shutil.rmtree(self.root/thread/identifier, ignore_errors=True)
                    meta.unlink(missing_ok=True)
                    removed += 1
                except (OSError, ValueError):
                    continue
        return removed

    def resolve(self, thread, identifiers):
        if not isinstance(identifiers, list) or len(identifiers) > MAX_FILES or any(not isinstance(v, str) for v in identifiers) or len(set(identifiers)) != len(identifiers):
            raise ValueError('每条消息最多添加 10 个不同附件')
        with self.lock:
            if self.shared_root is not None:
                with self._shared_capacity_lock() as root_fd:
                    rows = [self.get(thread, value) for value in identifiers]
                    for row, identifier in zip(rows, identifiers):
                        self._validate_shared_metadata(row, identifier)
                    if sum(row['size'] for row in rows) > MAX_TOTAL:
                        raise ValueError('每条消息的附件总计不能超过 100 MB')
                    return [self._ensure_shared(row, thread, value, root_fd)
                            for row, value in zip(rows, identifiers)]
            rows = [self.get(thread, value) for value in identifiers]
            if sum(row['size'] for row in rows) > MAX_TOTAL:
                raise ValueError('每条消息的附件总计不能超过 100 MB')
            return rows
