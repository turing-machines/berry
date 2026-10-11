"""Bound session evidence by both age and bytes without removing open journals."""
import time
from settings import LIMITS


def retain(directory, active_event, maximum=None, reserve=None, now=None, limits=None):
    limits = limits or LIMITS
    maximum = limits['journal']['directoryBytes'] if maximum is None else maximum
    reserve = limits['journal']['reserveBytes'] if reserve is None else reserve
    now = time.time() if now is None else now
    # The Windows collector retires closed journals concurrently. Capture each
    # file once; a missing closed journal is already successfully retired.
    files = []
    for path in directory.glob('*.jsonl'):
        try: info = path.stat()
        except FileNotFoundError: continue
        files.append((path, info))
    files.sort(key=lambda item: item[1].st_mtime)
    windows = [path for path, _ in files if path.name.startswith('windows-')]
    protected = {active_event, windows[-1] if windows else None}
    total = sum(info.st_size for _, info in files)
    for path, info in files:
        if path in protected: continue
        if info.st_mtime >= now - limits['journal']['days']*86400 and total <= maximum-reserve: continue
        try: path.unlink()
        except FileNotFoundError: pass
        except OSError: continue
        total -= info.st_size
    if total > maximum-reserve:
        raise RuntimeError('Cannot retain bounded workload evidence; refusing more work')
