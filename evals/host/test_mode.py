import asyncio
import tempfile
import unittest
from unittest.mock import patch
from capacity import properties
from pathlib import Path
from policy import Policy
from settings import LIMITS, ModeSelection
from supervisor import Host


class ModeTests(unittest.TestCase):
    def test_one_selection_survives_read_errors_and_reopens(self):
        with tempfile.TemporaryDirectory() as root:
            reader = ModeSelection(root)
            self.assertEqual(reader.read(), 'guarded')
            reader.path.write_text('unrestricted\n')
            self.assertEqual(reader.read(), 'unrestricted')
            self.assertEqual(ModeSelection(root).read(), 'unrestricted')
            reader.path.write_text('invalid')
            self.assertEqual(reader.read(), 'unrestricted')
            self.assertIsNotNone(reader.error)
            reader.path.write_text('guarded\n')
            self.assertEqual(reader.read(), 'guarded')
            self.assertIsNone(reader.error)

    def test_unrestricted_ignores_pressure_heat_missing_sensors_and_old_deadlines(self):
        policy = Policy()
        policy.select('unrestricted', 0)
        for cpu in [None, 0, 106, float('nan')]:
            result = policy.observe(1000, cpu, 999, 0, {'cpu':100,'memory':100,'io':100}, True)
            self.assertTrue(result['admit'])
            self.assertFalse(result['stop'])
            self.assertIsNone(result['cpus'])
            self.assertIsNone(result['slots'])
        policy.select('guarded', 1000)
        resumed = policy.observe(1001, None, 999, 0, {}, True)
        self.assertFalse(resumed['stop'])
        self.assertEqual(resumed['reason'], 'sensor-recovering')
        self.assertTrue(policy.observe(1031, None, 999, 0, {}, True)['stop'])

    def test_running_groups_remove_and_restore_limits_without_replacing_jobs(self):
        with tempfile.TemporaryDirectory() as root:
            host = Host.__new__(Host)
            host.limits = LIMITS
            host.policy = Policy()
            host.applied_capacity = None
            group = Path(root)/'original-job';group.mkdir()
            for name in ['memory.max','pids.max']:(group/name).write_text('max')
            original = {'group':group,'pid':123}
            host.active = {'original':original}
            configured = {}
            def systemd(command, **options):
                self.assertEqual(command[:2], ['/usr/bin/sudo', '--non-interactive'])
                self.assertEqual(Path(command[2]).name, 'capacity.py')
                configured.update(item.split('=', 1) for item in properties(command[3:]))
            with patch('supervisor.subprocess.run', side_effect=systemd) as apply:
                for cpus, quota in [(2, '200%'), (0.28125, '28.12%'), (0.281299, '28.12%'),
                                    (None, ''), (2, '200%')]:
                    mode = 'unrestricted' if cpus is None else 'guarded'
                    host.policy.select(mode, 0)
                    decision = {'cpus': cpus}
                    host.apply_capacity(decision)
                    self.assertEqual(configured['CPUQuota'], quota)
                    self.assertEqual(configured['MemoryMax'], 'infinity' if mode=='unrestricted' else str(LIMITS['linux']['memoryBytes']))
                    self.assertEqual((group/'memory.max').read_text(), 'max' if mode=='unrestricted' else str(LIMITS['linux']['jobMemoryBytes']))
                    self.assertEqual((group/'pids.max').read_text(), 'max' if mode=='unrestricted' else str(LIMITS['linux']['jobTasks']))
                    self.assertIs(host.active['original'], original)
                    count = apply.call_count
                    host.apply_capacity(decision)
                    self.assertEqual(apply.call_count, count, 'An acknowledged systemd setting needs no polling repair')

    def test_failed_systemd_admission_does_not_confirm_capacity_or_change_job_limits(self):
        with tempfile.TemporaryDirectory() as root:
            host = Host.__new__(Host)
            host.limits = LIMITS
            host.policy = Policy()
            host.applied_capacity = None
            group = Path(root)
            (group/'memory.max').write_text('original')
            (group/'pids.max').write_text('original')
            host.active = {'original':{'group':group}}
            with patch('supervisor.subprocess.run', side_effect=PermissionError('Refused')):
                with self.assertRaises(PermissionError):host.apply_capacity({'cpus':2})
            self.assertIsNone(host.applied_capacity)
            self.assertEqual((group/'memory.max').read_text(), 'original')
            self.assertEqual((group/'pids.max').read_text(), 'original')

    def test_privileged_capacity_accepts_only_four_quantities_for_the_fixed_unit(self):
        self.assertEqual(properties(['250000','1024','0','32']),
                         ['CPUQuota=25%','MemoryMax=1024','MemorySwapMax=0','TasksMax=32'])
        for values in [[], ['max']*5, ['max','/tmp/file','max','max'], ['1','2','3','--user'],
                       ['1','2','3','4 extra'], ['-1','2','3','4'], ['0','2','3','4'],
                       ['99','2','3','4'], ['214748364800','2','3','4']]:
            with self.assertRaises(ValueError):properties(values)

    def test_mode_wakes_admission_before_next_sensor_observation(self):
        async def check():
            with tempfile.TemporaryDirectory() as root:
                host = Host.__new__(Host)
                host.mode = ModeSelection(root)
                host.policy = Policy()
                host.changed = asyncio.Event()
                host.record = lambda *args, **kwargs: None
                host.observe = lambda: {}
                host.apply_capacity = lambda status: None
                watch = asyncio.create_task(host.watch_mode())
                try:
                    await asyncio.sleep(.01)
                    host.mode.path.write_text('unrestricted')
                    await asyncio.wait_for(host.changed.wait(), .5)
                    self.assertEqual(host.policy.mode, 'unrestricted')
                    host.changed.clear()
                    host.mode.path.write_text('guarded')
                    await asyncio.wait_for(host.changed.wait(), .5)
                    self.assertEqual(host.policy.mode, 'guarded')
                finally:
                    watch.cancel()
                    await asyncio.gather(watch, return_exceptions=True)
        asyncio.run(check())
