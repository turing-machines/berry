import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import usage


class ResourceEvidence(unittest.TestCase):
    def test_accounting_survives_cleanup_and_joins_only_its_exact_job(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            state, telemetry = root / 'state', root / 'telemetry'
            directory = state / 'berry-linux-owned'
            directory.mkdir(parents=True)
            telemetry.mkdir()
            record = {'name': directory.name, 'runner': 42, 'workload': {'session': 'session', 'id': 'owned'}}
            usage.write_json(directory / 'run.json', record)
            events = [
                {'session': 'session', 'job': 'owned', 'type': 'started', 'time': '2026-10-24T09:00:00Z'},
                {'session': 'other', 'job': 'owned', 'type': 'finished', 'time': '2026-10-24T09:00:01Z', 'stats': {'cpu.stat': 'usage_usec 999999999'}},
                {'session': 'session', 'job': 'owned', 'type': 'finished', 'time': '2026-10-24T09:00:10Z',
                 'stats': {'cpu.stat': 'usage_usec 20000000\nuser_usec 10000000', 'memory.peak': '1048576', 'io.stat': '8:0 rbytes=100 wbytes=200 rios=1 wios=2', 'memory.events': 'oom 0\noom_kill 0'}}]
            journal = telemetry / 'events-session.jsonl'
            journal.write_text(''.join(json.dumps(row) + '\n' for row in events))
            samples = [{'host': {'session': 'session', 'time': '2026-10-24T09:00:00Z',
                        'unixMs': 1792832400000 + seconds * 1000,
                        'linux': {'jobs': [{'id': 'owned', 'cpu': {'usage_usec': str(cpu * 1000000)}}]}}}
                       for seconds, cpu in [(0, 0), (3, 5), (7, 9), (10, 20)]]
            (telemetry / 'windows-session.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in samples))
            self.assertEqual(usage.collect(state, telemetry), [], 'Cleanup evidence is incomplete before retirement')
            usage.write_json(directory / 'run.json', {**record, 'retired': True})
            usage.collect(state, telemetry)
            journal.unlink()
            # The immutable capture is still readable after journal rotation;
            # another post-stop invocation cannot overwrite it with empty data.
            self.assertEqual(usage.collect(state, telemetry), [])
            job = {'id': 1, 'runner_id': 42, 'started_at': '2026-10-24T09:00:02Z',
                   'completed_at': '2026-10-24T09:00:08Z',
                   'steps': [{'started_at': '2026-10-24T09:00:01Z', 'completed_at': '2026-10-24T09:00:03Z', 'status': 'completed'}]}
            with patch.object(usage, 'gitea', side_effect=[{'head_sha': 'source', 'html_url': 'run'}, {'jobs': [job, {**job, 'id': 2, 'runner_id': 44}]}]):
                report = usage.report([state], 'example/repo', 123)
            linux = report['jobs'][0]['resources']['linux']
            self.assertEqual(linux['cpuSeconds'], 20)
            self.assertEqual(linux['meanCores'], 2)
            self.assertEqual(linux['jobWindow']['cpuSeconds'], 4)
            self.assertEqual(linux['jobWindow']['meanCores'], 1)
            self.assertEqual(linux['jobWindow']['observedSeconds'], 4)
            self.assertEqual(linux['jobWindow']['jobSeconds'], 6)
            self.assertEqual(linux['blockIoByDevice']['8:0']['wbytes'], 200)
            self.assertEqual(report['jobs'][0]['steps'][0]['elapsedSeconds'], 2)
            self.assertIsNone(report['jobs'][1]['resources'])

    def test_incomplete_native_tree_is_a_lower_bound_without_double_counting(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'native.log'
            owned = {'schema': 1, 'supervisorPid': 42, 'unixMs': 1000, 'elapsedMs': 1000, 'final': False,
                     'cpuUserSeconds': .75, 'cpuKernelSeconds': .25, 'peakCommittedBytes': 1000}
            path.write_text('[ci] invocation first\n' + '\n'.join('[host] usage ' + json.dumps(row) for row in [
                owned, {**owned, 'supervisorPid': 99, 'cpuUserSeconds': 500}, {**owned, 'elapsedMs': 2000}]) + '\n[host] usage {truncated\n')
            gaps = []
            samples = usage.native(path, gaps)
            report = usage.summary({'events': [], 'samples': [], 'windows': {'native': samples, 'cleanup': []}, 'gaps': gaps})
            self.assertEqual(report['windows']['native'][0]['cpuSeconds'], 1)
            self.assertEqual(report['windows']['native'][0]['meanCores'], .5)
            self.assertFalse(report['windows']['native'][0]['final'])
            self.assertEqual(report['windows']['native'][0]['sampleCount'], 2)
            self.assertEqual(len(report['journalGaps']), 1)
            self.assertFalse(report['linux']['complete'])
            self.assertIsNone(report['linux']['cpuSeconds'])
            self.assertIsNone(report['linux']['blockIoByDevice'])
            self.assertIsNone(report['windows']['cleanup'])
            with path.open('a') as stream:
                stream.write('[ci] invocation second\n[host] usage ' + json.dumps({**owned, 'supervisorPid': 100, 'final': True}) + '\n')
            repeated = usage.native(path, [])
            report = usage.summary({'events': [], 'samples': [], 'windows': {'cleanup': repeated}, 'gaps': []})
            self.assertEqual(len(report['windows']['cleanup']), 2)
            self.assertTrue(report['windows']['cleanup'][1]['final'])

    def test_a_job_without_two_internal_samples_has_no_cpu_average(self):
        job = {'started_at': '1970-01-01T00:00:02Z', 'completed_at': '1970-01-01T00:00:08Z'}
        self.assertIsNone(usage.observed_window([(1000, 3), (5000, 7), (9000, 8)], job))
        self.assertIsNone(usage.observed_window([(3000, 9), (7000, 2)], job))
