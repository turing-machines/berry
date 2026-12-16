import importlib.machinery
from pathlib import Path
import unittest
import os
import tempfile
import runpy
import asyncio
import time
from types import SimpleNamespace
from unittest.mock import patch, Mock, AsyncMock
from policy import Policy, CpuTemperature, POLICY_REVISION
from journal import retain
import client
import copy
import json
from settings import LIMITS, load, implementation
from supervisor import Host, atomic

docker = importlib.machinery.SourceFileLoader('workload_docker', str(Path(__file__).with_name('docker'))).load_module()


class HeartbeatPublicationTests(unittest.TestCase):
    def test_transient_windows_reader_keeps_previous_complete_heartbeat(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'host.json'
            path.write_text('{"session":"previous"}')
            replace = os.replace
            observations = []
            def publish(source, destination):
                observations.append(json.loads(path.read_text()))
                if len(observations) < 3:
                    raise PermissionError('Windows reader denies delete sharing')
                replace(source, destination)
            with patch('supervisor.os.replace', side_effect=publish), patch('supervisor.time.sleep') as wait:
                atomic(path, {'session': 'current'})
            self.assertEqual(observations, [{'session': 'previous'}]*3)
            self.assertEqual(json.loads(path.read_text()), {'session': 'current'})
            self.assertEqual(wait.call_count, 2)

    def test_persistent_denial_is_bounded_and_keeps_previous_heartbeat(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'host.json'
            original = '{"session":"previous"}'
            path.write_text(original)
            with patch('supervisor.os.replace', side_effect=PermissionError('denied')) as replace, patch('supervisor.time.sleep') as wait:
                with self.assertRaises(PermissionError):
                    atomic(path, {'session': 'current'})
            self.assertEqual(replace.call_count, 9)
            self.assertEqual([call.args[0] for call in wait.call_args_list], [0.025]*8)
            self.assertEqual(path.read_text(), original)

    def test_other_io_failures_are_not_retried(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'host.json'
            with patch('supervisor.os.replace', side_effect=OSError('disk failure')), patch('supervisor.time.sleep') as wait:
                with self.assertRaises(OSError):
                    atomic(path, {'session': 'current'})
                wait.assert_not_called()


class HeartbeatLifetimeTests(unittest.IsolatedAsyncioTestCase):
    async def test_locked_status_does_not_stop_admitted_work_and_publication_recovers(self):
        with tempfile.TemporaryDirectory() as directory:
            host = Host.__new__(Host)
            host.directory = Path(directory)
            host.socket = host.directory/'host.sock'
            host.session, host.implementation = 'original-owner', 'current'
            host.limits = copy.deepcopy(LIMITS)
            host.limits['lifecycle']['sampleSeconds'] = .001
            host.policy = SimpleNamespace(maximum=8, mode='unrestricted')
            host.mode = SimpleNamespace(error=None)
            host.policy_identity = 'current'
            host.config = {'powershell': 'controlled'}
            host.active, host.queue = {'accepted': {'cancel': False}}, []
            host.last_busy = time.monotonic()
            host.changed = asyncio.Event()
            host.failure, host.heartbeat_blocked = None, None
            host.record, host.events = Mock(), Mock()
            host.accept, host.command, host.cancel = AsyncMock(), AsyncMock(), AsyncMock()
            host.evidence = AsyncMock(return_value={})
            host.select_mode, host.apply_capacity = Mock(), Mock()
            async def watch():
                await asyncio.Event().wait()
            host.watch_mode = watch
            observations = []
            def observe():
                observations.append(json.loads((host.directory/'host.json').read_text()))
                if len(observations) == 4:
                    host.active.clear()
                    host.last_busy = 0
                return {'stop': False, 'admit': True, 'slots': None, 'cpus': None, 'reason': 'unrestricted'}
            host.observe = observe
            def publish(path, value):
                if 'decision' in value and len(observations) <= 2:
                    raise PermissionError('Windows reader denies replacement beyond the atomic retry allowance')
                atomic(path, value)
            # This witness exercises publication denial and host lifetime.
            # Disk flush latency is not part of its controlled interleaving.
            with patch('supervisor.atomic', side_effect=publish), patch('supervisor.os.fsync'):
                await asyncio.wait_for(host.run(), 5)
            self.assertEqual(len(observations), 4)
            self.assertEqual(observations[1], observations[0])
            self.assertEqual(observations[3]['active'], ['accepted'])
            host.cancel.assert_not_called()
            self.assertTrue(json.loads((host.directory/'host.json').read_text())['stopped'])
            self.assertFalse(host.socket.exists())
            host.events.close.assert_called_once()
            events = [call.args[0] for call in host.record.call_args_list]
            self.assertEqual(events.count('heartbeat-publication-blocked'), 1)
            self.assertEqual(events.count('heartbeat-publication-resumed'), 1)


class PolicyTests(unittest.TestCase):
    def sample(self, policy, now=0, temperature=60, age=1, available=20*1024**3, pressure=None, queued=True, cpu_busy=.9, sample_time=None):
        return policy.observe(now, temperature, age, available, pressure or {'cpu':0,'memory':0,'io':0}, queued, cpu_busy, sample_time)

    def test_quota_induced_cpu_pressure_is_not_host_saturation(self):
        decision = self.sample(Policy(), pressure={'cpu':50,'memory':0,'io':0}, cpu_busy=.1)
        self.assertTrue(decision['admit'])
        self.assertEqual(decision['cpus'], 2)

    def test_all_valid_cpu_readings_through_105_have_identical_decisions(self):
        # Includes former warm, critical and immediate thresholds and a long
        # plateau. Warm readings must affect neither growth nor admission.
        for temperature in [10, 60, 80, 90, 95, 98, 100, 103, 104.999, 105]:
            cold, warm = Policy(), Policy()
            for now in range(0, 3602, 2):
                self.assertEqual(self.sample(warm, now, temperature), self.sample(cold, now, 60))
            self.assertEqual(warm.cpus, LIMITS['cpu']['maximum'])

    def test_gradual_growth_needs_fresh_samples_and_is_bounded(self):
        policy = Policy()
        for now in range(0, 10, 2): self.assertEqual(self.sample(policy, now, 105)['cpus'], 2)
        self.assertEqual(self.sample(policy, 10, 105)['cpus'], 2.5)
        for now in range(12, 1000, 2): self.sample(policy, now, 105)
        self.assertEqual(policy.cpus, LIMITS['cpu']['maximum'])

    def test_strict_boundary_backs_off_without_cancellation(self):
        for temperature in [105.001, 106, 110, 125]:
            policy = Policy(); policy.cpus = 4
            for now in range(0, 3602, 2):
                decision = self.sample(policy, now, temperature)
                self.assertTrue(decision['admit']); self.assertFalse(decision['stop'])
                self.assertEqual(decision['reason'], 'temperature-backoff')
                self.assertEqual(decision['cpus'], .25); self.assertEqual(decision['slots'], 1)
            self.assertEqual(policy.cpus, 4)

    def test_return_to_105_restores_capacity_immediately_without_latch(self):
        for temperature in [60, 95, 100, 104.999, 105]:
            policy = Policy(); policy.cpus = 4
            for now in range(0, 100, 2): self.sample(policy, now, 106)
            decision = self.sample(policy, 100, temperature)
            self.assertIsNone(decision['reason']); self.assertEqual(decision['cpus'], 4)
            self.assertEqual(decision['slots'], 4); self.assertTrue(decision['admit'])
            self.assertFalse(decision['stop'])

    def test_oscillation_has_no_delayed_thermal_effect_below_boundary(self):
        policy = Policy(); policy.cpus = 4
        for now in range(100):
            hot = now%2 == 0
            decision = self.sample(policy, now, 105.001 if hot else 105)
            self.assertEqual(decision['cpus'], .25 if hot else 4)
            self.assertEqual(decision['slots'], 1 if hot else 4)
            self.assertFalse(decision['stop']); self.assertTrue(decision['admit'])

    def test_resource_pressure_still_closes_admission_during_and_after_heat(self):
        for pressure in [{'cpu':0,'io':20,'memory':0}, {'cpu':0,'io':0,'memory':2}]:
            policy = Policy(); policy.cpus = 4
            for now in range(0, 30, 2):
                decision = self.sample(policy, now, 106, pressure=pressure)
                self.assertFalse(decision['admit']); self.assertFalse(decision['stop'])
                self.assertEqual(decision['cpus'], .25)
            decision = self.sample(policy, 30, 105, pressure=pressure)
            self.assertFalse(decision['admit']); self.assertFalse(decision['stop'])
            self.assertEqual(decision['cpus'], .25 if pressure['memory'] else 4)

    def test_io_pressure_does_not_starve_cpu(self):
        policy = Policy(); policy.cpus = 4
        for now in range(0, 62, 2):
            decision = self.sample(policy, now, 105, pressure={'cpu':0,'io':20,'memory':0})
            self.assertEqual(decision['cpus'], 4); self.assertEqual(decision['reason'], 'io-pressure')
            self.assertFalse(decision['admit']); self.assertFalse(decision['stop'])

    def test_fractional_quota_allows_shared_slots_without_raising_budget(self):
        for cpus, slots in [(1,1),(1.25,2),(1.5,2),(2,2),(2.25,3),(3,3),(4,4)]:
            policy = Policy(); policy.cpus = cpus
            decision = self.sample(policy, temperature=105)
            self.assertEqual(decision['slots'], slots); self.assertEqual(decision['cpus'], cpus)

    def test_initial_capacity_respects_small_ceiling_and_sensor_time(self):
        self.assertEqual(Policy(1).cpus, 1)
        policy = Policy()
        for now in range(100):
            self.assertEqual(self.sample(policy, now, 105, sample_time=0)['cpus'], 2)
        self.assertEqual(self.sample(policy, 100, 105, sample_time=20)['cpus'], 2.5)

    def test_slow_host_observation_does_not_starve_fresh_recovery(self):
        policy = Policy()
        # A real resource shortage reduced capacity before this observation.
        policy.cpus = .25
        for now in [0, 6.1, 12.2, 18.3, 24.4]:
            decision = self.sample(policy, now, 88, age=1, sample_time=1000+now,
                                   pressure={'cpu':70,'memory':0,'io':0}, cpu_busy=.04)
            self.assertTrue(decision['admit']); self.assertIsNone(decision['reason'])
        self.assertEqual(decision['cpus'], 1.5)
        missing = self.sample(policy, 31, 88, age=7, sample_time=1024.4)
        self.assertEqual(missing['cpus'], .25)
        self.assertFalse(missing['admit'])
        self.assertEqual(self.sample(policy, 32, 88, age=0, sample_time=1032)['cpus'], 1.5)
        self.assertEqual(self.sample(policy, 33, 88, age=0, sample_time=1033)['cpus'], 1.5)

    def test_missing_stale_future_zero_and_nan_sensor_stop(self):
        for temp, age in [(None,1),(0,1),(float('nan'),1),(float('inf'),1),(126,1),(105,7),(105,-1)]:
            with self.subTest(temp=temp, age=age):
                decision = self.sample(Policy(), temperature=temp, age=age)
                self.assertFalse(decision['admit']); self.assertTrue(decision['stop'])
                self.assertEqual(decision['reason'], 'temperature-unavailable')

    def test_recorded_6110ms_gap_keeps_original_work_at_minimum_capacity(self):
        policy = Policy(); policy.cpus = 8
        self.sample(policy, now=0, age=0, sample_time=100)
        gap = self.sample(policy, now=6.110, age=6.110, sample_time=100)
        self.assertEqual((gap['reason'], gap['admit'], gap['stop'], gap['cpus']),
                         ('sensor-recovering', False, False, .25))
        recovered = self.sample(policy, now=7, age=0, sample_time=107)
        self.assertFalse(recovered['stop']); self.assertTrue(recovered['admit'])
        self.assertEqual(recovered['cpus'], 8)

    def test_missing_invalid_and_duplicate_samples_cannot_extend_recovery(self):
        for value, age in [(None, 0), (float('nan'), 0), (60, float('inf')), (60, -1), (0, 0)]:
            policy = Policy()
            self.sample(policy, now=0, age=2, sample_time=100)
            for now in [3, 6.1, 20, 27.999]:
                decision = self.sample(policy, now=now, temperature=value, age=age, sample_time=100)
                self.assertFalse(decision['stop']); self.assertFalse(decision['admit'])
            self.assertTrue(self.sample(policy, now=28, temperature=value, age=age, sample_time=100)['stop'])
        policy = Policy()
        self.sample(policy, now=0, age=0, sample_time=100)
        for now in range(1, 7): self.sample(policy, now=now, age=now, sample_time=100)
        self.assertTrue(self.sample(policy, now=30, age=30, sample_time=100)['stop'])

    def test_new_fresh_measurement_rearms_only_its_own_deadline(self):
        policy = Policy()
        self.sample(policy, now=0, age=0, sample_time=100)
        self.sample(policy, now=25, age=0, sample_time=125)
        self.assertFalse(self.sample(policy, now=40, temperature=None)['stop'])
        self.assertTrue(self.sample(policy, now=55, temperature=None)['stop'])

    def test_memory_and_pressure_prevent_growth(self):
        for available, pressure in [(1024**3, None),(20*1024**3, {'cpu':21,'io':0,'memory':0}),
                                    (20*1024**3, {'cpu':0,'io':0,'memory':2})]:
            decision = self.sample(Policy(), temperature=105, available=available, pressure=pressure)
            self.assertFalse(decision['admit']); self.assertLess(decision['cpus'], 2)


class HostTemperatureTests(unittest.TestCase):
    def test_gpu_telemetry_never_changes_cpu_admission_capacity_or_lifetime(self):
        # Exercise the host reader too: the former GPU cancellation lived here,
        # outside Policy. No physical heating or privileged host is needed.
        for cpu in [60, 105, 105.001]:
            baseline = None
            for gpu in [None, 0, 60, 78, 100, 125, 'unknown', float('nan'), float('inf')]:
                with self.subTest(cpu=cpu, gpu=gpu):
                    host = Host.__new__(Host)
                    host.limits, host.policy_identity = load()
                    host.policy = Policy(limits=host.limits)
                    host.policy.cpus = 4
                    host.directory = Path('/fixture')
                    host.session = 'test-session'
                    host.policy_error = host.last_sensor = host.previous_cpu = None
                    host.queue, host.active = [object()], {}
                    receipt = {'unixMs': 100000, 'cpuC': cpu, 'cpuTemperatureValid': True,
                               'hostSession': host.session}
                    if gpu is not None: receipt['gpuLenovoC'] = gpu
                    def read(path, *args, **kwargs):
                        if path == host.directory/'latest.json': return json.dumps(receipt)
                        if str(path) == '/proc/meminfo': return 'MemAvailable: 20971520 kB\n'
                        if str(path) == '/proc/stat': return 'cpu 1 0 0 9 0 0 0 0\n'
                        if path.parent == Path('/proc/pressure'): return 'some avg10=0 avg60=0 avg300=0 total=0\n'
                        raise AssertionError(path)
                    with patch.object(Path, 'read_text', read), patch('supervisor.load', return_value=(host.limits, host.policy_identity)), patch('supervisor.time.time', return_value=100), patch('supervisor.time.monotonic', return_value=0):
                        observed = host.observe()
                    decision = {key: observed[key] for key in ['admit', 'stop', 'reason', 'cpus', 'slots']}
                    self.assertTrue(decision['admit'])
                    self.assertFalse(decision['stop'])
                    self.assertEqual(decision['cpus'], .25 if cpu > 105 else 4)
                    if baseline is None: baseline = decision
                    self.assertEqual(decision, baseline)


class PolicyUpdateTests(unittest.TestCase):
    def test_live_policy_update_preserves_capacity_and_changes_boundary(self):
        policy = Policy(); policy.cpus = 4
        pressure = {'cpu':0,'memory':0,'io':0}
        self.assertEqual(policy.observe(0, 106, 0, 20*1024**3, pressure, True)['cpus'], .25)
        limits = copy.deepcopy(LIMITS)
        limits['cpu']['maximum'] = 3
        limits['temperature']['backoffAboveC'] = 110
        policy.configure(limits)
        decision = policy.observe(2, 106, 0, 20*1024**3, pressure, True)
        self.assertEqual(decision['cpus'], 3); self.assertIsNone(decision['reason'])
        limits['temperature']['backoffAboveC'] = 105
        policy.configure(limits)
        self.assertEqual(policy.observe(4, 106, 0, 20*1024**3, pressure, True)['cpus'], .25)
        self.assertEqual(policy.observe(6, 105, 0, 20*1024**3, pressure, True)['cpus'], 3)

    def test_invalid_parameter_document_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'limits.json'
            for key,value in [('maximum', 0), ('maximum', float('nan')), ('critical', 3), ('initial', True)]:
                limits = copy.deepcopy(LIMITS); limits['cpu'][key] = value
                path.write_text(json.dumps(limits))
                with self.assertRaises((ValueError, AssertionError)): load(path)

    def test_unrepresentable_resource_limits_are_rejected_before_reload(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'limits.json'
            limits = copy.deepcopy(LIMITS); del limits['pressure']['memoryPsiPercent']
            path.write_text(json.dumps(limits))
            with self.assertRaises(ValueError): load(path)
            limits = copy.deepcopy(LIMITS); limits['linux']['tasks'] = 1.5
            path.write_text(json.dumps(limits))
            with self.assertRaises(ValueError): load(path)
            for section, name, value in [('cpu', 'critical', .000099), ('cpu', 'resourceFloor', .000099),
                                         ('cpu', 'maximum', 214748.3648), ('storage', 'cpuPercent', .009)]:
                limits = copy.deepcopy(LIMITS)
                limits[section][name] = value
                path.write_text(json.dumps(limits))
                with self.assertRaises(ValueError): load(path)

    def test_non_object_policy_update_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'limits.json'
            for value in [1, [], None, 'invalid']:
                path.write_text(json.dumps(value))
                with self.assertRaises(ValueError): load(path)

    def test_new_submission_waits_for_old_queue_without_mutating_it(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            receipt = Path(directory)/'host.json'
            old = {'decision': {'policyRevision': 3}, 'active': ['original'], 'queued': 2}
            receipt.write_text(json.dumps(old))
            def finish(_):
                self.assertEqual(json.loads(receipt.read_text()), old)
                receipt.write_text(json.dumps({'stopped': True}))
            with patch.object(client.subprocess, 'run') as state, patch.object(client.time, 'sleep', side_effect=finish) as wait:
                state.return_value.returncode = 0
                client.wait_for_policy({'windowsDirectory': directory, 'bin': str(Path(__file__).parent)})
                wait.assert_called_once_with(1)

    def test_control_command_deadline_refuses_submission_without_retry(self):
        run = client.subprocess.run
        for stage in ['drain', 'start']:
            with self.subTest(stage=stage), tempfile.TemporaryDirectory() as directory:
                receipt = Path(directory)/'host.json'
                receipt.write_text(json.dumps({'stopped': stage == 'start'}))
                config = {'version': 1, 'windowsDirectory': directory, 'bin': str(Path(__file__).parent),
                          'socket': str(Path(directory)/'host.sock'), 'wsl': 'controlled', 'distribution': 'fixture'}
                connection = Mock()
                connection.connect.side_effect = [FileNotFoundError(), AssertionError('Timed-out start must not reconnect')]
                def command(argv, **options):
                    result = run([client.sys.executable, '-c', 'import time; time.sleep(.25)'], **options)
                    receipt.write_text(json.dumps({'stopped': True}))
                    return result
                with patch.object(client, 'configured', return_value=config), patch.object(client, 'inside', return_value=False), \
                     patch.object(client.socket, 'socket', return_value=connection), \
                     patch.dict(client.LIMITS['lifecycle'], commandSeconds=.05), \
                     patch.object(client.subprocess, 'run', side_effect=command) as control:
                    with self.assertRaises(client.subprocess.TimeoutExpired) as expired:
                        client.run(['must-not-run'])
                    self.assertLessEqual(expired.exception.timeout, .05)
                    control.assert_called_once()
                    connection.sendall.assert_not_called()

    def test_a_receipt_torn_by_a_crash_names_no_owner(self):
        # A host crash kept host.json's size and lost its contents (2026-10-16).
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory)/'host.json').write_bytes(b'\0' * 3081)
            with patch.object(client.time, 'sleep') as wait:
                client.wait_for_policy({'windowsDirectory': directory, 'bin': str(Path(__file__).parent)})
                wait.assert_not_called()

    def test_a_published_receipt_reached_the_disk_before_its_name(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(os, 'fsync', wraps=os.fsync) as durable:
            atomic(Path(directory)/'host.json', {'implementation': 'current'})
            durable.assert_called_once()
            self.assertEqual(json.loads((Path(directory)/'host.json').read_text()), {'implementation': 'current'})

    def test_checkout_changes_do_not_require_a_different_installed_host(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory)/'host.json').write_text(json.dumps({'implementation': 'installed-owner'}))
            with patch.object(client, 'implementation', return_value='installed-owner') as identity, patch.object(client.time, 'sleep') as wait:
                client.wait_for_policy({'windowsDirectory': directory, 'bin': '/installed-owner'})
                identity.assert_called_once_with('/installed-owner')
                wait.assert_not_called()

    def test_same_policy_revision_does_not_claim_new_executable_code(self):
        with tempfile.TemporaryDirectory() as directory:
            receipt = Path(directory)/'host.json'
            old = {'decision': {'policyRevision': POLICY_REVISION}, 'implementation': 'older-code', 'active': ['original'], 'queued': 2}
            receipt.write_text(json.dumps(old))
            def retire(_):
                self.assertEqual(json.loads(receipt.read_text()), old)
                receipt.write_text(json.dumps({'stopped': True}))
            with patch.object(client.subprocess, 'run') as state, patch.object(client.time, 'sleep', side_effect=retire) as wait:
                state.return_value.returncode = 0
                client.wait_for_policy({'windowsDirectory': directory, 'bin': str(Path(__file__).parent)})
                wait.assert_called_once_with(1)

    def test_missing_stopped_current_and_dead_hosts_do_not_block_startup(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            config = {'windowsDirectory': directory, 'bin': str(Path(__file__).parent)}; receipt = Path(directory)/'host.json'
            with patch.object(client.time, 'sleep') as wait, patch.object(client.subprocess, 'run') as state:
                state.return_value.returncode = 3
                client.wait_for_policy(config)
                for host in [{'stopped': True}, {'implementation': implementation(), 'decision': {'policyRevision': POLICY_REVISION}}, {'decision': {'policyRevision': 3}}]:
                    receipt.write_text(json.dumps(host)); client.wait_for_policy(config)
                wait.assert_not_called()
                state.assert_called_once()

    def test_unknown_startup_revision_waits_for_first_policy_receipt(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            receipt = Path(directory)/'host.json'; receipt.write_text('{}')
            def ready(_): receipt.write_text(json.dumps({'implementation': implementation(), 'decision': {'policyRevision': POLICY_REVISION}}))
            with patch.object(client.subprocess, 'run') as state, patch.object(client.time, 'sleep', side_effect=ready) as wait:
                state.return_value.returncode = 0
                client.wait_for_policy({'windowsDirectory': directory, 'bin': str(Path(__file__).parent)})
                wait.assert_called_once_with(1)

    def test_qualified_handover_admits_without_draining_but_cannot_authorize_later_code(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root/'host.json').write_text(json.dumps({'implementation':'original'}))
            (root/'compatibility.json').write_text(json.dumps({'installed':'current','accepted':['original']}))
            config = {'windowsDirectory':directory,'bin':directory}
            with patch.object(client, 'implementation', return_value='current'), patch.object(client.time, 'sleep') as wait:
                client.wait_for_policy(config)
                wait.assert_not_called()
            def stop(_): (root/'host.json').write_text(json.dumps({'stopped':True}))
            with patch.object(client, 'implementation', return_value='later'), patch.object(client.subprocess, 'run') as state, patch.object(client.time, 'sleep', side_effect=stop) as wait:
                state.return_value.returncode=0
                client.wait_for_policy(config)
                wait.assert_called_once_with(1)


class DockerTests(unittest.TestCase):
    env = {'BERRY_WORKLOAD_ID':'test', 'BERRY_WORKLOAD_DOCKER_HOST':'unix:///var/run/docker-native.sock'}

    def test_package_with_private_home_uses_installed_mode_and_exact_cgroup(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            wrapper = root/'docker'
            wrapper.write_bytes(Path(docker.__file__).read_bytes())
            with patch.object(docker, '__file__', str(wrapper)):
                docker.install({'dockerHost': self.env['BERRY_WORKLOAD_DOCKER_HOST'],
                                'windowsDirectory': directory, 'unrelated': 'not-published'}, link=root/'bin/docker')
            self.assertEqual((root/'bin/docker').resolve(), wrapper)
            self.assertEqual(set(json.loads((root/'daemon.json').read_text())), {'dockerHost', 'windowsDirectory'})
            identifier = 'a'*32
            read = Path.read_text
            def read_path(path, *args, **kwargs):
                return '0::/berry-workloads.service/work/'+identifier+'\n' if str(path) == '/proc/self/cgroup' else read(path, *args, **kwargs)
            environment = {'HOME': str(root/'private-home'), 'BERRY_WORKLOAD_CONFIG': str(root/'unrelated-config')}
            for mode in ('guarded', 'unrestricted'):
                (root/'mode').write_text(mode)
                with self.subTest(mode=mode), patch.dict(os.environ, environment, clear=True), \
                        patch.object(Path, 'read_text', read_path), patch('sys.argv', [str(wrapper), 'run', 'image']), \
                        patch('os.execve') as execute:
                    runpy.run_path(str(wrapper), run_name='__main__')
                    command, arguments, actual = execute.call_args.args
                    self.assertEqual(command, '/usr/bin/docker')
                    self.assertIn('--label=berry.workload='+identifier, arguments)
                    self.assertEqual('--pull=never' in arguments, mode == 'guarded')
                    self.assertEqual(actual['DOCKER_HOST'], self.env['BERRY_WORKLOAD_DOCKER_HOST'])

    def test_new_container_gets_shared_parent_and_exact_owner(self):
        args = docker.guarded(['container','run','--rm','alpine','true'], self.env)
        self.assertEqual(args[:4], ['container','run','--cgroup-parent=berry-workloads.slice','--label=berry.workload=test'])

        create = docker.guarded(['create', '--pull=never', '-i', 'image'], self.env)
        self.assertEqual(create, ['create', *args[2:4], '--pull=never', '-i', 'image'])
        for override in ('--pull=missing', '--pull=always', '--gpus=all', '--cgroup-parent=other'):
            with self.subTest(override=override), self.assertRaises(ValueError):
                docker.guarded(['create', '--pull=never', override, 'image'], self.env)

    def test_unrestricted_local_containers_keep_live_parent_and_cancellation_owner(self):
        args = docker.guarded(['container','run','--gpus=all','--privileged','alpine','true'], self.env, True)
        self.assertEqual(args, ['container','run','--cgroup-parent=berry-workloads.slice','--label=berry.workload=test','--gpus=all','--privileged','alpine','true'])
        self.assertEqual(docker.guarded(['create','alpine'], self.env, True)[1:3], ['--cgroup-parent=berry-workloads.slice','--label=berry.workload=test'])
        for args in [['compose','ps'],['pull','alpine'],['--host','tcp://remote','run','alpine'],['run','--cgroup-parent=explicit','alpine']]:
            self.assertEqual(docker.guarded(args, self.env, True), args)
        for env in [dict(self.env, DOCKER_HOST='unix:///other'), dict(self.env, DOCKER_CONTEXT='other')]:
            self.assertEqual(docker.guarded(['run','alpine'], env, True), ['run','alpine'])

    def test_image_builds_require_gitea_in_both_modes_before_dispatch(self):
        commands = [['build', '.'], ['image', 'build', '.'], ['builder', 'build', '.'],
                    ['--context', 'local', 'buildx', '--builder', 'selected', 'build', '.'],
                    ['--host=unix:///daemon', 'buildx', 'bake'], ['buildx', 'create'],
                    ['buildx', 'inspect', '--bootstrap'], ['buildx', 'replay', 'build', 'record'],
                    ['buildx', 'dap', 'build'], ['commit', 'container'], ['container', 'commit', 'container'],
                    ['compose', '-f', 'fixture.yaml', 'up', '-d'], ['compose', 'run', 'app'],
                    ['compose', 'create'], ['compose', 'watch'], ['compose', 'build']]
        for mode in (False, True):
            for args in commands:
                with self.subTest(mode=mode, args=args), \
                        patch.object(docker.subprocess, 'check_output') as dispatch:
                    with self.assertRaisesRegex(ValueError, 'CI-only'):
                        docker.guarded(args, dict(self.env, CI='true'), mode)
                    dispatch.assert_not_called()
        self.assertEqual(docker.guarded(['buildx', 'build', '.'], dict(self.env, GITEA_ACTIONS='true'), True), ['buildx', 'build', '.'])
        with self.assertRaises(ValueError): docker.guarded(['build', '.'], dict(self.env, GITEA_ACTIONS='true'))
        with self.assertRaisesRegex(ValueError, 'CI-only'): docker.guarded(['build', '.'], self.env, True)

    def test_terminal_cli_preserves_nonbuild_commands_and_refuses_implicit_builds(self):
        for args in [['version'], ['buildx', 'version'], ['compose', 'config'], ['run', 'image', 'build']]:
            with self.subTest(args=args), patch.object(Path, 'read_text', return_value='0::/user.slice/session.scope\n'), \
                    patch('sys.argv', ['docker', *args]), patch('os.execve') as execute, self.assertRaises(SystemExit) as stopped:
                runpy.run_path(docker.__file__, run_name='__main__')
            self.assertEqual(stopped.exception.code, 0)
            self.assertEqual(execute.call_args.args[1], ['docker', *args])
        with patch.object(Path, 'read_text', return_value='0::/user.slice/session.scope\n'), \
                patch.dict(os.environ, {}, clear=True), patch('sys.argv', ['docker', 'build', '.']), \
                patch('os.execve') as execute, patch('sys.stderr'), self.assertRaises(SystemExit) as stopped:
            runpy.run_path(docker.__file__, run_name='__main__')
        self.assertEqual(stopped.exception.code, 125)
        execute.assert_not_called()

    def test_unqualified_paths_refuse_before_dispatch(self):
        for args in [['run','--gpus=all','image'],['run','--privileged','image'],['run','--cgroup-parent=other','image'],
                     ['--host','tcp://remote','run','image'],['build','.'],['image','build','.'],['image','pull','image'],['compose','up']]:
            with self.subTest(args=args), self.assertRaises(ValueError): docker.guarded(args, self.env)
        with self.assertRaises(ValueError): docker.guarded(['run','image'], dict(self.env, DOCKER_HOST='unix:///other'))
        with self.assertRaises(ValueError): docker.guarded(['run','image'], dict(self.env, DOCKER_CONTEXT='other'))

    def test_start_and_exec_require_exact_owned_container(self):
        import json
        owned = {'HostConfig':{'CgroupParent':'berry-workloads.slice'},'Config':{'Labels':{'berry.workload':'test'}}}
        with patch.object(docker.subprocess, 'check_output', return_value=json.dumps([owned])):
            self.assertEqual(docker.guarded(['start','-a','owned'], self.env), ['start','-a','owned'])
            self.assertEqual(docker.guarded(['exec','-u','0','owned','true'], self.env), ['exec','-u','0','owned','true'])
        owned['Config']['Labels']['berry.workload'] = 'another'
        with patch.object(docker.subprocess, 'check_output', return_value=json.dumps([owned])):
            with self.assertRaises(ValueError): docker.guarded(['start','another'], self.env)


class JournalTests(unittest.TestCase):
    def test_event_writer_enforces_retention_and_refuses_unretainable_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            host = Host.__new__(Host)
            host.directory = Path(directory)
            host.session = 'retention-test'
            host.limits = copy.deepcopy(LIMITS)
            host.limits['journal'].update(directoryBytes=2000, reserveBytes=1000, fileBytes=1000)
            host.event_bytes = 0
            current, old = host.directory/'events-current.jsonl', host.directory/'events-old.jsonl'
            old.write_bytes(b'x'*1000)
            (host.directory/'windows-current.jsonl').write_bytes(b'x'*800)
            with current.open('x') as events:
                host.events = events
                host.record('accepted', job='owned')
                self.assertFalse(old.exists())
                self.assertEqual(json.loads(current.read_text())['job'], 'owned')
                with self.assertRaises(RuntimeError):
                    host.record('unretainable', evidence='x'*200)
            self.assertTrue(current.exists())

    def test_collector_can_retire_a_file_between_enumeration_and_stat(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            current = directory/'events-current.jsonl'
            current.write_bytes(b'x'*100)
            with patch.object(Path, 'glob', return_value=iter([directory/'gone.jsonl', current])):
                retain(directory, current, maximum=150, reserve=0)
            self.assertTrue(current.exists())

    def test_collector_can_retire_a_file_before_linux_unlinks_it(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            current, old = directory/'events-current.jsonl', directory/'old.jsonl'
            for path in [current, old]: path.write_bytes(b'x'*100)
            unlink = Path.unlink
            def retired(path):
                unlink(path)
                raise FileNotFoundError(path)
            with patch.object(Path, 'unlink', retired):
                retain(directory, current, maximum=150, reserve=0)
            self.assertTrue(current.exists())
            self.assertFalse(old.exists())

    def test_other_retirement_failures_still_refuse_an_exceeded_bound(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            current = directory/'events-current.jsonl'
            for path in [current, directory/'old.jsonl']: path.write_bytes(b'x'*100)
            with patch.object(Path, 'unlink', side_effect=PermissionError):
                with self.assertRaises(RuntimeError): retain(directory, current, maximum=150, reserve=0)

    def test_age_and_byte_retention_preserve_open_files_and_unrelated_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            for name in ['old.jsonl','recent.jsonl','events-current.jsonl','windows-current.jsonl','other.txt']:
                (directory/name).write_bytes(b'x'*100)
            os.utime(directory/'old.jsonl', (0,0))
            retain(directory, directory/'events-current.jsonl', maximum=250, reserve=0)
            self.assertFalse((directory/'old.jsonl').exists())
            self.assertFalse((directory/'recent.jsonl').exists())
            self.assertTrue((directory/'events-current.jsonl').exists())
            self.assertTrue((directory/'windows-current.jsonl').exists())
            self.assertTrue((directory/'other.txt').exists())
            with self.assertRaises(RuntimeError): retain(directory, directory/'events-current.jsonl', maximum=100, reserve=0)


if __name__ == '__main__': unittest.main()
