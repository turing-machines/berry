import tempfile
import unittest
from unittest.mock import patch

import stage


class StageDeliveryTests(unittest.TestCase):
    def test_resume_uses_original_runs_and_deploys_all_independent_components(self):
        revisions = {'runtime': 'a' * 40}
        jobs, dispatches = {}, []

        def forge(path, method='GET', body=None):
            repo = path.split('/')[1]
            if path.endswith('/branches/main'):
                return {'commit': {'id': revisions[repo]}}
            if method == 'POST':
                workflow = path.split('/')[4]
                run = len(jobs) + 1
                dispatches.append((repo, workflow, body['inputs']))
                jobs[run] = {'id': run, 'head_sha': revisions[repo], 'path': workflow + '@refs/heads/main',
                             'status': 'completed', 'conclusion': 'success', 'html_url': str(run)}
                return {'workflow_run_id': run, 'html_url': str(run)}
            return jobs[int(path.rsplit('/', 1)[1])]

        with tempfile.TemporaryDirectory() as state, patch.object(stage, 'gitea', side_effect=forge), patch.dict(stage.os.environ, {'CODEX_THREAD_ID': ''}):
            self.assertEqual(len(stage.deliver('runtime', state)), 2)
            self.assertEqual([(r, w) for r, w, _ in dispatches], [
                ('runtime', 'documentation.yml'),
                ('runtime', 'cli.yml'),
            ])
            self.assertEqual(dispatches[1][2], {'channel': 'stage', 'platforms': 'all'})
            jobs[1]['conclusion'] = 'failure'
            with self.assertRaisesRegex(RuntimeError, 'Stage delivery failed'):
                stage.deliver('runtime', state)
            self.assertEqual(len(dispatches), 2)

    def test_subset_selection_dispatches_only_requested_components(self):
        revisions = {'runtime': 'a' * 40}
        dispatches = []

        def forge(path, method='GET', body=None):
            repo = path.split('/')[1]
            if path.endswith('/branches/main'):
                return {'commit': {'id': revisions[repo]}}
            if method == 'POST':
                workflow = path.split('/')[4]
                dispatches.append((repo, workflow))
                return {'workflow_run_id': len(dispatches), 'html_url': str(len(dispatches))}
            idx = int(path.rsplit('/', 1)[1]) - 1
            repo, workflow = dispatches[idx]
            return {'id': idx + 1, 'head_sha': revisions[repo], 'path': workflow + '@refs/heads/main',
                    'status': 'completed', 'conclusion': 'success', 'html_url': str(idx + 1)}

        with tempfile.TemporaryDirectory() as state, patch.object(stage, 'gitea', side_effect=forge), patch.dict(stage.os.environ, {'CODEX_THREAD_ID': ''}):
            self.assertEqual(len(stage.deliver('runtime', state, ('cli',))), 1)
            self.assertEqual(dispatches, [('runtime', 'cli.yml')])

    def test_lost_dispatch_response_is_not_replayed(self):
        with tempfile.TemporaryDirectory() as state, patch.object(stage, 'gitea') as api:
            main = {'commit': {'id': 'c' * 40}}
            api.side_effect = [main, main, TimeoutError(), main]
            with self.assertRaises(TimeoutError):
                stage.deliver('runtime', state)
            with self.assertRaisesRegex(RuntimeError, 'Unacknowledged dispatch'):
                stage.deliver('runtime', state)
            self.assertEqual(sum(call.kwargs.get('method') == 'POST' for call in api.call_args_list), 1)
