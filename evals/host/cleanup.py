#!/usr/bin/python3
"""systemd's final fence, including a supervisor crash or memory kill."""
import json
import os
from pathlib import Path
import subprocess
from settings import LIMITS

config = json.loads(Path(os.environ['BERRY_WORKLOAD_CONFIG']).read_text())
endpoint = config['dockerHost']
if any(Path('/sys/fs/cgroup/berry.slice/berry-workloads.slice').glob('docker-*.scope')) and Path(endpoint.removeprefix('unix://')).exists():
    command = ['/usr/bin/docker', '--host', endpoint]
    result = subprocess.run([*command, 'ps', '-q', '--filter', 'label=berry.workload'], capture_output=True, text=True, timeout=LIMITS['lifecycle']['cleanupQuerySeconds'], check=True)
    if result.stdout.strip():
        subprocess.run([*command, 'stop', '--time', str(LIMITS['lifecycle']['containerStopSeconds']), *result.stdout.split()], timeout=LIMITS['lifecycle']['cleanupStopSeconds'], check=True)
