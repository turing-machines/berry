"""Disk resources shared by local trials on the same Docker engine."""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=120).strip()


def collect(root):
    # Called only with exclusive access. The child running Harbor inherits its
    # parent's shared lease, so loss of the launcher cannot reap a live job.
    for run in root.glob("run-*"):
        for cid in docker("ps", "-aq", "--no-trunc", "--filter", f"label=io.berry.bench.run={run.name}").splitlines():
            if not (run / f"keep-{cid}").exists():
                docker("rm", "-fv", cid)
    for run in root.glob("run-*"):
        for receipt in run.glob("image-*.json"):
            reference, identity = json.loads(receipt.read_text())
            result = subprocess.run(["docker", "image", "inspect", "--format", "{{.Id}}", "--", reference],
                                    capture_output=True, text=True, timeout=30)
            if result.returncode and "no such" not in result.stderr.lower():
                raise RuntimeError(f"Docker image inspection failed: {result.stderr.strip()}")
            if result.stdout.strip() == identity and not docker("ps", "-aq", "--filter", f"ancestor={identity}"):
                docker("image", "rm", "--", reference)
        shutil.rmtree(run)


@contextmanager
def run_storage():
    engine = docker("info", "--format", "{{.ID}}")
    if not engine or not all(c.isalnum() or c in ":-" for c in engine):
        raise ValueError("Docker engine identity is unavailable")
    root = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "berry-terminal-bench" / engine
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    def collect_if_idle(fd):
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        collect(root)

    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        collect_if_idle(fd)
        fcntl.flock(fd, fcntl.LOCK_SH)
        run = Path(tempfile.mkdtemp(prefix="run-", dir=root))
        yield run, fd
    finally:
        os.close(fd)
        sweep = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            collect_if_idle(sweep)
        finally:
            os.close(sweep)
