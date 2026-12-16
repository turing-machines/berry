#!/usr/bin/python3
"""Return failed CI runs to the Codex thread that launched them."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import time
import uuid

from common import SOURCE, command, forge_configuration, forge_repository, gitea, write_json, writer

STATE = Path.home() / '.local/state/berry/ci-watch'
FAILED = {'failure', 'timed_out', 'action_required', 'startup_failure'}


def observe_thread(thread, messages=()):
    return json.loads(command(['node', Path(__file__).with_name('watch-thread.mjs')],
                              data=json.dumps({'thread': thread, 'messages': list(messages)}).encode(), timeout=35))


def register(repository, thread, *, revision=None, run=None, state=STATE, api=gitea, observe=observe_thread):
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise ValueError('Expected owner/repository')
    if not thread:
        raise ValueError('Select the owning Codex thread')
    uuid.UUID(thread)
    if (revision is None) == (run is None) or (revision is not None and not re.fullmatch(r'[a-f0-9]{40}', revision)) or (run is not None and run < 1):
        raise ValueError('Select one exact commit or workflow run')
    selected = api(f'repos/{repository}/actions/runs/{run}') if run else None
    attempt = selected['run_attempt'] if selected else None
    origin, _ = forge_configuration()
    identity = f'{origin}:{repository}:{thread}:{revision or run}:{attempt}'
    with writer(state):
        path = state / (hashlib.sha256(identity.encode()).hexdigest()[:24] + '.json')
        # A newly authorized attempt replaces pending repair requests for the
        # same workflow. Other workflows and threads retain their own watches.
        if selected:
            retired = []
            messages = []
            for previous_path in state.glob('*.json'):
                previous = json.loads(previous_path.read_text())
                if (previous['origin'], previous['repository'], previous['thread']) != (origin, repository, thread):
                    continue
                if not previous['run'] or (previous['run'], previous['attempt']) >= (run, attempt):
                    continue
                delivery = receipt(previous_path, previous, {'id': previous['run'], 'run_attempt': previous['attempt']})
                if previous['done'] and not delivery.exists():
                    continue
                message = json.loads(delivery.read_text()) if delivery.exists() else None
                if message and message['status'] == 'superseded':
                    continue
                old = selected if previous['run'] == run else api(f'repos/{repository}/actions/runs/{previous["run"]}')
                if (old['path'], old['head_branch']) != (selected['path'], selected['head_branch']):
                    continue
                if message:
                    messages.append(message['message'])
                retired.append((previous_path, previous, delivery))
            if messages:
                observe(thread, messages)
            for previous_path, previous, delivery in retired:
                previous['done'] = True
                write_json(previous_path, previous)
                if delivery.exists():
                    value = json.loads(delivery.read_text())
                    value['status'] = 'superseded'
                    write_json(delivery, value)
        # A repeated push hook must not reset delivery receipts. Explicit reruns
        # register by run ID after Gitea has accepted the new attempt.
        if path.exists():
            return path
        write_json(path, {'origin': origin, 'repository': repository, 'thread': thread, 'revision': revision, 'run': run, 'attempt': attempt,
                         'created': time.time(), 'done': False})
        print(json.dumps({'event': 'ci.watch.registered', 'thread': thread, 'revision': revision, 'run': run}), flush=True)
        return path


def enqueue(thread, message):
    # The existing daemon owns queueing, model selection and busy-thread
    # serialization. Do not start a second codex exec against the same history.
    result = subprocess.run(['codex', 'queue', '--thread', thread, '--message', message, '--resume'],
                            capture_output=True, text=True, timeout=45)
    if result.returncode:
        raise RuntimeError('Codex queue exited ' + str(result.returncode))
    if result.stderr.strip():
        print(json.dumps({'event': 'ci.watch.queue-warning', 'thread': thread, 'detail': result.stderr.strip()}), flush=True)


def receipt(path, record, run):
    identity = f'{record["origin"]}:{record["repository"]}:{record["thread"]}:{run["id"]}:{run["run_attempt"]}'
    return path.parent / 'deliveries' / (hashlib.sha256(identity.encode()).hexdigest()[:24] + '.json')


def poll(path, *, api=gitea, notify=enqueue, observe=observe_thread, now=None):
    record = json.loads(path.read_text())
    if record['done']:
        return
    if record['origin'] != forge_configuration()[0]:
        raise ValueError('CI watch belongs to a different Gitea origin')
    now = time.time() if now is None else now
    repository = record['repository']
    endpoint = f'repos/{repository}/actions/runs'
    expired = now - record['created'] >= 24 * 60 * 60
    try:
        if record['run']:
            current = api(f'{endpoint}/{record["run"]}')
            if current['run_attempt'] != record['attempt']:
                record['done'] = True
                write_json(path, record)
                return
            runs = [current]
        else:
            response = api(f'{endpoint}?head_sha={record["revision"]}&event=push&limit=100')
            if response['total_count'] > 100:
                raise RuntimeError('Too many CI runs for one pushed commit')
            runs = [run for run in response['workflow_runs'] if run['head_sha'] == record['revision']]
    except Exception:
        if not expired:
            raise
        runs = []
    failures = [run for run in runs if run['status'] == 'completed' and run['conclusion'] in FAILED
                and not receipt(path, record, run).exists()]
    if expired:
        record['done'] = True
        write_json(path, record)
        return
    # An active delivery agent already owns recovery. Do not leave stale user
    # messages behind its current turn; observe the current CI result when idle.
    if failures and not observe(record['thread'])['idle']:
        return
    if failures:
        lines = [f'CI failure: {repository}. Inspect the original failed jobs and logs, fix the cause within this task, '
                 'verify and continue the authorized CI/CD delivery. Preserve the original failure and follow the delivery gates. '
                 'Check publication separately: a failed evidence upload may follow a successful release.']
        for run in failures:
            lines.append(f'Run {run["id"]}, attempt {run["run_attempt"]}, source {run["head_sha"]}: ' + run['html_url'])
        # Queue acceptance has no idempotency key. Retain an uncertain attempt
        # before calling it; never produce a repair loop after a lost response.
        deliveries = [receipt(path, record, run) for run in failures]
        for delivery in deliveries:
            delivery.parent.mkdir(exist_ok=True)
            write_json(delivery, {'status': 'uncertain', 'thread': record['thread'], 'message': '\n'.join(lines)})
        write_json(path, record)
        notify(record['thread'], '\n'.join(lines))
        for delivery in deliveries:
            write_json(delivery, {'status': 'queued', 'thread': record['thread'], 'message': '\n'.join(lines)})
        print(json.dumps({'event': 'ci.watch.queued', 'thread': record['thread'],
                          'runs': [run['id'] for run in failures]}), flush=True)
    # Leave the push discovery window open for independently scheduled workflows.
    if now - record['created'] >= 120 and runs and all(run['status'] == 'completed' for run in runs):
        record['done'] = True
    elif not runs and now - record['created'] >= 600:
        # A rejected/no-op push or a paths-ignored change starts no workflow.
        record['done'] = True
    write_json(path, record)


def install(repository_root=SOURCE):
    if command(['git', 'rev-parse', 'HEAD'], cwd=repository_root) != command(['git', 'rev-parse', 'main'], cwd=repository_root) or command(['git', 'status', '--porcelain'], cwd=repository_root).strip():
        raise ValueError('Install the hook from clean main')
    if subprocess.run(['git', 'config', '--get', 'core.hooksPath'], cwd=repository_root, capture_output=True).returncode == 0:
        raise ValueError('An existing hooksPath needs explicit integration')
    for tool in ['codex', 'systemctl']:
        if not shutil.which(tool):
            raise ValueError('Missing ' + tool)
    repository = forge_repository(repository_root)
    script = Path(__file__).resolve()
    hooks = Path(command(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], cwd=repository_root).decode().strip()) / 'hooks'
    hooks.mkdir(exist_ok=True)
    hook = hooks / 'pre-push'
    body = f'#!/bin/sh\n# Berry CI failure wakeup\nexec /usr/bin/python3 {shlex.quote(str(script))} push {shlex.quote(repository)} "$@"\n'
    if hook.exists() and hook.read_text() != body:
        raise ValueError('Preserve the existing pre-push hook; integrate it explicitly')
    units = Path.home() / '.config/systemd/user'
    units.mkdir(parents=True, exist_ok=True)
    # Systemd has its own argument syntax; these installed paths must not contain
    # specifiers, quotes or whitespace. No credentials enter a unit or receipt.
    executable_path = os.environ['PATH']
    if not re.fullmatch(r'[/A-Za-z0-9_.-]+', str(script)) or any(char in executable_path for char in '\n\r"%'):
        raise ValueError('Unsupported service path')
    service = f'''[Unit]
Description=Return failed Berry CI builds to their Codex session
[Service]
Type=oneshot
Environment="PATH={executable_path}"
ExecStart=/usr/bin/python3 {script} poll
TimeoutStartSec=10min
UMask=0077
'''
    timer = '''[Unit]
Description=Observe builds launched by Berry Codex sessions
[Timer]
OnStartupSec=30s
OnUnitInactiveSec=60s
[Install]
WantedBy=timers.target
'''
    (units / 'berry-ci-watch.service').write_text(service)
    (units / 'berry-ci-watch.timer').write_text(timer)
    command(['systemctl', '--user', 'daemon-reload'])
    command(['systemctl', '--user', 'enable', '--now', 'berry-ci-watch.timer'])
    hook.write_text(body)
    hook.chmod(0o755)
    print(json.dumps({'hook': str(hook), 'timer': 'berry-ci-watch.timer', 'repository': repository}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    sub.add_parser('install').add_argument('--repository-root', type=Path, default=SOURCE)
    sub.add_parser('poll')
    watch = sub.add_parser('run')
    watch.add_argument('repository')
    watch.add_argument('run', type=int)
    watch.add_argument('--thread', default=os.environ.get('CODEX_THREAD_ID'))
    push = sub.add_parser('push')
    push.add_argument('repository')
    push.add_argument('remote')
    push.add_argument('url')
    args = parser.parse_args()
    if args.action == 'install':
        install(args.repository_root)
    elif args.action == 'run':
        register(args.repository, args.thread, run=args.run)
    elif args.action == 'push':
        import sys
        thread = os.environ.get('CODEX_THREAD_ID')
        if thread and args.remote == 'origin' and args.url.removesuffix('.git') == forge_configuration()[0] + '/' + args.repository:
            for line in sys.stdin:
                _, revision, remote_ref, previous = line.split()
                if remote_ref == 'refs/heads/main' and revision != '0' * 40 and revision != previous:
                    register(args.repository, thread, revision=revision)
    else:
        with writer(STATE):
            for path in sorted(STATE.glob('*.json')):
                try:
                    poll(path)
                except Exception as error:
                    print(json.dumps({'event': 'ci.watch.error', 'watch': path.name, 'detail': str(error)}), flush=True)


if __name__ == '__main__':
    main()
