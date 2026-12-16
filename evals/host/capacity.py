#!/usr/bin/python3 -I
"""Apply the workload owner's capacity through systemd's resource controller."""
import json
from decimal import Decimal
from pathlib import Path
import re
import subprocess
import sys


def quantities(cpus, linux):
    micros = int(Decimal(str(cpus)) * 1_000_000)
    return (str(micros), *(str(linux[name]) for name in ('memoryBytes', 'swapBytes', 'tasks')))


def cpu_quota(percent):
    # systemd parses CPUQuota in hundredths of a percent. Round down so a
    # reduction under pressure can never grant more CPU than the policy chose.
    units = Decimal(str(percent)) * 100
    if not 1 <= units < 2**31:
        raise ValueError('CPU capacity is outside the systemd quota range')
    whole, fraction = divmod(int(units), 100)
    return f'{whole}.{fraction:02d}%' if fraction else f'{whole}%'


def properties(values):
    if len(values) != 4 or any(not re.fullmatch(r'max|0|[1-9][0-9]{0,18}', value) for value in values):
        raise ValueError('Expected CPU microseconds per second, memory bytes, swap bytes and tasks')
    cpu, memory, swap, tasks = values
    if '0' in (cpu, memory, tasks):
        raise ValueError('CPU, memory and task capacity must be positive or unlimited')
    return ['CPUQuota=' + ('' if cpu == 'max' else cpu_quota(Decimal(cpu) / 10_000))] + [
        name + '=' + ('infinity' if value == 'max' else value)
        for name, value in [('MemoryMax', memory), ('MemorySwapMax', swap), ('TasksMax', tasks)]]


def install(user):
    if not re.fullmatch(r'[a-z_][a-z0-9_-]*', user):
        raise ValueError('Invalid workload owner')
    target = Path('/etc/sudoers.d/berry-workloads-capacity')
    temporary = target.with_suffix('.new')
    temporary.write_text(user + ' ALL=(root) NOPASSWD: /usr/local/lib/berry-workloads/capacity.py\n')
    temporary.chmod(0o440)
    limits = json.loads(Path(__file__).with_name('limits.json').read_text())
    subprocess.run(['/usr/sbin/visudo', '-cf', str(temporary)], check=True, timeout=limits['lifecycle']['commandSeconds'])
    temporary.replace(target)


if __name__ == '__main__':
    # The root-owned helper accepts only four quantities, never a unit, command,
    # property name or path. The unprivileged host owns every policy decision.
    selected = properties(sys.argv[1:])
    limits = json.loads(Path(__file__).with_name('limits.json').read_text())
    subprocess.run(['/usr/bin/systemctl', '--no-ask-password', '--runtime', 'set-property',
                    'berry-workloads.slice', *selected], check=True,
                   timeout=limits['lifecycle']['commandSeconds'], stdin=subprocess.DEVNULL)
