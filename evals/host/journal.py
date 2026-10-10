"""Bound session evidence by both age and bytes without removing open journals."""
import time


def retain(directory, active_event, maximum=64*1024**2, reserve=256*1024, now=None):
    now = time.time() if now is None else now
    files = sorted(directory.glob('*.jsonl'), key=lambda path: path.stat().st_mtime)
    windows = [path for path in files if path.name.startswith('windows-')]
    protected = {active_event, windows[-1] if windows else None}
    total = sum(path.stat().st_size for path in files)
    for path in files:
        if path in protected: continue
        info = path.stat()
        if info.st_mtime >= now - 7*86400 and total <= maximum-reserve: continue
        try: path.unlink()
        except OSError: continue
        total -= info.st_size
    if total > maximum-reserve:
        raise RuntimeError('Cannot retain bounded workload evidence; refusing more work')
