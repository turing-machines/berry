"""Admission policy for a configured development host, separate from Machine Control."""
import math

POLICY_REVISION = 5


class CpuTemperature:
    """Host policy, not a measured BSOD boundary or an OEM safety guarantee.

    Keep cancellation equivalent to EvaluationJob.CpuTemperature on Windows.
    Duration advances only with fresh sensor timestamps, never repeated polls.
    """
    def __init__(self):
        self.previous = None
        self.critical_since = None

    def observe(self, stamp, temperature):
        if self.previous is None or not 0 <= stamp - self.previous <= 6:
            self.critical_since = None
        self.previous = stamp
        if temperature >= 103:
            return 'temperature-emergency'
        if temperature > 100:
            if self.critical_since is None: self.critical_since = stamp
            if stamp - self.critical_since >= 15: return 'temperature-critical-sustained'
        else:
            self.critical_since = None
        return None


class Policy:
    def __init__(self, maximum=4.0):
        if not math.isfinite(maximum) or not 1 <= maximum <= 8:
            raise ValueError('CPU ceiling must be between one and eight')
        self.maximum = maximum
        self.cpus = 1.0
        self.cool_since = None
        self.last_change = float('-inf')
        self.observed = False
        self.thermal = CpuTemperature()
        self.hot_since = None
        self.recover_since = None
        self.cooling = False

    def observe(self, now, temperature, age, available, pressure, queued, cpu_busy=None, sample_time=None):
        reason = None
        stop = False
        reduce = False
        thermal_floor = 1.0
        reduction_interval = 10
        if temperature is None or not math.isfinite(temperature) or not 10 <= temperature <= 125 or not 0 <= age <= 6:
            reason, stop = 'temperature-unavailable', True
            self.thermal = CpuTemperature()
            self.hot_since = self.recover_since = None
        else:
            stamp = now if sample_time is None else sample_time
            # A gap is not evidence that the host stayed hot or recovered.
            if self.thermal.previous is None or not 0 <= stamp - self.thermal.previous <= 6:
                self.hot_since = self.recover_since = None
                self.cool_since = None
            reason = self.thermal.observe(stamp, temperature)
            stop = reason is not None
            if temperature >= 90:
                self.cooling = True
                self.recover_since = None
                if self.hot_since is None: self.hot_since = stamp
                reduce = stamp - self.hot_since >= 10
            else:
                self.hot_since = None
                if self.cooling and temperature < 85:
                    if self.recover_since is None: self.recover_since = stamp
                    if stamp - self.recover_since >= 10: self.cooling = False
                else:
                    self.recover_since = None
            if self.cooling and reason is None: reason = 'temperature-cooldown'
        if not stop and available < 4 * 1024**3:
            reason = 'memory-reserve'
            reduce, thermal_floor = True, .25
            reduction_interval = 4
        # CPU PSI includes tasks delayed by our own quota. Treat it as host
        # contention only when /proc/stat also shows scarce CPU capacity.
        elif not stop and (pressure['memory'] > 1 or pressure['cpu'] > 20 and (cpu_busy is None or cpu_busy > .75)):
            reason = 'resource-pressure'
            reduce, thermal_floor = True, .25
            reduction_interval = 4
        elif not stop and pressure['io'] > 10:
            # IO contention closes admission but is not evidence that CPU is
            # saturated. Preserve independent thermal backoff, if present.
            reason = 'io-pressure'
        if reason != 'temperature-unavailable': self.observed = True
        if reason:
            self.cool_since = None
            if reduce and self.observed and now - self.last_change >= reduction_interval:
                # Ordinary thermal backoff keeps one running test usable; it
                # must not collapse to 0.25 CPU on a harmless warm plateau.
                self.cpus = min(self.cpus, max(thermal_floor, self.cpus / 2))
                self.last_change = now
        elif temperature < 80:
            if self.cool_since is None:
                self.cool_since = now
            if queued and now - self.cool_since >= 20 and now - self.last_change >= 20:
                self.cpus = min(self.maximum, self.cpus + .5)
                self.last_change = now
                self.cool_since = now
        else:
            self.cool_since = None
        # Cooling must finish before admission reopens. A burst cannot consume
        # every nominal slot merely because the preceding CPU sample was idle.
        admit = reason is None
        # Fractional CPU time is shared by jobs; it is not a count of indivisible
        # execution slots. The aggregate cgroup still enforces the same quota.
        return {'policyRevision': POLICY_REVISION, 'cpus': self.cpus, 'slots': max(1, math.ceil(self.cpus)),
                'admit': admit, 'reason': reason, 'stop': stop}
