"""Real Linux references; run only on owned, isolated infrastructure."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


helper, kind = sys.argv[1:]
assert kind in ("opener", "namespace", "namespace-idle") and os.geteuid() == 0
root = Path(tempfile.mkdtemp(prefix="berry-volume-release-"))
volume = root / "volume"
held = None
peer = None


def provision(*args, refusal=None):
    result = subprocess.run(["python3", helper, *args], capture_output=True, text=True, timeout=20)
    value = json.loads(result.stdout)
    if refusal:
        assert result.returncode != 0 and refusal in value.get("error", ""), (result.returncode, value)
    else:
        assert result.returncode == 0, value
    return value


def associated():
    return json.loads(subprocess.check_output(["losetup", "--json", "--output", "NAME,AUTOCLEAR",
                                               "--associated", str(volume / "disk.ext4")], text=True))["loopdevices"]


try:
    original = provision("prepare", str(volume), "64", "1000", "1000")
    marker = Path(original["workspace"]) / "original"
    marker.write_bytes(b"Retained original volume content")
    if kind == "opener":
        held = os.open(original["device"], os.O_RDONLY | os.O_CLOEXEC)
    else:
        source = """import os,signal,subprocess,sys
signal.alarm(35)
mount=sys.argv[1]
assert os.path.ismount(mount)
held=os.open(mount+'/workspace/original',os.O_RDONLY) if sys.argv[2]=='namespace' else None
print('ready',flush=True)
assert sys.stdin.read(1)=='x'
assert not os.path.exists(mount)
if held is not None:
 assert os.read(held,100)==b'Retained original volume content'
 os.close(held)
"""
        peer = subprocess.Popen(["unshare", "--mount", "--propagation", "private", "python3", "-c", source,
                                 str(volume / "mount"), kind], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True)
        import select
        assert select.select([peer.stdout], [], [], 10)[0], "Owned mount namespace was not ready"
        assert peer.stdout.readline() == "ready\n", "Owned mount namespace did not retain the mount"
    if kind == "namespace-idle":
        provision("detach", str(volume))
        assert peer.poll() is None and associated() == []
    else:
        provision("erase", str(volume), original['id'], refusal="detachment is unconfirmed")
        assert associated() == [{"name": original["device"], "autoclear": True}]
        provision("prepare", str(volume), "64", "1000", "1000", refusal="detachment is pending")
    assert not os.path.ismount(volume / "mount")
    assert not (volume / "mount").exists()
    assert (volume / "disk.ext4").stat().st_size == 64 * 1048576
    if held is not None:
        os.close(held)
        held = None
    if peer is not None:
        peer.communicate("x", timeout=5)
        assert peer.returncode == 0
        peer = None
    result = provision("detach", str(volume))
    assert result == {"id": original["id"], "detached": True, "dataRetained": True}
    assert associated() == []
    reopened = provision("prepare", str(volume), "64", "1000", "1000")
    assert reopened["id"] == original["id"]
    assert marker.read_bytes() == b"Retained original volume content"
    provision("detach", str(volume))
    assert associated() == []
    if kind == 'opener':
        interrupted = """import os,runpy,signal,sys
from pathlib import Path
unlink=os.unlink
def interrupt(path,*args,**kw):
 pending=Path(sys.argv[2]+'.deleting')
 offline=pending.with_suffix('.offline')
 if not offline.exists():
  pending.rename(offline)
  pending.mkdir()
  for original in offline.iterdir(): (pending/original.name).write_bytes(b'replacement')
 unlink(path,*args,**kw)
 if str(path).endswith('/volume.json'): os.kill(os.getpid(),signal.SIGKILL)
os.unlink=interrupt
helper=sys.argv[1]
sys.argv=sys.argv[1:]
runpy.run_path(helper,run_name='__main__')
"""
        failed = subprocess.run(['python3', '-c', interrupted, helper, 'erase', str(volume), original['id']], timeout=20)
        assert failed.returncode == -9
        pending = volume.with_suffix('.deleting')
        assert not volume.exists() and (pending / 'volume.json').read_bytes() == b'replacement'
        assert not (volume.with_suffix('.offline') / 'volume.json').exists()
        shutil.rmtree(pending)
        volume.with_suffix('.offline').rename(pending)
    assert provision('erase', str(volume), original['id']) == {'id': original['id'], 'cut': None}
    assert provision('acknowledge-erasure', str(volume), original['id']) == {'deleted': True}
    assert not volume.exists()
    assert not volume.with_name(volume.name + '.deleting').exists()
    assert provision('erase', str(volume), 'absent') == {'id': None, 'cut': None}
    print(json.dumps({"reference": kind, "detachmentRefused": kind != "namespace-idle", "reopeningRefused": kind != "namespace-idle",
                      "originalDataRetained": True, "originalVolumeRetained": True, "mappingAbsent": True}))
finally:
    if held is not None:
        os.close(held)
    if peer is not None:
        peer.kill()
        peer.communicate(timeout=5)
    # Failed assertions still release only this fixture's disk. No deletion is
    # admitted solely from the helper's answer, including the predecessor helper.
    if volume.exists():
        provision("detach", str(volume))
        if not associated():
            shutil.rmtree(root)
