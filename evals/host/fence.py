#!/usr/bin/python3
"""Fixed privileged systemd shutdown fence for this private slice alone."""
from pathlib import Path
import re

# Docker's systemd scopes are siblings of the delegated service. They must not
# outlive its final cleanup, even when the daemon or Python supervisor died.
for group in Path('/sys/fs/cgroup/berry.slice/berry-workloads.slice').glob('docker-*.scope'):
    if not re.fullmatch(r'docker-[a-f0-9]{64}\.scope', group.name):
        raise RuntimeError('Unexpected container scope in the workload slice')
    try: (group/'cgroup.kill').write_text('1')
    except FileNotFoundError: pass
