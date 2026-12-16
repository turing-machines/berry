"""Explicit Linux host provisioning; never invoked by a runtime Tool.

Usage: python3 scripts/workspace-volume.py prepare DIRECTORY MIB UID GID [MOUNT]
       python3 scripts/workspace-volume.py open DIRECTORY MIB UID GID [MOUNT [FILESYSTEM-UUID [PRIOR-CUT]]]
       python3 scripts/workspace-volume.py convert DIRECTORY MIB UID GID MOUNT
       python3 scripts/workspace-volume.py detach DIRECTORY [CUT-UUID [FILESYSTEM-UUID [PRIOR-CUT]]]
       python3 scripts/workspace-volume.py verify-release DIRECTORY CUT-UUID
       python3 scripts/workspace-volume.py erase DIRECTORY FILESYSTEM-UUID|absent [PRIOR-CUT]
       python3 scripts/workspace-volume.py acknowledge-erasure DIRECTORY FILESYSTEM-UUID [PRIOR-CUT]
       python3 scripts/workspace-volume.py relocate DIRECTORY MOUNT
       python3 scripts/workspace-volume.py observe DIRECTORY
       python3 scripts/workspace-volume.py resize DIRECTORY COMMITTED-MIB TARGET-MIB REVISION [FILESYSTEM-UUID [PRIOR-CUT]]
       python3 scripts/workspace-volume.py meter DIRECTORY
       python3 scripts/workspace-volume.py share DIRECTORY UID GID
       python3 scripts/workspace-volume.py unshare DIRECTORY UID GID
The administrator owns the backing image; UID owns the bounded filesystem.
A reduction publishes a verified offline copy. The original remains intact until replacement.
"""
import fcntl
import errno
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import time
import uuid

ERASURE = 'trusted.berry.erasure'


def valid_capacity(size):
    return type(size) is int and size % 1048576 == 0 and 64 * 1048576 <= size <= 1048576 ** 2


def unprivileged(owner):
    return type(owner) is int and 0 < owner < 2**31


def provisioning_record(value):
    if not isinstance(value, dict) or value.keys() - {'growth', 'resize'} != {'id', 'bytes', 'uid', 'gid', 'mount', 'ready'}:
        raise ValueError('Invalid provisioning record')
    mount = value['mount']
    # Validate the recorded path without resolving it on a different recovery host.
    if (type(value['ready']) is not bool or not isinstance(value['id'], str) or str(uuid.UUID(value['id'])) != value['id']
            or not valid_capacity(value['bytes']) or not unprivileged(value['uid']) or not unprivileged(value['gid'])
            or not isinstance(mount, str) or Path(mount).anchor != '/' or mount == '/' or '\0' in mount
            or os.path.normpath(mount) != mount):
        raise ValueError('Invalid provisioning record')
    if 'growth' in value and (not valid_capacity(value['growth']) or value['growth'] <= value['bytes']):
        raise ValueError('Invalid retained growth intent')
    if 'resize' in value:
        resize = value['resize']
        if (not isinstance(resize, dict) or resize.keys() != {'revision', 'bytes'}
                or type(resize['revision']) is not int or resize['revision'] < 1 or not valid_capacity(resize['bytes'])):
            raise ValueError('Invalid retained capacity request')
    return value


def run(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, timeout=45).strip()


def mounted(path):
    # Device/inode comparisons miss bind mounts inside the same filesystem.
    result = subprocess.run(['findmnt', '--mountpoint', str(path), '--noheadings', '--output', 'TARGET'],
                            text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=45)
    if result.returncode == 1:
        return False
    result.check_returncode()
    return True


def volume_mount(directory, image):
    # Bind mounts on the same device have distinct mount IDs. A copied image
    # can retain the original UUID while accepting writes outside this volume.
    def mount_id(path):
        fd = os.open(path, os.O_PATH)
        try:
            with open(f'/proc/self/fdinfo/{fd}') as info:
                for line in info:
                    if line.startswith('mnt_id:'):
                        return int(line.split()[1])
            raise ValueError('Cannot identify the volume mount')
        finally:
            os.close(fd)

    mount = mount_id(directory)
    if mount_id(image) != mount or mount_id(directory / 'volume.json') != mount:
        raise ValueError('The disk and provisioning record must share the volume directory mount')


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(path, value):
    temporary = path.with_suffix('.new')
    with temporary.open('w') as target:
        os.chmod(temporary, 0o600)
        json.dump(value, target)
        target.flush()
        os.fsync(target.fileno())
    os.replace(temporary, path)
    sync(path.parent)


def shrink(image, size, filesystem, lock):
    # Work on a private image on the same filesystem. A failed copy, full host,
    # busy filesystem or interrupted resize must leave the acknowledged disk intact.
    candidate = image.with_name('resize.ext4')
    candidate.unlink(missing_ok=True)
    try:
        os.close(os.open(candidate, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600))
        for command in (('e2image', '-ra', image, candidate), ('e2fsck', '-fp', candidate),
                        ('resize2fs', candidate, f'{size // 1048576}M'), ('e2fsck', '-fn', candidate)):
            result = subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=14400, pass_fds=(lock,))
            if result.returncode:
                # The kernel has released the original. The caller can reopen it
                # and report its unchanged capacity even if the private copy failed.
                print(f'Offline reduction failed at {command[0]} (exit {result.returncode})', file=sys.stderr)
                return False
        if candidate.stat().st_size != size or run('blkid', '-s', 'UUID', '-o', 'value', str(candidate)) != filesystem:
            raise ValueError('Reduced filesystem capacity or UUID differs')
        for attribute in os.listxattr(image):
            os.setxattr(candidate, attribute, os.getxattr(image, attribute))
        with candidate.open('r+b') as output:
            os.posix_fallocate(output.fileno(), 0, size)
            os.fsync(output.fileno())
        os.replace(candidate, image)
        sync(image.parent)
        return True
    except OSError as error:
        if error.errno == errno.ENOSPC and candidate.exists():
            return False
        raise
    finally:
        candidate.unlink(missing_ok=True)


def contents(root):
    """Verify retained content and ownership without following tenant symlinks."""
    result = {}
    def visit(path):
        info = path.lstat()
        name = str(path.relative_to(root))
        identity = (info.st_mode, info.st_uid, info.st_gid)
        if stat.S_ISREG(info.st_mode):
            digest = hashlib.sha256()
            with path.open('rb') as source:
                for block in iter(lambda: source.read(1048576), b''):
                    digest.update(block)
            identity += (digest.hexdigest(),)
        elif stat.S_ISLNK(info.st_mode):
            identity += (os.readlink(path),)
        elif not stat.S_ISDIR(info.st_mode):
            raise ValueError('Offline conversion requires inspection of a special file')
        result[name] = identity
        if stat.S_ISDIR(info.st_mode):
            for child in path.iterdir():
                if child != root / 'lost+found':
                    visit(child)
    visit(root)
    return result


def mappings(image):
    rows = json.loads(run("losetup", "--json", "--output", "NAME,MAJ:MIN,AUTOCLEAR", "--associated", str(image)))["loopdevices"]
    if not isinstance(rows, list) or len(rows) > 1:
        raise ValueError("Volume has invalid or multiple loop mappings")
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("name"), str) or type(row.get("autoclear")) is not bool:
            raise ValueError("Volume loop observation is incomplete")
        # Device managers may publish several names for the same kernel device.
        device = Path(row["name"])
        if not device.is_absolute() or not device.resolve(strict=True).is_relative_to("/dev"):
            raise ValueError("Volume loop device path differs")
        info = device.stat()
        # util-linux can align the MAJ:MIN column with spaces even in JSON.
        number = row.get("maj:min")
        if not stat.S_ISBLK(info.st_mode) or not isinstance(number, str) or number.strip() != f"{os.major(info.st_rdev)}:{os.minor(info.st_rdev)}":
            raise ValueError("Volume loop device identity differs")
    return rows


def usage(device, uid):
    """The kernel counts allocated file bytes for every writer, including mmap.

    Filesystem metadata is not a customer file. Hard links share one inode and
    holes allocate no bytes; deleted open files remain allocated until close.
    """
    class Quota(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in
                    ('bhard', 'bsoft', 'space', 'ihard', 'isoft', 'inodes', 'btime', 'itime')] + [('valid', ctypes.c_uint32)]
    libc = ctypes.CDLL(None, use_errno=True)
    libc.quotactl.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p)
    libc.quotactl.restype = ctypes.c_int
    value = Quota()
    # QCMD(Q_GETQUOTA, USRQUOTA). Only the trusted volume owner can read this.
    if libc.quotactl(0x800007 << 8, device.encode(), uid, ctypes.byref(value)):
        raise OSError(ctypes.get_errno(), 'Authoritative filesystem usage is unavailable')
    if value.valid & 10 != 10:
        raise ValueError('Filesystem usage observation is incomplete')
    return value.space


def finish_erasure(directory, proof, acknowledged=False):
    # The renamed directory outlives its contents. Its inode identifies the
    # verified disk even after a crash halfway through removing the image.
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        info = os.fstat(fd)
        if info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('Deletion directory ownership differs')
        if json.loads(os.getxattr(fd, ERASURE)) != proof:
            raise ValueError('The erasure receipt differs from the admitted filesystem or release')
        # A storage remount must not redirect unlink or fsync to another disk.
        locked = Path('/proc/self/fd') / str(fd)
        parent = locked / '..'
        if acknowledged:
            entry = parent / directory.name
            if not os.path.samestat(info, entry.lstat()):
                raise ValueError('The erasure directory was replaced')
            entry.rmdir()
        else:
            for path in locked.iterdir():
                if path.is_dir() and not path.is_symlink():
                    shutil.rmtree(path)
                else:
                    path.unlink()
            os.fsync(fd)
        sync(parent)
    finally:
        os.close(fd)
    return {'deleted': True} if acknowledged else proof


def main(args):
    if os.geteuid() != 0 or sys.platform != "linux":
        raise ValueError("Provisioning requires an explicit Linux administrator invocation")
    if not args or not ((args[0] == "prepare" and len(args) in (5, 6))
                        or (args[0] == "open" and 5 <= len(args) <= 8)
                        or (args[0] == "convert" and len(args) == 6)
                        or (args[0] in ("observe", "meter") and len(args) == 2)
                        or (args[0] == "detach" and 2 <= len(args) <= 5)
                        or (args[0] == "verify-release" and len(args) == 3)
                        or (args[0] in ("erase", "acknowledge-erasure") and 3 <= len(args) <= 4)
                        or (args[0] == "resize" and 5 <= len(args) <= 7)
                        or (args[0] == "relocate" and len(args) == 3)
                        or (args[0] in ("share", "unshare") and len(args) == 4)):
        raise ValueError(__doc__)
    action, raw = args[:2]
    cut = args[2] if action in ('detach', 'verify-release') and len(args) >= 3 else None
    identity_at = {'open': 6, 'resize': 5, 'detach': 3, 'erase': 2, 'acknowledge-erasure': 2}.get(action)
    expected_id = args[identity_at] if identity_at is not None and len(args) > identity_at else None
    prior_cut = args[identity_at + 1] if identity_at is not None and len(args) > identity_at + 1 else None
    if any(str(uuid.UUID(value)) != value for value in (cut, prior_cut) if value is not None):
        raise ValueError('A storage release requires a canonical cut UUID')
    directory = Path(raw)
    if not directory.is_absolute() or directory.resolve() != directory or directory == Path("/"):
        raise ValueError("Volume directory must be a canonical absolute path")
    deleting = directory.with_name(directory.name + '.deleting')
    proof = None
    if action in ('erase', 'acknowledge-erasure'):
        if action == 'erase' and expected_id == 'absent':
            if prior_cut or directory.exists() or deleting.exists():
                raise ValueError('Erasure expected an unprovisioned volume')
            return {'id': None, 'cut': None}
        proof = {'id': str(uuid.UUID(expected_id)), 'cut': prior_cut}
    # The backing directory is renamed only after every original mapping has
    # detached. A retry can finish removing it without reopening History.
    if deleting.exists():
        if action not in ('erase', 'acknowledge-erasure') or directory.exists():
            raise ValueError('Volume deletion is pending')
        return finish_erasure(deleting, proof, action == 'acknowledge-erasure')
    if action == 'acknowledge-erasure':
        if directory.exists():
            raise ValueError('The original disk still exists')
        return {'deleted': True}
    if action == 'erase' and not directory.exists():
        raise ValueError('The admitted disk and its erasure receipt are both absent')
    if action in ("share", "unshare"):
        uid, gid = map(int, args[2:])
        if not unprivileged(uid) or not unprivileged(gid):
            raise ValueError("Shared volume root requires an unprivileged owner")
        if action == 'share':
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, uid) or info.st_mode & 0o077:
            raise ValueError("Shared volume root has different ownership")
        os.chown(directory, uid, gid)
        if action == 'unshare':
            if mounted(directory):
                # The caller has stopped its pool and detached every owned disk.
                # Do not recursively unmount anything or hide a busy descendant.
                filesystems = json.loads(run('findmnt', '--json', '--submounts', '--mountpoint', str(directory)))['filesystems']
                if len(filesystems) != 1:
                    raise ValueError('Shared root has an unexpected mount tree')
                if filesystems[0].get('children'):
                    raise ValueError('Shared root still contains mounted volumes')
                run('umount', str(directory))
            return {'root': str(directory), 'shared': False}
        if not mounted(directory):
            run("mount", "--bind", str(directory), str(directory))
        run("mount", "--make-rshared", str(directory))
        return {"root": str(directory), "shared": True}
    requested_layout = action in ("prepare", "open", "convert")
    if requested_layout:
        mib, uid, gid = map(int, args[2:5])
        if not valid_capacity(mib * 1048576) or not unprivileged(uid) or not unprivileged(gid):
            raise ValueError("Capacity must be 64..1048576 MiB; UID and GID must be unprivileged")
        if action != "open":
            directory.mkdir(mode=0o711, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError("Volume directory must belong to root and refuse group/other writes")
    lock = os.open(directory / "lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        manifest, image, original = (directory / name for name in ("volume.json", "disk.ext4", "original"))
        requested_mount = Path(args[5]) if requested_layout and len(args) >= 6 else directory / "mount"
        for path in (manifest, image):
            if path.is_symlink():
                raise ValueError("Volume paths cannot be redirected")
        fresh = not manifest.exists()
        if fresh:
            if action not in ("prepare", "convert") or image.exists() or action == "prepare" and requested_mount.exists():
                raise ValueError("Existing volume requires its original provisioning record")
            if not requested_mount.is_absolute() or requested_mount.resolve() != requested_mount or requested_mount == Path("/"):
                raise ValueError("Volume mount must be a canonical absolute path")
            if action == "convert" and (not requested_mount.is_dir() or mounted(requested_mount) or original.exists()):
                raise ValueError('Offline conversion requires the original unmounted runtime directory')
            value = {"id": str(uuid.uuid4()), "bytes": mib * 1048576, "uid": uid, "gid": gid, "mount": str(requested_mount), "ready": action == "prepare"}
            publish(manifest, value)
        else:
            volume_mount(directory, image)
            value = provisioning_record(json.loads(manifest.read_text()))
        mount = Path(value["mount"])
        if expected_id is not None and expected_id != value['id']:
            raise ValueError('The filesystem differs from the disk admitted for this operation')
        if not mount.is_absolute() or mount.resolve() != mount or mount == Path("/") or mount.is_symlink():
            raise ValueError("Original volume mount cannot be redirected")
        if not value['ready'] and action in ('prepare', 'open', 'observe', 'resize'):
            raise ValueError('Offline runtime conversion is incomplete; activation is refused')
        if fresh:
            fd = os.open(image, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            try:
                os.posix_fallocate(fd, 0, value["bytes"])
                os.fsync(fd)
            finally:
                os.close(fd)
            # The trusted runtime group can record failures after guest writers
            # exhaust ordinary blocks. Sandboxes run without this group.
            run("mkfs.ext4", "-q", "-F", "-U", value["id"], "-m", "5", "-O", "quota",
                "-E", "nodiscard,lazy_itable_init=0,lazy_journal_init=0,quotatype=usrquota", str(image))
            sync(directory)
        # An interrupted creation is never retried by formatting retained bytes.
        info = image.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
            raise ValueError("Backing image ownership or capacity differs")
        if run("blkid", "-s", "UUID", "-o", "value", str(image)) != value["id"]:
            raise ValueError("Filesystem identity differs; operator recovery is required")
        if info.st_size < value['bytes'] and value.get('resize', {}).get('bytes') == info.st_size and 'growth' not in value:
            # The new inode was synced and renamed before the manifest update.
            value['bytes'] = info.st_size
            publish(manifest, value)
        if not value["bytes"] <= info.st_size <= value.get("growth", value["bytes"]):
            raise ValueError("Backing image capacity differs")
        if requested_layout and (value.get("growth", value["bytes"]), value["uid"], value["gid"], value["mount"]) != (mib * 1048576, uid, gid, str(requested_mount)):
            raise ValueError("Capacity, owner or mount changed; explicit migration is required")
        observed = mappings(image)
        # The image inode carries both the last release and whether any writer
        # has reopened it. Even an idle reopen must preserve its ancestry.
        marker = 'trusted.berry.release'
        seal = os.getxattr(image, marker) if marker in os.listxattr(image) else None
        if action == 'detach' and cut and seal == b'open:' + cut.encode():
            raise ValueError('This release was reopened; a new cut is required')
        if action == 'verify-release' or action == 'detach' and cut and seal == cut.encode():
            if not value['ready'] or observed or mounted(mount) or seal != cut.encode():
                raise ValueError('The original detached volume release is unavailable')
            return {'id': value['id'], 'cut': cut}
        if action == 'erase' and prior_cut is None and seal is not None:
            raise ValueError('Erasure requires the last admitted volume release')
        if prior_cut and seal not in (prior_cut.encode(), b'open:' + prior_cut.encode()):
            raise ValueError('The disk does not contain the last admitted volume release')
        shrinking = False
        if action == 'resize':
            committed, target, revision = int(args[2]) * 1048576, int(args[3]) * 1048576, int(args[4])
            if not valid_capacity(committed) or not valid_capacity(target) or target > committed or revision < 1:
                raise ValueError('Invalid volume capacity request')
            if seal and not prior_cut:
                raise ValueError('Capacity changes require the last admitted volume release')
            previous = value.get('resize')
            if previous and (revision < previous['revision'] or revision == previous['revision'] and target != previous['bytes']):
                raise ValueError('Superseded volume capacity request')
            shrinking = target < value['bytes']
            if shrinking and (target >= committed or value['bytes'] > committed or not expected_id):
                raise ValueError('Reduction requires the admitted original filesystem and capacity')
            request = {'revision': revision, 'bytes': target}
            if previous != request:
                value['resize'] = request
                publish(manifest, value)
            # Discard an unpublished copy left by a terminated attempt under the same disk lock.
            image.with_name('resize.ext4').unlink(missing_ok=True)
            if 'growth' in value and value['growth'] > target:
                raise ValueError('A retained capacity increase cannot be cancelled by a smaller request')
        if not value['ready'] and action == 'convert':
            if original.is_symlink():
                raise ValueError('Original runtime directory cannot be redirected')
            if not original.exists():
                if not mount.is_dir() or mounted(mount):
                    raise ValueError('Original runtime directory is unavailable')
                os.rename(mount, original)
                sync(directory)
                sync(mount.parent)
        if action not in ('detach', 'erase') and seal and not seal.startswith(b'open:'):
            # Accounting may open an idle disk. Withdraw its transfer receipt
            # durably before lending it to anyone, including after a lost reply.
            fd = os.open(image, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                os.setxattr(fd, marker, b'open:' + seal)
                os.fsync(fd)
            finally:
                os.close(fd)
        if action == 'resize' and target > value.get('growth', value['bytes']):
            value['growth'] = target
            publish(manifest, value)
        if action == 'meter':
            if not value['ready'] or observed or mounted(mount):
                raise ValueError('Meter preparation requires the completed original filesystem with all writers and loop mappings released')
            # Explicit offline adoption, never a fallback in prepare/observe.
            # tune2fs initializes internal quota inodes for retained files.
            # Refuse filesystem damage instead of silently repairing user data.
            run('e2fsck', '-f', '-n', str(image))
            run('tune2fs', '-Q', 'usrquota', str(image))
            run('e2fsck', '-f', '-n', str(image))
            run('sync', '-f', str(image))
            return {'id': value['id'], 'meteringPrepared': True, 'dataRetained': True}
        if action == "relocate":
            target = Path(args[2])
            if not value['ready'] or observed or mount.exists():
                raise ValueError("Relocation requires a completed volume with its original mount and all loop references detached")
            if not target.is_absolute() or target.resolve() != target or target == Path('/') or target.exists() or target.is_symlink():
                raise ValueError("Relocation requires an unused canonical absolute mount path")
            value['mount'] = str(target)
            publish(manifest, value)
            return value
        devices = [row["name"] for row in observed]
        if action in ("detach", "erase") or shrinking:
            if mounted(mount):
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
                if not observed or row["maj:min"] != observed[0]["maj:min"]:
                    raise ValueError("Volume loop association changed during detachment")
                run("losetup", "--detach", row["name"])
            # LOOP_CLR_FD may only request autoclear while another opener or
            # mount namespace retains the device. Its exit status is not release.
            if mappings(image):
                raise ValueError("Volume detachment is unconfirmed; the original loop mapping remains")
            if action == 'erase':
                # Keep the same volume lock from observation through deletion admission.
                os.setxattr(directory, ERASURE, json.dumps(proof).encode())
                sync(directory)
                directory.rename(deleting)
                sync(directory.parent)
                return finish_erasure(deleting, proof)
            if cut is not None:
                if not value['ready']:
                    raise ValueError('Cannot release an incomplete volume for transfer')
                fd = os.open(image, os.O_RDONLY | os.O_NOFOLLOW)
                try:
                    # Publish the cut only after the final filesystem write
                    # and loop release. Flush through the backing filesystem.
                    os.fsync(fd)
                    os.setxattr(fd, marker, cut.encode())
                    os.fsync(fd)
                finally:
                    os.close(fd)
                return {'id': value['id'], 'cut': cut}
            if not shrinking:
                return {"id": value["id"], "detached": True, "dataRetained": True}
            if shrink(image, target, value['id'], lock):
                value['bytes'] = target
                publish(manifest, value)
            devices = []
            observed = []
        if any(row["autoclear"] for row in observed):
            raise ValueError("Volume detachment is pending; refusing to reopen the original mapping")
        mount.mkdir(mode=0o711, exist_ok=True)
        if not mounted(mount) and any(mount.iterdir()):
            raise ValueError("Refusing to hide files under a new mount")
        device = devices[0] if devices else run("losetup", "--find", "--show", str(image))
        if not mounted(mount):
            run("mount", "-t", "ext4", "-o", f"rw,nosuid,nodev,resuid=0,resgid={value['gid']}", device, str(mount))
        if mount.stat().st_dev != os.stat(device).st_rdev:
            raise ValueError("Mount points to another volume")
        if 'growth' in value:
            # The intent precedes allocation. Every retry grows the same ext4
            # filesystem; a crash never licenses formatting or a second volume.
            fd = os.open(image, os.O_RDWR | os.O_NOFOLLOW)
            try:
                os.posix_fallocate(fd, 0, value['growth'])
                os.fsync(fd)
            finally:
                os.close(fd)
            run('losetup', '-c', device)
            run('resize2fs', device)
            run('sync', '-f', str(mount))
            value['bytes'] = value.pop('growth')
            publish(manifest, value)
        # Accounting restores the original filesystem through the same mount
        # owner after host restart, independently of compute admission. It never
        # creates a volume, completes conversion or scans customer files.
        if action in ('observe', 'resize'):
            measured = usage(device, value['uid'])
            if measured > value['bytes']:
                raise ValueError('Observed file allocation exceeds volume capacity')
            return {'id': value['id'], 'allocatedFileBytes': measured, 'capacityBytes': value['bytes'],
                    'observedAt': time.time_ns() // 1000000}
        if not value['ready']:
            # Only the offline operator calls convert, after joining all writers.
            # Failure retains both originals and the unadmitted candidate.
            # An orphaned copier retains the provisioning lock if its operator
            # dies. No subsequent invocation can activate a disk it still writes.
            subprocess.run(['cp', '-a', '--', str(original) + '/.', str(mount)], check=True, timeout=3600,
                           pass_fds=(lock,), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            if contents(original) != contents(mount):
                raise ValueError('Converted runtime differs from its retained original')
            if os.statvfs(mount).f_bavail == 0:
                raise ValueError('Converted data leaves no journal reserve; the original remains retained')
            run('sync', '-f', str(mount))
            value['ready'] = True
            publish(manifest, value)
        os.chown(mount, value["uid"], value["gid"])
        os.chmod(mount, 0o700)
        workspace = mount / "workspace"
        if workspace.is_symlink():
            raise ValueError("Workspace cannot be redirected")
        workspace.mkdir(mode=0o700, exist_ok=True)
        os.chown(workspace, value["uid"], value["gid"])
        os.chmod(workspace, 0o700)
        fs = os.statvfs(workspace)
        if fs.f_blocks * fs.f_frsize > value["bytes"]:
            raise ValueError("Filesystem exceeds its assigned capacity")
        # Device numbers are reusable. The kernel changes diskseq whenever a
        # loop receives another backing file, including after detach and reuse.
        root = mount.stat()
        sequence = Path('/sys/class/block', Path(device).name, 'diskseq').read_text().strip()
        return {**value, "device": device, "attachment": {"dev": str(root.st_dev), "ino": str(root.st_ino), "sequence": sequence},
                "workspace": str(workspace), "capacityBytes": fs.f_blocks * fs.f_frsize,
                "availableBytes": fs.f_bavail * fs.f_frsize, "inodes": fs.f_files}
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        print(json.dumps(main(sys.argv[1:])))
    except Exception as error:
        if isinstance(error, (subprocess.CalledProcessError, subprocess.TimeoutExpired)):
            command = error.cmd[0]
            detail = {"operation": sys.argv[1], "command": command}
            if isinstance(error, subprocess.TimeoutExpired):
                detail["timeoutSeconds"] = error.timeout
            else:
                detail["exitCode"] = error.returncode
                # These utilities address the operator's device and mountpoint.
                # Copy and repair diagnostics can contain tenant filenames.
                if command in ("losetup", "mount", "umount") and error.stderr:
                    detail["reason"] = error.stderr.strip()[-512:]
            print(json.dumps(detail), file=sys.stderr)
        print(json.dumps({"error": "Filesystem utility failed; inspect the isolated host volume" if isinstance(error, subprocess.SubprocessError) else str(error)}))
        sys.exit(1)
