import importlib.machinery
from pathlib import Path
import unittest
import os
import tempfile
from unittest.mock import patch
from policy import Policy, CpuTemperature
from journal import retain
import client

docker = importlib.machinery.SourceFileLoader('workload_docker', str(Path(__file__).with_name('docker'))).load_module()


class PolicyTests(unittest.TestCase):
    def sample(self, policy, now=0, temperature=60, age=1, available=20*1024**3, pressure=None, queued=True, cpu_busy=.9, sample_time=None):
        return policy.observe(now, temperature, age, available, pressure or {'cpu':0,'memory':0,'io':0}, queued, cpu_busy, sample_time)

    def test_quota_induced_cpu_pressure_is_not_host_saturation(self):
        decision = self.sample(Policy(), pressure={'cpu':50,'memory':0,'io':0}, cpu_busy=.1)
        self.assertTrue(decision['admit'])
        self.assertEqual(decision['cpus'], 1)

    def test_gradual_growth_needs_continuous_cooling_and_is_bounded(self):
        policy = Policy(3)
        for now in range(0, 20, 2): self.assertEqual(self.sample(policy, now)['cpus'], 1)
        self.assertEqual(self.sample(policy, 20)['cpus'], 1.5)
        self.sample(policy, 21, 81)
        for now in range(22, 42, 2): self.assertEqual(self.sample(policy, now)['cpus'], 1.5)
        for now in range(42, 1000, 2): self.sample(policy, now)
        self.assertEqual(policy.cpus, 3)

    def test_warm_plateau_does_not_abort_starve_or_block_tests(self):
        policy = Policy(3); policy.cpus = 3
        for now in range(0, 3600, 2):
            decision = self.sample(policy, now, 85)
            self.assertTrue(decision['admit']); self.assertFalse(decision['stop'])
            self.assertEqual(decision['cpus'], 3)

    def test_sustained_heat_backs_off_but_keeps_a_running_test_usable(self):
        policy = Policy(); policy.cpus = 4
        for now in range(0, 10, 2):
            decision = self.sample(policy, now, 90)
            self.assertEqual(decision['cpus'], 4)
            self.assertFalse(decision['admit']); self.assertFalse(decision['stop'])
        self.assertEqual(self.sample(policy, 10, 90)['cpus'], 2)
        for now in range(12, 62, 2):
            decision = self.sample(policy, now, 90)
            self.assertGreaterEqual(decision['cpus'], 1)
            self.assertFalse(decision['stop'])
        self.assertEqual(decision['cpus'], 1)
        for now in range(62, 72, 2): self.assertFalse(self.sample(policy, now, 84)['admit'])
        self.assertTrue(self.sample(policy, 72, 84)['admit'])

    def test_brief_spike_cannot_halve_quota_and_recovery_has_hysteresis(self):
        policy = Policy(3); policy.cpus = 3
        self.sample(policy, 0, 97)
        for now in range(2, 32, 2):
            decision = self.sample(policy, now, 86)
            self.assertFalse(decision['admit']); self.assertFalse(decision['stop'])
            self.assertEqual(decision['cpus'], 3)
        for now in range(32, 42, 2): self.assertFalse(self.sample(policy, now, 84)['admit'])
        self.assertTrue(self.sample(policy, 42, 84)['admit'])

    def test_cpu_at_or_below_100_never_cancels_running_work(self):
        for temperature in [90, 95, 99, 100]:
            with self.subTest(temperature=temperature):
                policy = Policy(3); policy.cpus = 3
                for now in range(0, 3602, 2):
                    decision = self.sample(policy, now, temperature)
                    self.assertFalse(decision['stop'])
                    self.assertGreaterEqual(decision['cpus'], 1)
        self.assertEqual(self.sample(Policy(), temperature=103)['reason'], 'temperature-emergency')

    def test_critical_peaks_get_a_bounded_confirmation_window(self):
        policy = Policy()
        for now in range(0,16,2): self.assertFalse(self.sample(policy, now, 101)['stop'])
        self.assertEqual(self.sample(policy, 16, 101)['reason'], 'temperature-critical-sustained')
        exact = CpuTemperature()
        for stamp in range(15): self.assertIsNone(exact.observe(stamp,102))
        self.assertEqual(exact.observe(15,100.001),'temperature-critical-sustained')
        thermal = CpuTemperature()
        for stamp,cpu in [(0,101),(2,102),(4,100),(6,100),(8,101),(10,102),(12,100)]:
            self.assertIsNone(thermal.observe(stamp,cpu))
        for _ in range(100): self.assertIsNone(thermal.observe(14,102))
        self.assertIsNone(thermal.observe(30,102))
        self.assertEqual(thermal.observe(32,103), 'temperature-emergency')

    def test_io_pressure_does_not_starve_cpu_or_override_thermal_backoff(self):
        policy = Policy(3); policy.cpus = 3
        pressure = {'cpu':0,'io':20,'memory':0}
        for now in range(0,62,2):
            decision = self.sample(policy, now, pressure=pressure)
            self.assertEqual(decision['cpus'], 3)
            self.assertFalse(decision['admit']); self.assertFalse(decision['stop'])
            self.assertEqual(decision['reason'], 'io-pressure')
        for now in range(62,74,2): decision = self.sample(policy, now, 91, pressure=pressure)
        self.assertEqual(decision['cpus'], 1.5)
        self.assertFalse(decision['stop'])

    def test_fractional_quota_allows_shared_slots_without_raising_cpu_budget(self):
        for cpus,slots in [(1,1),(1.25,2),(1.5,2),(2,2),(2.25,3),(3,3)]:
            policy=Policy(3); policy.cpus=cpus
            decision=self.sample(policy, temperature=85)
            self.assertEqual(decision['slots'],slots)
            self.assertEqual(decision['cpus'],cpus)
        self.assertFalse(self.sample(policy, 2, 91)['admit'])

    def test_short_peaks_recovery_gaps_and_duplicate_receipts_do_not_accumulate(self):
        thermal = CpuTemperature()
        for cycle in range(20):
            start = cycle * 16
            for stamp in range(start, start + 14, 2): self.assertIsNone(thermal.observe(stamp, 102))
            self.assertIsNone(thermal.observe(start + 14, 100))
        thermal = CpuTemperature()
        for _ in range(100): self.assertIsNone(thermal.observe(0, 102))
        for stamp in range(2, 16, 2): self.assertIsNone(thermal.observe(stamp, 102))
        # No readings between 14 and 60; elapsed wall time cannot prove heat.
        self.assertIsNone(thermal.observe(60, 102))
        self.assertIsNone(thermal.observe(1, 102))

    def test_repeated_receipt_cannot_back_off_cpu(self):
        policy = Policy(3); policy.cpus = 3
        for now in range(0, 6):
            decision = self.sample(policy, now, 96, age=now, sample_time=0)
            self.assertEqual(decision['cpus'], 3)
            self.assertFalse(decision['stop'])

    def test_missing_stale_future_zero_and_nan_sensor_stop(self):
        for temp, age in [(None,1),(0,1),(float('nan'),1),(float('inf'),1),(60,7),(60,-1)]:
            with self.subTest(temp=temp, age=age):
                decision = self.sample(Policy(), temperature=temp, age=age)
                self.assertFalse(decision['admit']); self.assertTrue(decision['stop'])
                self.assertEqual(decision['reason'], 'temperature-unavailable')

    def test_memory_and_pressure_prevent_growth(self):
        for available, pressure in [(1024**3, None),(20*1024**3, {'cpu':21,'io':0,'memory':0}),
                                    (20*1024**3, {'cpu':0,'io':0,'memory':2})]:
            decision = self.sample(Policy(), available=available, pressure=pressure)
            self.assertFalse(decision['admit']); self.assertLess(decision['cpus'], 1)


class PolicyUpdateTests(unittest.TestCase):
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
                client.wait_for_policy({'windowsDirectory': directory})
                wait.assert_called_once_with(1)

    def test_missing_stopped_current_and_dead_hosts_do_not_block_startup(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            config = {'windowsDirectory': directory}; receipt = Path(directory)/'host.json'
            with patch.object(client.time, 'sleep') as wait, patch.object(client.subprocess, 'run') as state:
                state.return_value.returncode = 3
                client.wait_for_policy(config)
                for host in [{'stopped': True}, {'decision': {'policyRevision': 5}}, {'decision': {'policyRevision': 3}}]:
                    receipt.write_text(json.dumps(host)); client.wait_for_policy(config)
                wait.assert_not_called()
                state.assert_called_once()

    def test_unknown_startup_revision_waits_for_first_policy_receipt(self):
        import json
        with tempfile.TemporaryDirectory() as directory:
            receipt = Path(directory)/'host.json'; receipt.write_text('{}')
            def ready(_): receipt.write_text(json.dumps({'decision': {'policyRevision': 5}}))
            with patch.object(client.subprocess, 'run') as state, patch.object(client.time, 'sleep', side_effect=ready) as wait:
                state.return_value.returncode = 0
                client.wait_for_policy({'windowsDirectory': directory})
                wait.assert_called_once_with(1)


class DockerTests(unittest.TestCase):
    env = {'BERRY_WORKLOAD_ID':'test', 'BERRY_WORKLOAD_DOCKER_HOST':'unix:///var/run/docker-native.sock'}

    def test_new_container_gets_shared_parent_and_exact_owner(self):
        args = docker.guarded(['container','run','--rm','alpine','true'], self.env)
        self.assertEqual(args[:4], ['container','run','--cgroup-parent=berry-workloads.slice','--label=berry.workload=test'])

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
