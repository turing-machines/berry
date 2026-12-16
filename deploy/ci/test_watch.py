import json
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import watch


class FailureWakeup(unittest.TestCase):
    def setUp(self):
        self.configuration = patch.object(watch, 'forge_configuration', return_value=('https://gitea.test', 'operator-token')).start()
        self.addCleanup(patch.stopall)
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.state = Path(temporary.name)
        self.thread = '01a178b7-b58a-77f1-880c-d358fd6f171d'
        self.revision = 'a' * 40
        self.path = watch.register('example/berry', self.thread, revision=self.revision, state=self.state)
        self.created = json.loads(self.path.read_text())['created']
        self.notify = Mock()
        self.observe = Mock(return_value={'idle': True, 'removed': 0})

    def run_record(self, identity, conclusion=None, revision=None):
        return {'id': identity, 'head_sha': revision or self.revision, 'run_attempt': 1,
                'path': 'deploy.yml@refs/heads/main', 'head_branch': 'main',
                'html_url': f'https://gitea.test/example/berry/actions/runs/{identity}',
                'status': 'completed' if conclusion else 'in_progress', 'conclusion': conclusion}

    def poll(self, runs, **kwargs):
        api = Mock(return_value={'total_count': len(runs), 'workflow_runs': runs})
        watch.poll(self.path, api=api, notify=self.notify, observe=self.observe, now=self.created + 180, **kwargs)
        api.assert_called_once_with(f'repos/example/berry/actions/runs?head_sha={self.revision}&event=push&limit=100')

    def test_failure_wakes_only_its_owner_without_waiting_for_other_builds(self):
        runs = [self.run_record(11, 'failure'), self.run_record(12), self.run_record(13, 'failure', 'b' * 40)]
        self.poll(runs)
        self.notify.assert_called_once()
        thread, message = self.notify.call_args.args
        self.assertEqual(thread, self.thread)
        self.assertIn('/actions/runs/11', message)
        self.assertNotIn('/actions/runs/13', message)
        self.assertFalse(json.loads(self.path.read_text())['done'])
        # Re-registering the push preserves the receipt, including across polls.
        self.assertEqual(watch.register('example/berry', self.thread, revision=self.revision, state=self.state), self.path)
        self.poll([runs[0], self.run_record(12, 'success')])
        self.notify.assert_called_once()
        self.assertTrue(json.loads(self.path.read_text())['done'])
        manual = watch.register('example/berry', self.thread, run=11, state=self.state, api=Mock(return_value={'run_attempt': 1}))
        watch.poll(manual, api=Mock(return_value=runs[0]), notify=self.notify, observe=self.observe)
        self.notify.assert_called_once()

    def test_success_and_cancellation_do_not_launch_repairs(self):
        self.poll([self.run_record(11, 'success'), self.run_record(12, 'cancelled')])
        self.notify.assert_not_called()
        self.assertTrue(json.loads(self.path.read_text())['done'])

    def test_uncertain_queue_acceptance_is_not_repeated(self):
        self.notify.side_effect = TimeoutError('Response was lost')
        with self.assertRaises(TimeoutError):
            self.poll([self.run_record(11, 'failure')])
        self.assertEqual(json.loads(next((self.state / 'deliveries').glob('*.json')).read_text())['status'], 'uncertain')
        self.poll([self.run_record(11, 'failure')])
        self.notify.assert_called_once()

    def test_expiry_is_bounded_even_when_gitea_is_unavailable(self):
        api = Mock(side_effect=RuntimeError('Offline'))
        with self.assertRaisesRegex(RuntimeError, 'Offline'):
            watch.poll(self.path, api=api, notify=self.notify, now=self.created + 180)
        self.notify.assert_not_called()
        watch.poll(self.path, api=api, notify=self.notify, now=self.created + 86400)
        self.notify.assert_not_called()
        self.assertTrue(json.loads(self.path.read_text())['done'])

    def test_manual_rerun_retires_the_previous_attempt(self):
        run = self.run_record(11, 'failure')
        first = watch.register('example/berry', self.thread, run=11, state=self.state, api=Mock(return_value=run))
        second = watch.register('example/berry', self.thread, run=11, state=self.state, api=Mock(return_value={**run, 'run_attempt': 2}))
        self.assertNotEqual(first, second)
        self.assertTrue(json.loads(first.read_text())['done'])
        self.assertFalse(json.loads(second.read_text())['done'])
        api = Mock()
        watch.poll(first, api=api, notify=self.notify, observe=self.observe)
        api.assert_not_called()
        self.notify.assert_not_called()

    def test_busy_thread_gets_no_backlog_and_observes_recovery_before_waking(self):
        run = self.run_record(11, 'failure')
        self.observe.return_value = {'idle': False}
        self.poll([run])
        self.notify.assert_not_called()
        self.assertFalse(json.loads(self.path.read_text())['done'])
        self.assertFalse((self.state / 'deliveries').exists())
        self.observe.return_value = {'idle': True}
        self.poll([self.run_record(11, 'success')])
        self.notify.assert_not_called()

    def test_new_delivery_withdraws_only_its_older_workflow_notifications(self):
        runs = {11: self.run_record(11, 'failure'), 12: self.run_record(12, 'failure'), 13: self.run_record(13)}
        runs[12]['path'] = 'packages.yml@refs/heads/main'
        api = lambda path: runs[int(path.rsplit('/', 1)[1])]
        previous = watch.register('example/berry', self.thread, run=11, state=self.state, api=api)
        other = watch.register('example/berry', self.thread, run=12, state=self.state, api=api)
        watch.poll(previous, api=api, notify=self.notify, observe=self.observe, now=self.created + 180)
        watch.poll(other, api=api, notify=self.notify, observe=self.observe, now=self.created + 180)
        old_message = self.notify.call_args_list[0].args[1]
        new = watch.register('example/berry', self.thread, run=13, state=self.state, api=api, observe=self.observe)
        self.observe.assert_called_with(self.thread, [old_message])
        self.assertTrue(json.loads(previous.read_text())['done'])
        self.assertFalse(json.loads(new.read_text())['done'])
        old_receipt = watch.receipt(previous, json.loads(previous.read_text()), runs[11])
        other_receipt = watch.receipt(other, json.loads(other.read_text()), runs[12])
        self.assertEqual(json.loads(old_receipt.read_text())['status'], 'superseded')
        self.assertEqual(json.loads(other_receipt.read_text())['status'], 'queued')

    def test_unregistered_rerun_cannot_wake_an_old_failure(self):
        run = self.run_record(11, 'failure')
        path = watch.register('example/berry', self.thread, run=11, state=self.state, api=Mock(return_value=run))
        watch.poll(path, api=Mock(return_value={**run, 'run_attempt': 2}), notify=self.notify, observe=self.observe)
        self.notify.assert_not_called()
        self.assertTrue(json.loads(path.read_text())['done'])

    def test_relocation_cannot_reinterpret_another_forges_run(self):
        api = Mock()
        self.configuration.return_value = ('https://relocated.test', 'operator-token')
        with self.assertRaisesRegex(ValueError, 'different Gitea origin'):
            watch.poll(self.path, api=api, notify=self.notify)
        api.assert_not_called()
        self.notify.assert_not_called()
        relocated = watch.register('example/berry', self.thread, revision=self.revision, state=self.state)
        self.assertNotEqual(self.path, relocated)

    def test_push_hook_binds_only_the_pushed_main_commit_to_its_thread(self):
        refs = f'refs/heads/main {self.revision} refs/heads/main {"b" * 40}\n'
        refs += f'refs/heads/topic {"c" * 40} refs/heads/topic {"0" * 40}\n'
        arguments = ['watch.py', 'push', 'example/berry', 'origin', 'https://gitea.test/example/berry.git']
        with patch('sys.argv', arguments), patch('sys.stdin', io.StringIO(refs)), patch.dict(watch.os.environ, {'CODEX_THREAD_ID': self.thread}), patch.object(watch, 'register') as register:
            watch.main()
        register.assert_called_once_with('example/berry', self.thread, revision=self.revision)


if __name__ == '__main__':
    unittest.main()
