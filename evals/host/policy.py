"""Admission policy for a configured development host, separate from Runtime Control."""
import math
from settings import LIMITS

POLICY_REVISION = LIMITS['revision']


class CpuTemperature:
    """User-selected boundary, not a measured BSOD or OEM safety guarantee.

    Keep equivalent to EvaluationJob.CpuTemperature on Windows. Sensor validity
    and freshness belong to the caller; no historical heat latch survives a
    fresh reading at or below the configured boundary.
    """
    def __init__(self, limits=None):
        self.limits = limits or LIMITS
        self.previous = None
        self.throttled = False

    def observe(self, stamp, temperature):
        self.previous = stamp
        self.throttled = temperature > self.limits['temperature']['backoffAboveC']
        return 'temperature-backoff' if self.throttled else None


class Policy:
    def __init__(self, maximum=None, limits=None):
        self.limits = limits or LIMITS
        maximum = self.limits['cpu']['maximum'] if maximum is None else maximum
        if not math.isfinite(maximum) or not self.limits['cpu']['ordinaryFloor'] <= maximum <= self.limits['cpu']['maximum']:
            raise ValueError('CPU ceiling is outside the configured policy')
        self.maximum = maximum
        # Capacity is independent of the temporary thermal cap. Recovering CPU
        # temperature must not leave the queue trapped at a historical quota.
        self.cpus = min(maximum, self.limits['cpu']['initial'])
        self.cool_since = None
        self.last_change = float('-inf')
        self.thermal = CpuTemperature(self.limits)
        self.sensor_deadline = None
        self.sensor_stamp = None
        self.mode = 'guarded'

    def select(self, mode, now):
        if mode not in ('guarded', 'unrestricted'):
            raise ValueError('Unknown workload mode')
        if mode == self.mode: return
        self.mode = mode
        # Returning to guarded mode gives existing work the ordinary sensor
        # recovery allowance. Time spent unrestricted is not sensor failure.
        self.cool_since = self.sensor_stamp = None
        self.sensor_deadline = now + self.limits['temperature']['recoverySeconds']

    def configure(self, limits):
        self.limits = limits
        self.maximum = limits['cpu']['maximum']
        self.cpus = min(self.cpus, self.maximum)
        self.thermal.limits = limits

    def observe(self, now, temperature, age, available, pressure, queued, cpu_busy=None, sample_time=None):
        if self.mode == 'unrestricted':
            return {'policyRevision': self.limits['revision'], 'cpus': None, 'slots': None,
                    'admit': True, 'stop': False, 'reason': None}
        c, t, p = (self.limits[key] for key in ('cpu', 'temperature', 'pressure'))
        reason = None
        reduce = False
        if temperature is None or not math.isfinite(temperature) or not t['minimumC'] <= temperature <= t['maximumC'] or not 0 <= age <= t['freshSeconds']:
            # One missing observation must not destroy accepted work. Keep the
            # original process at minimum capacity while the collector recovers.
            # Only a new valid measurement renews this monotonic deadline.
            recovering = self.sensor_deadline is not None and now < self.sensor_deadline
            self.cool_since = None
            return {'policyRevision': self.limits['revision'], 'cpus': min(self.cpus, c['critical']),
                    'slots': 1, 'admit': False, 'stop': not recovering,
                    'reason': 'sensor-recovering' if recovering else 'temperature-unavailable'}
        else:
            stamp = now - age if sample_time is None else sample_time
            if self.sensor_stamp is None or stamp > self.sensor_stamp:
                self.sensor_stamp = stamp
                self.sensor_deadline = now + t['recoverySeconds'] - age
            # Freshness is the age of this measurement, already checked above.
            # Slow host observations can skip collector samples; treating that
            # gap as stale resets growth forever while valid work is throttled.
            if self.thermal.previous is None or stamp < self.thermal.previous:
                self.cool_since = None
            reason = self.thermal.observe(stamp, temperature)
        if available < p['minimumAvailableBytes']:
            reason, reduce = 'memory-reserve', True
        # CPU PSI includes our own quota waiting; require actual host contention.
        elif (pressure['memory'] > p['memoryPsiPercent'] or pressure['cpu'] > p['cpuPsiPercent'] and (cpu_busy is None or cpu_busy > p['cpuBusyFraction'])):
            reason, reduce = 'resource-pressure', True
        elif pressure['io'] > p['ioPsiPercent']:
            reason = 'io-pressure'
        if reason:
            self.cool_since = None
            if reduce and now - self.last_change >= c['resourceReductionSeconds']:
                self.cpus = min(self.cpus, max(c['resourceFloor'], self.cpus * c['reductionFactor']))
                self.last_change = now
        else:
            if self.cool_since is None: self.cool_since = stamp
            if queued and stamp - self.cool_since >= c['growthSeconds'] and now - self.last_change >= c['growthSeconds']:
                self.cpus = min(self.maximum, max(c['ordinaryFloor'], self.cpus + c['growthStep']))
                self.last_change = now
                self.cool_since = stamp
        cpus = min(self.cpus, c['critical']) if self.thermal.throttled else self.cpus
        # CPU heat never cancels work or closes admission entirely. Resource
        # pressure and missing sensors still have their independent decisions.
        admit = reason is None or reason == 'temperature-backoff'
        slots = max(1, math.ceil(cpus))
        return {'policyRevision': self.limits['revision'], 'cpus': cpus, 'slots': slots,
                'admit': admit, 'reason': reason, 'stop': False}
