"""Explicit Linux host provisioning; never invoked by a machine Tool.

Usage: python3 scripts/workspace-volume.py prepare DIRECTORY MIB UID GID
       python3 scripts/workspace-volume.py detach DIRECTORY
The administrator owns the backing image. Only its workspace is writable by UID.
No existing filesystem is reformatted, resized, hidden or deleted.
"""
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid


def run(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, timeout=45).strip()


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def mappings(image):
    rows = json.loads(run("losetup", "--json", "--output", "NAME,AUTOCLEAR", "--associated", str(image)))["loopdevices"]
    if not isinstance(rows, list) or len(rows) > 1:
        raise ValueError("Volume has invalid or multiple loop mappings")
    for row in rows:
        if not isinstance(row, dict) or not re.fullmatch(r"/dev/loop[0-9]+", row.get("name", "")) or type(row.get("autoclear")) is not bool:
            raise ValueError("Volume loop observation is incomplete")
    return rows


def main(args):
    if os.geteuid() != 0 or sys.platform != "linux":
        raise ValueError("Provisioning requires an explicit Linux administrator invocation")
    if len(args) not in (2, 5) or args[0] not in ("prepare", "detach") or (args[0] == "prepare") != (len(args) == 5):
        raise ValueError("Use prepare DIRECTORY MIB UID GID or detach DIRECTORY")
    action, raw = args[:2]
    directory = Path(raw)
    if not directory.is_absolute() or directory.resolve() != directory or directory == Path("/"):
        raise ValueError("Volume directory must be a canonical absolute path")
    if action == "prepare":
        mib, uid, gid = map(int, args[2:])
        if not 64 <= mib <= 1048576 or not all(0 < value < 2**31 for value in (uid, gid)):
            raise ValueError("Capacity must be 64..1048576 MiB; UID and GID must be unprivileged")
        directory.mkdir(mode=0o711, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError("Volume directory must belong to root and refuse group/other writes")
    lock = os.open(directory / "lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        manifest, image, mount = (directory / name for name in ("volume.json", "disk.ext4", "mount"))
        for path in (manifest, image, mount):
            if path.is_symlink():
                raise ValueError("Volume paths cannot be redirected")
        fresh = not manifest.exists()
        if fresh:
            if action != "prepare" or image.exists() or mount.exists():
                raise ValueError("Existing volume requires its original provisioning record")
            value = {"id": str(uuid.uuid4()), "bytes": mib * 1048576, "uid": uid, "gid": gid}
            with manifest.open("x") as target:
                os.chmod(manifest, 0o600)
                json.dump(value, target)
                target.flush()
                os.fsync(target.fileno())
            sync(directory)
        else:
            value = json.loads(manifest.read_text())
            if set(value) != {"id", "bytes", "uid", "gid"} or str(uuid.UUID(value["id"])) != value["id"]:
                raise ValueError("Invalid provisioning record")
            if action == "prepare" and (value["bytes"], value["uid"], value["gid"]) != (mib * 1048576, uid, gid):
                raise ValueError("Capacity or owner changed; explicit migration is required")
        if fresh:
            fd = os.open(image, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            try:
                os.posix_fallocate(fd, 0, value["bytes"])
                os.fsync(fd)
            finally:
                os.close(fd)
            run("mkfs.ext4", "-q", "-F", "-U", value["id"], "-m", "0", "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0", str(image))
            sync(directory)
        # An interrupted creation is never retried by formatting retained bytes.
        info = image.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077 or info.st_size != value["bytes"]:
            raise ValueError("Backing image ownership or capacity differs")
        if run("blkid", "-s", "UUID", "-o", "value", str(image)) != value["id"]:
            raise ValueError("Filesystem identity differs; operator recovery is required")
        observed = mappings(image)
        devices = [row["name"] for row in observed]
        if action == "detach":
            if os.path.ismount(mount):
                if len(devices) != 1 or mount.stat().st_dev != os.stat(devices[0]).st_rdev:
                    raise ValueError("Mount points to another volume")
                # Ordinary unmount refuses open writers; never force or lazy detach.
                run("umount", str(mount))
            if mount.exists():
                info = mount.lstat()
                if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 or info.st_dev != directory.stat().st_dev:
                    raise ValueError("Unmounted volume directory ownership or filesystem differs")
                # Retire the empty mountpoint too. Copied, detached root trees
                # can otherwise pin an unused mount after the runtime exits.
                # rmdir refuses contents; open references still prevent release.
                mount.rmdir()
                sync(directory)
            # Retirement can complete a previous AUTOCLEAR request. Never detach
            # its stale device number, which the kernel may already have reused.
            for row in mappings(image):
                if row["name"] not in devices:
                    raise ValueError("Volume loop association changed during detachment")
                run("losetup", "--detach", row["name"])
            # LOOP_CLR_FD may only request autoclear while another opener or
            # mount namespace retains the device. Its exit status is not release.
            if mappings(image):
                raise ValueError("Volume detachment is unconfirmed; the original loop mapping remains")
            return {"id": value["id"], "detached": True, "dataRetained": True}
        if any(row["autoclear"] for row in observed):
            raise ValueError("Volume detachment is pending; refusing to reopen the original mapping")
        mount.mkdir(mode=0o711, exist_ok=True)
        if not os.path.ismount(mount) and any(mount.iterdir()):
            raise ValueError("Refusing to hide files under a new mount")
        device = devices[0] if devices else run("losetup", "--find", "--show", str(image))
        if not os.path.ismount(mount):
            run("mount", "-t", "ext4", "-o", "rw,nosuid,nodev", device, str(mount))
        if mount.stat().st_dev != os.stat(device).st_rdev:
            raise ValueError("Mount points to another volume")
        workspace = mount / "workspace"
        if workspace.is_symlink():
            raise ValueError("Workspace cannot be redirected")
        workspace.mkdir(mode=0o700, exist_ok=True)
        os.chown(workspace, value["uid"], value["gid"])
        os.chmod(workspace, 0o700)
        fs = os.statvfs(workspace)
        if fs.f_blocks * fs.f_frsize > value["bytes"]:
            raise ValueError("Filesystem exceeds its assigned capacity")
        return {**value, "device": device, "workspace": str(workspace), "capacityBytes": fs.f_blocks * fs.f_frsize,
                "availableBytes": fs.f_bavail * fs.f_frsize, "inodes": fs.f_files}
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:])))
    except Exception as error:
        print(json.dumps({"error": "Filesystem utility failed; inspect the isolated host volume" if isinstance(error, subprocess.SubprocessError) else str(error)}))
        sys.exit(1)
