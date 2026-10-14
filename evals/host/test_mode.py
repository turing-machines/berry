import asyncio
import tempfile
import unittest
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
            host.slice = Path(root)
            group = host.slice/'original-job';group.mkdir()
            for name in ['cpu.max','memory.max','memory.swap.max','pids.max']:
                (host.slice/name).write_text('max')
            for name in ['memory.max','pids.max']:(group/name).write_text('max')
            original = {'group':group,'pid':123}
            host.active = {'original':original}
            for mode, quota in [('guarded','200000 100000'),('unrestricted','max 100000'),('guarded','200000 100000')]:
                host.policy.select(mode, 0)
                host.apply_capacity({'cpus':None if mode=='unrestricted' else 2})
                self.assertEqual((host.slice/'cpu.max').read_text(), quota)
                self.assertEqual((group/'memory.max').read_text(), 'max' if mode=='unrestricted' else str(LIMITS['linux']['jobMemoryBytes']))
                self.assertEqual((host.slice/'pids.max').read_text(), 'max' if mode=='unrestricted' else str(LIMITS['linux']['tasks']))
                self.assertIs(host.active['original'], original)

    def test_mode_wakes_admission_before_next_sensor_observation(self):
        async def check():
            with tempfile.TemporaryDirectory() as root:
                host = Host.__new__(Host)
                host.mode = ModeSelection(root)
                host.policy = Policy()
                host.last_status = None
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

    def test_mode_reasserts_limits_after_a_container_scope_resets_the_parent(self):
        async def check():
            with tempfile.TemporaryDirectory() as root:
                host = Host.__new__(Host)
                host.limits = LIMITS
                host.mode = ModeSelection(root)
                host.mode.path.write_text('unrestricted')
                host.policy = Policy()
                host.changed = asyncio.Event()
                host.slice = Path(root)
                host.active = {}
                host.last_status = None
                for name in ['cpu.max','memory.max','memory.swap.max','pids.max']:
                    (host.slice/name).write_text('1')
                host.record = lambda *args, **kwargs: None
                host.observe = lambda: {'cpus':None}
                watch = asyncio.create_task(host.watch_mode())
                try:
                    await asyncio.wait_for(host.changed.wait(), .5)
                    self.assertEqual((host.slice/'cpu.max').read_text(), 'max 100000')
                    (host.slice/'cpu.max').write_text('100000 100000')
                    (host.slice/'memory.max').write_text('123456')
                    await asyncio.sleep(.15)
                    self.assertEqual((host.slice/'cpu.max').read_text(), 'max 100000')
                    self.assertEqual((host.slice/'memory.max').read_text(), 'max')
                finally:
                    watch.cancel()
                    await asyncio.gather(watch, return_exceptions=True)
        asyncio.run(check())

    def test_request_mode_change_discards_the_previous_capacity_decision(self):
        with tempfile.TemporaryDirectory() as root:
            host = Host.__new__(Host)
            host.mode = ModeSelection(root)
            host.mode.path.write_text('guarded')
            host.policy = Policy()
            host.policy.select('unrestricted', 0)
            host.last_status = {'cpus':None}
            host.changed = asyncio.Event()
            self.assertEqual(host.select_mode(), 'guarded')
            self.assertIsNone(host.last_status)
            self.assertTrue(host.changed.is_set())
