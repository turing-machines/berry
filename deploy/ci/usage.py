#!/usr/bin/python3
"""Retain workload accounting after CI cleanup and join it to Actions jobs."""
import argparse
from datetime import datetime
import json
from pathlib import Path

from common import gitea, write_json


def rows(paths, gaps):
    for path in sorted(paths):
        try:
            with path.open() as source:
                for number, line in enumerate(source, 1):
                    try:
                        yield json.loads(line)
                    except ValueError:
                        gaps.append({'file': path.name, 'line': number})
        except FileNotFoundError:
            gaps.append({'file': path.name, 'error': 'Journal rotated during collection'})


def native(path, gaps):
    samples, owner, invocation = [], None, None
    if not path.exists():
        return samples
    with path.open(errors='replace') as source:
        for line in source:
            if line.startswith('[ci] invocation '):
                invocation, owner = line.removeprefix('[ci] invocation ').strip(), None
            if not line.startswith('[host] usage '):
                continue
            try:
                value = json.loads(line.removeprefix('[host] usage '))
                if value['schema'] != 1 or invocation is None:
                    raise ValueError('Unknown usage schema or invocation')
                # The lifetime owner emits before creating the child. Nested
                # helpers can write to this stream, but are already accounted
                # by their ancestor Job Object and must never be summed again.
                if owner is None:
                    owner = value['supervisorPid']
                if value['supervisorPid'] == owner:
                    samples.append({**value, 'invocation': invocation})
            except (ValueError, KeyError):
                gaps.append({'file': path.name, 'error': 'Invalid native usage record'})
    return samples


def collect(state, telemetry):
    # The runner holds this state writer through retirement and capture.
    pending = [(path, json.loads(path.read_text())) for path in state.glob('berry-*/run.json')
               if not (path.parent / 'usage.json').exists()]
    pending = [(path, record) for path, record in pending if 'workload' in record and record.get('retired')]
    if not pending:
        return []
    gaps, events, samples = [], {}, {}
    identities = {(record['workload']['session'], record['workload']['id']) for _, record in pending}
    for row in rows(telemetry.glob('events-*.jsonl'), gaps):
        key = row.get('session'), row.get('job')
        if key in identities:
            events.setdefault(key, []).append(row)
    for row in rows(telemetry.glob('windows-*.jsonl'), gaps):
        host = row.get('host') or {}
        for job in (host.get('linux') or {}).get('jobs', []):
            key = host.get('session'), job['id']
            if key in identities:
                samples.setdefault(key, []).append({'time': host['time'], 'unixMs': host['unixMs'],
                    'job': job, 'mode': host.get('decision', {}).get('mode'),
                    'hostCpuC': row.get('cpuC')})
    saved = []
    for path, record in pending:
        key = record['workload']['session'], record['workload']['id']
        own_gaps = list(gaps)
        windows = {name: native(path.parent / (name + '.log'), own_gaps) for name in ['native', 'cleanup']}
        value = {'schema': 1, 'workload': record['workload'],
                 'events': sorted(events.get(key, []), key=lambda row: row['time']),
                 'samples': sorted(samples.get(key, []), key=lambda row: row['unixMs']),
                 'windows': windows, 'gaps': own_gaps}
        # An immutable evidence capture, not another runner lifecycle. A
        # missing terminal record remains unknown, including after a crash.
        write_json(path.parent / 'usage.json', value)
        saved.append(str(path.parent / 'usage.json'))
    return saved


def elapsed(start, finish):
    return (datetime.fromisoformat(finish.replace('Z', '+00:00')) -
            datetime.fromisoformat(start.replace('Z', '+00:00'))).total_seconds()


def observed_window(points, job):
    if not job or not job.get('started_at') or not job.get('completed_at'):
        return None
    start, end = [datetime.fromisoformat(job[key].replace('Z', '+00:00')).timestamp() * 1000
                  for key in ['started_at', 'completed_at']]
    # Bound both observations inside the Actions job. Startup and a long idle
    # listener must not dilute job CPU averages. Do not interpolate missing ends.
    points = sorted(point for point in points if start <= point[0] <= end)
    if len(points) < 2 or points[-1][0] <= points[0][0] or points[-1][1] < points[0][1]:
        return None
    wall = (points[-1][0] - points[0][0]) / 1000
    cpu = points[-1][1] - points[0][1]
    return {'firstSampleUnixMs': points[0][0], 'lastSampleUnixMs': points[-1][0],
            'sampleCount': len(points), 'observedSeconds': wall, 'jobSeconds': (end - start) / 1000,
            'cpuSeconds': cpu, 'meanCores': cpu / wall, 'boundary': 'between-samples-inside-actions-job'}


def summary(evidence, job=None):
    events = evidence['events']
    start = next((row for row in events if row['type'] == 'started'), None)
    finish = next((row for row in events if row['type'] == 'finished'), None)
    stats = finish.get('stats', {}) if finish else {}
    cpu = dict(line.split() for line in stats.get('cpu.stat', '').splitlines())
    seconds = int(cpu['usage_usec']) / 1e6 if 'usage_usec' in cpu else None
    wall = elapsed(start['time'], finish['time']) if start and finish else None
    io = {line.split()[0]: {key: int(value) for key, value in
          (field.split('=') for field in line.split()[1:])} for line in stats['io.stat'].splitlines()} if 'io.stat' in stats else None
    windows = {}
    for name, samples in evidence['windows'].items():
        if not samples:
            windows[name] = None
            continue
        invocations = {}
        for sample in samples:
            invocations.setdefault(sample['invocation'], []).append(sample)
        windows[name] = []
        for entries in invocations.values():
            last = entries[-1]
            points = [(sample['unixMs'], sample['cpuUserSeconds'] + sample['cpuKernelSeconds']) for sample in entries]
            total = points[-1][1]
            windows[name].append({**last, 'cpuSeconds': total,
                                 'meanCores': total / (last['elapsedMs'] / 1000) if last['elapsedMs'] else None,
                                 'jobWindow': observed_window(points, job),
                                 'sampleCount': len(entries), 'boundary': 'before-lifetime-handle-close'})
    return {'linux': {'boundary': 'controller-cgroup-including-linux-descendants',
                     'complete': finish is not None, 'elapsedSeconds': wall, 'cpuSeconds': seconds,
                     'meanCores': seconds / wall if seconds is not None and wall else None,
                     'peakMemoryBytes': int(stats['memory.peak']) if 'memory.peak' in stats else None,
                     'memoryEvents': dict(line.split() for line in stats.get('memory.events', '').splitlines()) if 'memory.events' in stats else None,
                     'blockIoByDevice': io, 'sampleCount': len(evidence['samples']),
                     'jobWindow': observed_window([(sample['unixMs'], int(sample['job']['cpu']['usage_usec']) / 1e6)
                                                   for sample in evidence['samples'] if 'usage_usec' in sample['job']['cpu']], job)},
            'windows': windows, 'journalGaps': evidence['gaps']}


def report(states, repository, run):
    records = {}
    for state in states:
        for path in state.glob('berry-*/run.json'):
            record = json.loads(path.read_text())
            if 'runner' in record:
                records[record['runner']] = (path, record)
    result = gitea('repos/' + repository + '/actions/runs/' + str(run))
    jobs, page = [], 1
    while True:
        batch = gitea('repos/' + repository + '/actions/runs/' + str(run) + '/jobs?filter=all&limit=100&page=' + str(page))['jobs']
        jobs.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    output = []
    for job in jobs:
        found = records.get(job['runner_id'])
        path, record = found if found else (None, None)
        usage = path.parent / 'usage.json' if path else None
        output.append({**{key: job.get(key) for key in ['id', 'name', 'run_attempt', 'runner_id', 'status', 'conclusion', 'started_at', 'completed_at']},
                       'runner_name': record['name'] if record else None,
                       'steps': [{**step, 'elapsedSeconds': elapsed(step['started_at'], step['completed_at'])
                                  if step.get('started_at') and step.get('completed_at') and step['status'] == 'completed' else None}
                                 for step in job['steps']],
                       'workload': record.get('workload') if record else None,
                       'evidence': str(usage) if usage and usage.exists() else None,
                       'resources': summary(json.loads(usage.read_text()), job) if usage and usage.exists() else None})
    return {'repository': repository, 'run': run, 'source': result['head_sha'], 'url': result['html_url'], 'jobs': output}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['report'])
    parser.add_argument('--state', type=Path, required=True, action='append')
    parser.add_argument('--repository', default='turing-machines/berry')
    parser.add_argument('--run', type=int, required=True)
    args = parser.parse_args()
    output = report(args.state, args.repository, args.run)
    print(json.dumps(output, indent=2))
