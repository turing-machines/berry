"""Privileged local ext4 provisioning. Input comes only from an explicitly composed host adapter."""
import ctypes
import fcntl
import json
import os
import pathlib
import subprocess
import sys
import uuid


def run(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, timeout=45).strip()


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


class Quota(ctypes.Structure):
    # Linux quotactl's native if_dqblk ABI; values and limit flags from linux/quota.h.
    _fields_ = [(name, ctypes.c_uint64) for name in
                ("bhard", "bsoft", "space", "ihard", "isoft", "inodes", "btime", "itime")] + [("valid", ctypes.c_uint32)]


def quota(device, user, limit=None):
    value = Quota()
    if limit is not None:
        value.ihard = limit
        value.valid = 4
    libc = ctypes.CDLL(None, use_errno=True)
    libc.quotactl.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p]
    command = (0x800008 if limit is not None else 0x800007) << 8
    if libc.quotactl(command, os.fsencode(device), user, ctypes.byref(value)) != 0:
        raise OSError(ctypes.get_errno(), "filesystem user quota is unavailable")
    return value.ihard


def main(value):
    if os.geteuid() != 0:
        raise ValueError("disk provisioning requires an explicit privileged host runner")
    action = value.get("action")
    fields = {"action", "root", "id", "owner", "guest"} | ({"bytes"} if action == "prepare" else set())
    if set(value) != fields or action not in {"prepare", "detach", "destroy"}:
        raise ValueError("invalid disk request")
    identity = str(uuid.UUID(value["id"]))
    if identity != value["id"]:
        raise ValueError("noncanonical disk identity")
    capacity = value.get("bytes")
    owner, guest = value["owner"], value["guest"]
    if action == "prepare" and (not isinstance(capacity, int) or not 64 * 1048576 <= capacity <= 1024 ** 4 or capacity % 1048576):
        raise ValueError("disk size must be whole MiB between 64 MiB and 1 TiB")
    if not all(isinstance(uid, int) and 0 < uid < 2 ** 31 for uid in [owner, guest]) or owner == guest:
        raise ValueError("disk owner and guest must be distinct unprivileged users")
    root = pathlib.Path(value["root"])
    if not root.is_absolute() or root.resolve() != root or root == pathlib.Path("/"):
        raise ValueError("disk root must be canonical and absolute")
    root.mkdir(mode=0o755, parents=True, exist_ok=True)
    os.chmod(root, 0o755)
    directory = root / identity
    directory.mkdir(mode=0o711, exist_ok=True)
    if directory.is_symlink() or directory.stat().st_uid != 0:
        raise ValueError("disk directory must be owned by the host administrator")
    lock = os.open(directory / "lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        image = directory / "disk.ext4"
        mount = directory / "mount"
        mount.mkdir(mode=0o711, exist_ok=True)
        if image.is_symlink() or mount.is_symlink():
            raise ValueError("disk paths cannot be redirected")
        retired = directory / "retired"
        if action == "prepare" and retired.exists():
            raise ValueError("disk identity has been retired")
        if action == "destroy":
            if image.exists() and (not image.is_file() or run("blkid", "-s", "UUID", "-o", "value", str(image)) != identity):
                raise ValueError("retirement disk identity differs")
            fd = os.open(retired, os.O_CREAT | os.O_NOFOLLOW | os.O_WRONLY, 0o600)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            sync_directory(directory)
        if action in {"detach", "destroy"}:
            devices = run("losetup", "--noheadings", "--output", "NAME", "--associated", str(image)).splitlines() if image.exists() else []
            runtime_lock = None
            try:
                if os.path.ismount(mount):
                    if len(devices) != 1 or mount.stat().st_dev != os.stat(devices[0]).st_rdev:
                        raise ValueError("disk mount points to another device")
                    state = mount / "state"
                    if state.is_symlink():
                        raise ValueError("disk state cannot be redirected")
                    if state.exists():
                        runtime_lock = os.open(state / ".runtime.lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
                        fcntl.flock(runtime_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        # Do not keep our own filesystem reference busy during unmount.
                        # A racing runtime's open lock also makes ordinary umount refuse.
                        os.close(runtime_lock)
                        runtime_lock = None
                    run("umount", str(mount))
                for device in devices:
                    run("losetup", "--detach", device)
                if action == "destroy":
                    if image.exists() and run("losetup", "--noheadings", "--output", "NAME", "--associated", str(image)):
                        raise ValueError("retired disk is still referenced by another mount")
                    image.unlink(missing_ok=True)
                    sync_directory(directory)
                    return {"id": identity, "destroyed": True}
                return {"id": identity, "detached": True}
            finally:
                if runtime_lock is not None:
                    os.close(runtime_lock)
        if not image.exists():
            fd = os.open(image, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            try:
                # Reserve real host capacity up front; sparse promises do not prevent host ENOSPC.
                os.posix_fallocate(fd, 0, capacity)
                os.fsync(fd)
            finally:
                os.close(fd)
            run("mkfs.ext4", "-q", "-F", "-U", identity, "-O", "quota", "-E", "quotatype=usrquota,nodiscard,lazy_itable_init=0,lazy_journal_init=0", "-m", "5", str(image))
            run("tune2fs", "-u", str(owner), str(image))
            sync_directory(directory)
        # Never reformat an existing or partially created image, including after a crash.
        if run("blkid", "-s", "UUID", "-o", "value", str(image)) != identity:
            raise ValueError("existing disk identity requires operator recovery")
        size = image.stat().st_size
        if size > capacity:
            raise ValueError("disk exceeds selected capacity; shrinking requires explicit migration")
        devices = run("losetup", "--noheadings", "--output", "NAME", "--associated", str(image)).splitlines()
        if len(devices) > 1:
            raise ValueError("disk has multiple loop mappings")
        device = devices[0] if devices else run("losetup", "--find", "--show", str(image))
        if not os.path.ismount(mount):
            if list(mount.iterdir()):
                raise ValueError("refusing to hide existing files below a new mount")
            run("mount", "-t", "ext4", "-o", "rw,nosuid,nodev,usrquota", device, str(mount))
        if mount.stat().st_dev != os.stat(device).st_rdev:
            raise ValueError("disk mount points to another device")
        state = mount / "state"
        workspace = mount / "workspace"
        for path, uid in [(state, owner), (workspace, 0)]:
            if path.is_symlink():
                raise ValueError("disk subdirectories cannot be redirected")
            path.mkdir(mode=0o700, exist_ok=True)
            os.chown(path, uid, uid)
            os.chmod(path, 0o700 if path == state else 0o1777)
        runtime_lock = os.open(state / ".runtime.lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
        try:
            os.fchown(runtime_lock, owner, owner)
            fcntl.flock(runtime_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if size < capacity:
                fd = os.open(image, os.O_RDWR | os.O_NOFOLLOW)
                try:
                    os.posix_fallocate(fd, size, capacity - size)
                    os.fsync(fd)
                finally:
                    os.close(fd)
                run("losetup", "--set-capacity", device)
            # Idempotently completes a growth interrupted between file allocation and filesystem resize.
            run("resize2fs", device)
            stat = os.statvfs(mount)
            inode_limit = stat.f_files - max(1024, stat.f_files // 10)
            if inode_limit < 1024:
                raise ValueError("disk has insufficient inodes for its reserve")
            quota(device, guest, inode_limit)
            if quota(device, guest) != inode_limit:
                raise ValueError("disk inode quota did not apply")
            if stat.f_blocks * stat.f_frsize > capacity:
                raise ValueError("filesystem exceeds its assigned capacity")
            return {"id": identity, "bytes": capacity, "device": device, "mount": str(mount), "state": str(state), "workspace": str(workspace), "guestInodes": inode_limit}
        finally:
            os.close(runtime_lock)
    finally:
        os.close(lock)


try:
    raw = sys.stdin.buffer.read(4097)
    if len(raw) > 4096:
        raise ValueError("disk request is too large")
    print(json.dumps(main(json.loads(raw))))
except Exception as error:
    # No subprocess command/environment or filesystem contents enter diagnostics.
    print(json.dumps({"error": str(error) if not isinstance(error, subprocess.SubprocessError) else "filesystem utility failed"}))
    sys.exit(1)
