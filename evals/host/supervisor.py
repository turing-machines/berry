#!/usr/bin/python3
"""Own the laptop's development workload cgroup and bounded telemetry session."""
import asyncio
import base64
import datetime as dt
import json
import os
from pathlib import Path
import signal
import socket
import struct
import time
import uuid
from policy import Policy
from settings import load, implementation
from journal import retain


def utc():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def atomic(path, value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value))
    # Windows readers can briefly deny replacement on the shared mount. Keep
    # the complete previous heartbeat until publication succeeds; a persistent
    # permission failure still fails closed after a bounded 200 ms allowance.
    for attempt in range(9):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == 8:
                raise
            time.sleep(0.025)


def kv(path):
    return dict(line.split(maxsplit=1) for line in path.read_text().splitlines())


class Host:
    def __init__(self, config):
        self.config = config
        self.implementation = implementation()
        self.limits, self.policy_identity = load()
        self.session = uuid.uuid4().hex
        self.directory = Path(config['windowsDirectory'])
        self.directory.mkdir(parents=True, exist_ok=True)
        self.socket = Path(config['socket'])
        self.socket.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.base = Path('/sys/fs/cgroup') / Path('/proc/self/cgroup').read_text().strip().split('::')[1].lstrip('/')
        control = self.base / 'control'
        control.mkdir(exist_ok=True)
        (control / 'cgroup.procs').write_text(str(os.getpid()))
        (self.base / 'cgroup.subtree_control').write_text('+cpu +memory +pids')
        (control / 'cpu.weight').write_text(str(self.limits['linux']['controlCpuWeight']))
        self.work = self.base / 'work'
        self.work.mkdir(exist_ok=True)
        (self.work / 'cgroup.subtree_control').write_text('+cpu +memory +pids')
        self.slice = self.base.parent
        self.policy = Policy(limits=self.limits)
        self.queue = []
        self.active = {}
        self.last_busy = time.monotonic()
        self.changed = asyncio.Event()
        self.last_status = None
        self.server = None
        self.events = (self.directory / ('events-' + self.session + '.jsonl')).open('x')
        self.event_bytes = 0
        self.previous_processes = {}
        self.previous_time = time.monotonic()
        self.failure = None
        self.last_sensor = None
        self.previous_cpu = None
        self.policy_error = None

    def completed(self, task):
        if not task.cancelled() and task.exception():
            self.failure = str(task.exception())
            self.changed.set()

    def evidence(self):
        now = time.monotonic()
        processes, top = {}, []
        for path in Path('/proc').glob('[0-9]*/stat'):
            try:
                raw = path.read_text(); end = raw.rindex(')'); fields = raw[end+2:].split()
                key = (path.parent.name, fields[19])
                ticks = int(fields[11]) + int(fields[12])
                processes[key] = ticks
                delta = ticks - self.previous_processes.get(key, ticks)
                if delta:
                    top.append({'pid': int(key[0]), 'name': raw[raw.index('(')+1:end],
                                'cpuCores': delta / os.sysconf('SC_CLK_TCK') / (now-self.previous_time)})
            except (OSError, ValueError, IndexError): pass
        self.previous_processes, self.previous_time = processes, now
        return {'cpu': kv(self.slice/'cpu.stat'), 'memoryBytes': int((self.slice/'memory.current').read_text()),
                'topLinuxProcesses': sorted(top, key=lambda item: item['cpuCores'], reverse=True)[:self.limits['journal']['topProcesses']],
                'jobs': [{'id': job['id'], 'label': job['request'].get('label'),
                          'pid': job['child'].pid if job.get('child') else None,
                          'cpu': kv(job['group']/'cpu.stat') if job.get('group') and job['group'].exists() else {}}
                         for job in self.active.values()]}

    def record(self, kind, **fields):
        value = {'time': utc(), 'type': kind, 'session': self.session, **fields}
        line = json.dumps(value) + '\n'
        if self.event_bytes + len(line) > self.limits['journal']['fileBytes']:
            self.events.close()
            self.events = (self.directory / ('events-' + self.session + '-' + uuid.uuid4().hex + '.jsonl')).open('x')
            self.event_bytes = 0
        self.events.write(line)
        self.events.flush()
        os.fsync(self.events.fileno())
        self.event_bytes += len(line)
        retain(self.directory, Path(self.events.name), limits=self.limits)

    async def send(self, job, **message):
        try:
            job['writer'].write(json.dumps(message).encode() + b'\n')
            await job['writer'].drain()
        except (ConnectionError, BrokenPipeError):
            job['cancel'] = True

    async def command(self, *args):
        child = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            out, error = await asyncio.wait_for(child.communicate(), self.limits['lifecycle']['commandSeconds'])
        except BaseException:
            child.kill()
            await child.wait()
            raise
        if child.returncode:
            raise RuntimeError(Path(args[0]).name + ': ' + error.decode(errors='replace')[:300])
        return out.decode().strip()

    def observe(self):
        try:
            limits, identity = load()
            if identity != self.policy_identity:
                self.policy.configure(limits)
                self.limits, self.policy_identity = limits, identity
                self.record('policy-updated', policyRevision=limits['revision'], policySha256=identity)
            self.policy_error = None
        except (OSError, ValueError, KeyError, AssertionError) as error:
            # An invalid settings edit cannot cancel already accepted work.
            message = str(error)
            if message != self.policy_error: self.record('policy-update-refused', error=message)
            self.policy_error = message
        temperature, gpu, age, sensor_session = None, None, float('inf'), None
        sensor_error = None
        try:
            self.last_sensor = json.loads((self.directory / 'latest.json').read_text(encoding='utf-8-sig'))
        except (OSError, ValueError) as error:
            sensor_error = str(error)[:200]
        try:
            sensor = self.last_sensor if isinstance(self.last_sensor, dict) else {}
            age = time.time() - sensor['unixMs'] / 1000
            if sensor.get('cpuTemperatureValid'):
                temperature = sensor['cpuC']
            sensor_session = sensor.get('hostSession')
            gpu = sensor.get('gpuLenovoC')
        except (OSError, ValueError, KeyError, TypeError):
            temperature, gpu, age = None, None, float('inf')
        if not isinstance(temperature, (float, int)) or isinstance(temperature, bool): temperature = None
        if not isinstance(gpu, (float, int)) or isinstance(gpu, bool): gpu = None
        if sensor_session != self.session:
            temperature, gpu = None, None
        memory = kv(Path('/proc/meminfo'))
        available = int(memory['MemAvailable:'].split()[0]) * 1024
        pressure = {}
        for resource in ['cpu', 'memory', 'io']:
            first = Path('/proc/pressure', resource).read_text().splitlines()[0]
            pressure[resource] = float(dict(word.split('=') for word in first.split()[1:])['avg10'])
        counters = [int(value) for value in Path('/proc/stat').read_text().splitlines()[0].split()[1:9]]
        total, idle = sum(counters), counters[3]+counters[4]
        busy = None
        if self.previous_cpu and total > self.previous_cpu[0]:
            busy = 1 - (idle-self.previous_cpu[1])/(total-self.previous_cpu[0])
        self.previous_cpu = total, idle
        decision = self.policy.observe(time.monotonic(), temperature, age, available, pressure, bool(self.queue or self.active), busy,
                                       (sensor.get('unixMs', 0) / 1000) if isinstance(sensor.get('unixMs'), (int, float)) else None)
        return {'cpuC': temperature, 'gpuC': gpu, 'sensorAgeSeconds': age if age != float('inf') else None,
                'sensorReadError': sensor_error, 'policySha256': self.policy_identity, 'policyUpdateError': self.policy_error,
                'memoryAvailableBytes': available, 'hostCpuBusyFraction': busy, 'pressure': pressure, **decision}

    async def accept(self, reader, writer):
        job = None
        try:
            credentials = writer.get_extra_info('socket').getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
            _, uid, _ = struct.unpack('3i', credentials)
            if uid != os.getuid():
                raise ValueError('Workload peer differs from service user')
            request = json.loads(await asyncio.wait_for(reader.readline(), self.limits['lifecycle']['requestSeconds']))
            argv, cwd, env = request['command'], request['cwd'], request['environment']
            if not isinstance(argv, list) or not argv or not all(isinstance(x, str) and '\0' not in x for x in argv):
                raise ValueError('Invalid command')
            if not isinstance(cwd, str) or not Path(cwd).is_dir() or not isinstance(env, dict) or not all(isinstance(k,str) and isinstance(v,str) for k,v in env.items()):
                raise ValueError('Invalid workload context')
            if len(self.queue) >= self.limits['lifecycle']['queueMaximum']:
                raise ValueError('Workload queue is full')
            job = {'id': uuid.uuid4().hex, 'request': request, 'writer': writer, 'cancel': False,
                   'done': asyncio.Event(), 'queued': time.monotonic()}
            self.queue.append(job)
            self.last_busy = time.monotonic()
            self.record('queued', job=job['id'], label=str(request.get('label', 'command'))[:100], cwd=cwd)
            await self.send(job, type='status', message='queued; shared temperature and CPU guard active')
            self.changed.set()
            async def watch():
                try:
                    while not job['done'].is_set():
                        line = await reader.readline()
                        if not line or json.loads(line).get('cancel'): break
                finally:
                    job['cancel'] = True
                    self.changed.set()
            observer = asyncio.create_task(watch())
            await job['done'].wait()
            observer.cancel()
            await asyncio.gather(observer, return_exceptions=True)
        except Exception as error:
            if job:
                job['cancel'] = True
            try:
                writer.write(json.dumps({'type':'status','message':str(error)}).encode()+b'\n')
                await writer.drain()
            except ConnectionError:
                pass
        finally:
            writer.close()

    async def cancel(self, job, reason):
        if job.get('stopping'):
            return
        job['stopping'] = reason
        self.record('cancelling', job=job['id'], reason=reason)
        await self.send(job, type='status', message=reason + '; cancelling original work, no automatic retry')
        group = job.get('group')
        if group:
            # cgroup membership includes detached descendants, unlike a PID or
            # process group alone. Graceful cleanup precedes the final fence.
            for pid in (group / 'cgroup.procs').read_text().split():
                try: os.kill(int(pid), signal.SIGTERM)
                except ProcessLookupError: pass
            await asyncio.sleep(self.limits['lifecycle']['cancelGraceSeconds'])
            if group.exists():
                (group / 'cgroup.kill').write_text('1')

    async def execute(self, job, admitted_cpus):
        identifier = job['id']
        group = self.work / identifier
        request = job['request']
        environment = dict(request['environment'])
        environment.update({'BERRY_WORKLOAD_ID': identifier, 'BERRY_WORKLOAD_SESSION': self.session,
                            'BERRY_WORKLOAD_CGROUP_PARENT': 'berry-workloads.slice',
                            'BERRY_WORKLOAD_CONFIG': self.config['configPath'],
                            'BERRY_WORKLOAD_WORKERS': str(max(1, min(self.limits['cpu']['maximumWorkers'], int(admitted_cpus)))),
                            'BERRY_WORKLOAD_TELEMETRY': self.config['windowsPath'],
                            'BERRY_WORKLOAD_DOCKER_HOST': self.config['dockerHost'],
                            'PATH': self.config['bin'] + ':' + environment.get('PATH', '/usr/bin:/bin')})
        def contain():
            os.setsid()
            (group / 'cgroup.procs').write_text(str(os.getpid()))
            Path('/proc/self/oom_score_adj').write_text(str(self.limits['linux']['jobOomScore']))
        code = 125
        try:
            group.mkdir()
            job['group'] = group
            (group / 'memory.max').write_text(str(self.limits['linux']['jobMemoryBytes']))
            (group / 'pids.max').write_text(str(self.limits['linux']['jobTasks']))
            child = await asyncio.create_subprocess_exec(*request['command'], cwd=request['cwd'], env=environment,
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, preexec_fn=contain)
            job['child'] = child
            self.record('started', job=identifier, pid=child.pid, cpus=admitted_cpus)
            await self.send(job, type='status', message='running; aggregate CPU budget ' + str(admitted_cpus) + '; journal ' + str(self.directory))
            async def forward(stream, kind):
                while True:
                    data = await stream.read(32768)
                    if not data: break
                    await self.send(job, type=kind, data=base64.b64encode(data).decode())
            pumps = [asyncio.create_task(forward(child.stdout,'stdout')), asyncio.create_task(forward(child.stderr,'stderr'))]
            code = await child.wait()
            # Terminated parents must not leave quiet, detached workers alive.
            if group.exists(): (group / 'cgroup.kill').write_text('1')
            await asyncio.gather(*pumps)
            if job.get('stopping'):
                code = 125
        except Exception as error:
            await self.send(job, type='status', message=str(error))
        finally:
            if group.exists(): (group / 'cgroup.kill').write_text('1')
            # Only containers labelled by this exact invocation are stopped.
            try:
                ids = await self.command('/usr/bin/docker', '--host', self.config['dockerHost'], 'ps', '-q', '--filter', 'label=berry.workload=' + identifier) if any(self.slice.glob('docker-*.scope')) else ''
                if ids:
                    await self.command('/usr/bin/docker', '--host', self.config['dockerHost'], 'stop', '--time', str(self.limits['lifecycle']['containerStopSeconds']), *ids.split())
            except Exception as error:
                self.record('container-cleanup-error', job=identifier, error=str(error))
                code = 125
            stats = {name:(group/name).read_text().strip() for name in ['cpu.stat','memory.peak','memory.events'] if (group/name).exists()}
            self.record('finished', job=identifier, code=code, reason=job.get('stopping'), stats=stats)
            for _ in range(30):
                try: group.rmdir(); break
                except OSError: await asyncio.sleep(.1)
            self.active.pop(identifier, None)
            self.last_busy = time.monotonic()
            await self.send(job, type='exit', code=code if code >= 0 else 128-code)
            job['done'].set()
            self.changed.set()

    async def run(self):
        self.socket.unlink(missing_ok=True)
        self.server = await asyncio.start_unix_server(self.accept, path=str(self.socket), limit=self.limits['lifecycle']['requestBytes'])
        self.socket.chmod(0o600)
        self.record('host-start', maximumCpus=self.policy.maximum, policySha256=self.policy_identity)
        atomic(self.directory/'host.json', {'session':self.session,'implementation':self.implementation,'time':utc(),'unixMs':int(time.time()*1000),'active':[],'queued':0})
        ready_deadline = time.monotonic() + self.limits['lifecycle']['sensorStartupSeconds']
        tasks = set()
        try:
            # This sole host has not admitted any work yet. A collector kept
            # alive by the widget can adopt installed code here without racing
            # accepted jobs or an external idle-window watcher.
            await self.command(self.config['powershell'], '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
                r"$ErrorActionPreference='Stop';"
                r"$task=Get-ScheduledTask -TaskName BerryWorkloadTelemetry;"
                r"$source=Join-Path $env:ProgramData 'BerryWorkloads\telemetry.ps1';"
                r"if($task.Actions.Arguments -notlike ('*'+$source+'*')){throw 'Unexpected collector task'};"
                r"$expected=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant();"
                "$latest=Join-Path '" + self.config['windowsPath'].replace("'", "''") + "' 'latest.json';"
                r"$observed=$null;try{$observed=Get-Content -Raw -LiteralPath $latest|ConvertFrom-Json}catch{};"
                r"if($task.State -eq 'Running' -and $observed.implementation -ne $expected){Stop-ScheduledTask -TaskName BerryWorkloadTelemetry};"
                r"Start-ScheduledTask -TaskName BerryWorkloadTelemetry -ErrorAction Stop")
            while True:
                if self.failure: raise RuntimeError('Workload supervision failed: ' + self.failure)
                retain(self.directory, Path(self.events.name), limits=self.limits)
                status = self.observe()
                (self.slice/'cpu.max').write_text(str(int(status['cpus']*100000))+' 100000')
                document = {'session':self.session,'implementation':self.implementation,'time':utc(),'unixMs':int(time.time()*1000),
                            'active':list(self.active),'queued':len(self.queue),'decision':status, 'linux': self.evidence()}
                atomic(self.directory/'host.json', document)
                for job in list(self.active.values()):
                    if job['cancel'] or status['stop']:
                        task = asyncio.create_task(self.cancel(job, 'client-cancelled' if job['cancel'] else status['reason']))
                        tasks.add(task); task.add_done_callback(tasks.discard); task.add_done_callback(self.completed)
                for job in list(self.queue):
                    expired = time.monotonic()-job['queued'] > self.limits['lifecycle']['queueSeconds']
                    unavailable = time.monotonic()>ready_deadline and status['reason']=='temperature-unavailable'
                    if job['cancel'] or expired or unavailable:
                        self.queue.remove(job)
                        await self.send(job, type='status', message='admission refused: '+('cancelled' if job['cancel'] else 'sensor unavailable' if unavailable else 'queue deadline'))
                        await self.send(job,type='exit',code=125)
                        self.record('not-run',job=job['id'],reason='admission-refused')
                        job['done'].set()
                while status['admit'] and self.queue and len(self.active)<status['slots']:
                    job = self.queue.pop(0)
                    self.active[job['id']] = job
                    task = asyncio.create_task(self.execute(job, status['cpus']))
                    tasks.add(task); task.add_done_callback(tasks.discard); task.add_done_callback(self.completed)
                if not self.active and not self.queue and time.monotonic()-self.last_busy > self.limits['lifecycle']['idleSeconds']:
                    break
                self.changed.clear()
                try: await asyncio.wait_for(self.changed.wait(), self.limits['lifecycle']['sampleSeconds'])
                except asyncio.TimeoutError: pass
        finally:
            self.server.close()
            await self.server.wait_closed()
            for job in list(self.active.values()):
                await self.cancel(job, 'host-stopped')
            if tasks: await asyncio.gather(*tasks, return_exceptions=True)
            atomic(self.directory/'host.json', {'session':self.session,'implementation':self.implementation,'time':utc(),'unixMs':int(time.time()*1000),'stopped':True})
            self.record('host-stop')
            self.events.close()
            self.socket.unlink(missing_ok=True)


if __name__ == '__main__':
    config = json.loads(Path(os.environ['BERRY_WORKLOAD_CONFIG']).read_text())
    async def main():
        task = asyncio.current_task()
        for sig in (signal.SIGINT, signal.SIGTERM):
            asyncio.get_running_loop().add_signal_handler(sig, task.cancel)
        await Host(config).run()
    asyncio.run(main())
