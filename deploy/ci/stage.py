"""Deliver the current main revision through independent Gitea stage workflows."""
import json
import os
from pathlib import Path
import sys
import time

from common import SOURCE, forge_repository, gitea, write_json, writer
from watch import register

COMPONENTS = ('documentation', 'cli')


def deliver(repo, state, components=COMPONENTS):
    selected = tuple(dict.fromkeys(components))
    unknown = [name for name in selected if name not in COMPONENTS]
    if not selected or unknown:
        raise ValueError('Select stage components from: ' + ', '.join(COMPONENTS))
    revision = gitea(f'repos/{repo}/branches/main')['commit']['id']
    directory = Path(state) / revision
    with writer(directory):
        receipt = directory / 'runs.json'
        runs = json.loads(receipt.read_text()) if receipt.exists() else {}

        def workflow(name, inputs):
            key = repo + '/' + name
            if key not in runs:
                if gitea(f'repos/{repo}/branches/main')['commit']['id'] != revision:
                    raise RuntimeError('main moved before dispatch: ' + repo)
                # Persist intent first. Losing a POST response must never replay a deployment.
                runs[key] = None
                write_json(receipt, runs)
                details = gitea(f'repos/{repo}/actions/workflows/{name}.yml/dispatches?return_run_details=true',
                                method='POST', body={'ref': 'main', 'inputs': inputs})
                runs[key] = details['workflow_run_id']
                write_json(receipt, runs)
                print(details['html_url'], flush=True)
                if os.environ.get('CODEX_THREAD_ID'):
                    register(repo, os.environ['CODEX_THREAD_ID'], run=runs[key])
            if runs[key] is None:
                raise RuntimeError('Unacknowledged dispatch. Reconcile the original Gitea run in ' + str(receipt))
            run = gitea(f'repos/{repo}/actions/runs/{runs[key]}')
            if run['head_sha'] != revision or run['path'] != name + '.yml@refs/heads/main':
                raise RuntimeError('Gitea selected a different workflow or source: ' + run['html_url'])
            return run

        deadline = time.monotonic() + 3 * 60 * 60
        while time.monotonic() < deadline:
            jobs = []
            if 'documentation' in selected:
                jobs.append(workflow('documentation', {}))
            if 'cli' in selected:
                jobs.append(workflow('cli', {'channel': 'stage', 'platforms': 'all'}))
            if all(job['status'] == 'completed' for job in jobs):
                failures = [job['html_url'] for job in jobs if job['conclusion'] != 'success']
                if failures:
                    raise RuntimeError('Stage delivery failed: ' + ', '.join(failures))
                return jobs
            time.sleep(20)
        raise TimeoutError('Stage delivery still pending. Resume with the same command.')


if __name__ == '__main__':
    components = sys.argv[1:] or COMPONENTS
    for run in deliver(forge_repository(SOURCE),
                       Path.home() / '.local/state/berry/stage-delivery', components):
        print(run['html_url'], run['conclusion'])
