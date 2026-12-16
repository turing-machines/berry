"""The installed copy of limits.json is the host's only policy parameter source."""
import hashlib
import json
import math
from pathlib import Path
from capacity import cpu_quota, properties, quantities

PATH = Path(__file__).with_name('limits.json')
CONTROLLERS = ('cpu', 'io', 'memory', 'pids')
FIELDS = '''revision cpu.initial cpu.maximum cpu.growthStep cpu.growthSeconds cpu.ordinaryFloor cpu.critical cpu.reductionFactor cpu.resourceReductionSeconds cpu.resourceFloor cpu.maximumWorkers temperature.minimumC temperature.maximumC temperature.freshSeconds temperature.recoverySeconds temperature.backoffAboveC pressure.minimumAvailableBytes pressure.memoryPsiPercent pressure.cpuPsiPercent pressure.cpuBusyFraction pressure.ioPsiPercent linux.memoryBytes linux.swapBytes linux.jobMemoryBytes linux.tasks linux.jobTasks linux.controlCpuWeight linux.jobOomScore windows.maximumCpus windows.criticalShare windows.collectorLifetimeSeconds lifecycle.sampleSeconds lifecycle.heartbeatSeconds lifecycle.idleSeconds lifecycle.sensorStartupSeconds lifecycle.queueSeconds lifecycle.queueMaximum lifecycle.cancelGraceSeconds lifecycle.commandSeconds lifecycle.connectSeconds lifecycle.requestSeconds lifecycle.requestBytes lifecycle.serviceStopSeconds lifecycle.containerStopSeconds lifecycle.cleanupQuerySeconds lifecycle.cleanupStopSeconds journal.days journal.directoryBytes journal.reserveBytes journal.fileBytes journal.retentionSeconds journal.topProcesses journal.pendingSamples journal.maximumFanRpm widget.windowSeconds widget.maximumSamples widget.historyFiles widget.refreshSeconds widget.saveSeconds widget.collectorRetrySeconds widget.collectorStartSeconds'''.split()
INTEGERS = '''revision cpu.maximumWorkers linux.memoryBytes linux.swapBytes linux.jobMemoryBytes linux.tasks linux.jobTasks linux.controlCpuWeight linux.jobOomScore lifecycle.queueMaximum lifecycle.requestBytes journal.directoryBytes journal.reserveBytes journal.fileBytes journal.topProcesses journal.pendingSamples journal.maximumFanRpm widget.maximumSamples widget.historyFiles'''.split()
FIELDS += '''storage.maintenanceSeconds storage.maximumRunSeconds storage.cpuPercent storage.memoryBytes storage.windowsCacheDays storage.windowsCacheMinimumHours storage.dockerDanglingHours storage.dockerBuildCacheBytes storage.dockerImageDays storage.dockerImagesKeep storage.reportDays storage.reportBytes storage.reportFileBytes storage.lockPollMilliseconds'''.split()
INTEGERS += '''storage.memoryBytes storage.dockerBuildCacheBytes storage.dockerImagesKeep storage.reportBytes storage.reportFileBytes'''.split()
FIELDS += ['storage.windowsCacheBatch', 'storage.windowsCacheSeconds']
FIELDS += ['storage.worktreeQuietHours', 'storage.worktreeSeconds', 'storage.trialDays']
INTEGERS += ['storage.windowsCacheBatch']
FIELDS += ['storage.trimMinimumFreeBytes']
INTEGERS += ['storage.trimMinimumFreeBytes']


def load(path=PATH):
    raw = Path(path).read_bytes()
    value = json.loads(raw)
    if not isinstance(value, dict): raise ValueError('Workload policy must be an object')
    def check(item):
        if isinstance(item, dict) and item:
            for child in item.values(): check(child)
        elif isinstance(item, bool) or not isinstance(item, (int, float)) or not math.isfinite(item) or item <= 0:
            raise ValueError('Workload policy values must be positive finite numbers')
    check(value)
    def flatten(item, prefix=''):
        return {key: number for name, child in item.items() for key, number in
                (flatten(child, prefix+name+'.').items() if isinstance(child, dict) else [(prefix+name, child)])}
    flat = flatten(value)
    if set(flat) != set(FIELDS): raise ValueError('Missing or unknown workload policy fields')
    if any(int(flat[key]) != flat[key] for key in INTEGERS): raise ValueError('Integer policy parameter expected')
    def require(condition):
        if not condition: raise ValueError('Inconsistent workload policy limits')
    cpu, thermal = value['cpu'], value['temperature']
    require(0 < cpu['critical'] <= cpu['ordinaryFloor'] <= cpu['initial'] <= cpu['maximum'])
    require(0 < cpu['resourceFloor'] <= cpu['ordinaryFloor'])
    require(0 < cpu['reductionFactor'] < 1 and 0 < value['windows']['criticalShare'] <= 1)
    # Reject an unrepresentable policy before it replaces a running host's limits.
    for boundary in (min(cpu['critical'], cpu['resourceFloor']), cpu['maximum']):
        properties(quantities(boundary, value['linux']))
    require(thermal['minimumC'] < thermal['backoffAboveC'] < thermal['maximumC'])
    require(value['lifecycle']['sampleSeconds'] < thermal['freshSeconds'] < value['lifecycle']['heartbeatSeconds'])
    require(thermal['freshSeconds'] < thermal['recoverySeconds'])
    require(value['journal']['fileBytes'] <= value['journal']['reserveBytes'] < value['journal']['directoryBytes'])
    require(value['linux']['jobMemoryBytes'] <= value['linux']['memoryBytes'])
    require(value['linux']['jobTasks'] <= value['linux']['tasks'])
    storage = value['storage']
    cpu_quota(storage['cpuPercent'])
    require(storage['windowsCacheMinimumHours'] < storage['windowsCacheDays'] * 24)
    require(storage['windowsCacheMinimumHours'] * 3600 >= storage['maintenanceSeconds'])
    require(storage['reportFileBytes'] <= storage['reportBytes'])
    require(storage['worktreeSeconds'] < storage['maximumRunSeconds'])
    return value, hashlib.sha256(raw).hexdigest()


LIMITS, IDENTITY = load()


class ModeSelection:
    """One user-owned selection shared by WSL, Windows jobs and the widget."""
    def __init__(self, directory):
        self.path = Path(directory) / 'mode'
        self.value = 'guarded'
        self.error = None

    def read(self):
        try:
            value = self.path.read_text(encoding='utf-8-sig').strip()
            if value not in ('guarded', 'unrestricted'):
                raise ValueError('Unknown workload mode')
            self.value, self.error = value, None
        except FileNotFoundError:
            self.value, self.error = 'guarded', None
        except (OSError, ValueError) as error:
            self.error = str(error)
        return self.value


def implementation(directory=None):
    """Identity of executable host inputs, independent of hot numeric settings."""
    directory = Path(directory) if directory is not None else Path(__file__).parent
    digest = hashlib.sha256()
    for name in ('settings.py', 'policy.py', 'capacity.py', 'supervisor.py', 'client.py', 'journal.py', 'cleanup.py', 'fence.py', 'npm-shell', 'docker', 'windows-job.cjs'):
        digest.update(name.encode() + b'\0' + (directory / name).read_bytes() + b'\0')
    return digest.hexdigest()
