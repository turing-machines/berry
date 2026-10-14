"""Real cgroup/Docker switching in a private host; never change the user's mode."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import uuid

parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True)
args = parser.parse_args()
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)
source = Path(__file__).resolve().parent
configured = json.loads((Path.home()/'.config/berry/workloads.json').read_text())
fixture = Path(tempfile.mkdtemp(prefix='berry-mode-environments-'))
unit = 'berryaudit' + uuid.uuid4().hex
slice_name = unit + '.slice'
slice_path = Path('/sys/fs/cgroup')/slice_name
container = unit
docker = ['/usr/bin/docker', '--host', configured['dockerHost']]
children = []
stop = threading.Event()
sensor = threading.Event()
sensor.set()

def atomic(path, value):
    temporary = path.with_suffix('.new')
    temporary.write_text(value)
    temporary.replace(path)

def wait(condition, timeout=15):
    deadline = time.monotonic()+timeout
    while time.monotonic() < deadline:
        value = condition()
        if value: return value
        time.sleep(.02)
    raise RuntimeError('Environment witness timed out')

def host():
    try: return json.loads((fixture/'host.json').read_text())
    except (OSError, ValueError): return {}

def root(code, *arguments):
    subprocess.run([configured['wsl'], '-d', configured['distribution'], '-u', 'root', '--',
                    '/usr/bin/python3', '-c', code, *map(str, arguments)], check=True, timeout=30)

def select(mode):
    atomic(fixture/'mode', mode+'\n')

def submit(name, body):
    log = (output/(name+'.log')).open('wb')
    env = dict(os.environ, BERRY_WORKLOAD_CONFIG=str(fixture/'config.json'))
    child = subprocess.Popen(['/usr/bin/python3', str(fixture/'client.py'), '/usr/bin/python3', '-c', body], env=env, stdout=log, stderr=log)
    children.append((child, log))
    return child

def marker_body(name):
    return "import os,time,json;from pathlib import Path;Path("+repr(str(output/(name+'.json')))+").write_text(json.dumps({'pid':os.getpid(),'group':Path('/proc/self/cgroup').read_text().strip().split('::')[1]}));time.sleep(90)"

def telemetry():
    while not stop.wait(.1):
        current = host()
        if sensor.is_set() and current.get('session'):
            atomic(fixture/'latest.json', json.dumps({'unixMs':time.time()*1000, 'cpuC':60, 'cpuTemperatureValid':True, 'hostSession':current['session']}))

thread = threading.Thread(target=telemetry)
result = {'fixture':str(fixture), 'slice':slice_name, 'scope':'Actual Linux host and Docker CPU container; controlled private telemetry and limits; user policy untouched'}
try:
    for name in ('settings.py','policy.py','supervisor.py','client.py','journal.py','cleanup.py','fence.py','npm-shell','docker','windows-job.cjs'):
        shutil.copy2(source/name, fixture/name)
    limits = json.loads((source/'limits.json').read_text())
    limits['cpu'].update(initial=1, maximum=1, maximumWorkers=1)
    limits['pressure'].update(minimumAvailableBytes=1024, memoryPsiPercent=100, cpuPsiPercent=100, ioPsiPercent=100)
    limits['linux'].update(memoryBytes=536870912, jobMemoryBytes=268435456)
    (fixture/'limits.json').write_text(json.dumps(limits))
    config = dict(configured, configPath=str(fixture/'config.json'), bin=str(fixture), client=str(fixture/'client.py'), socket=str(fixture/'host.sock'), windowsDirectory=str(fixture), windowsPath=str(fixture), powershell='/usr/bin/true')
    (fixture/'config.json').write_text(json.dumps(config))
    select('guarded')
    root('''import sys,subprocess
from pathlib import Path
unit,folder,user=sys.argv[1:]
root=Path('/run/systemd/system')
(root/(unit+'.slice')).write_text('[Slice]\\nCPUAccounting=yes\\nMemoryAccounting=yes\\nTasksAccounting=yes\\n')
controls=' '.join('/sys/fs/cgroup/'+unit+'.slice/'+n for n in ['cpu.max','memory.max','memory.swap.max','pids.max'])
(root/(unit+'.service')).write_text('[Service]\\nType=simple\\nUser='+user+'\\nSlice='+unit+'.slice\\nDelegate=cpu memory pids\\nEnvironment=BERRY_WORKLOAD_CONFIG='+folder+'/config.json\\nExecStartPre=+/usr/bin/chown '+user+' '+controls+'\\nExecStart=/usr/bin/python3 '+folder+'/supervisor.py\\nKillMode=control-group\\nTimeoutStopSec=10\\n')
subprocess.run(['systemctl','daemon-reload'],check=True)
subprocess.run(['systemctl','start',unit+'.service'],check=True)
''', unit, fixture, str(os.getuid()))
    thread.start()
    wait(lambda: host().get('session'))
    for i in range(3): submit('job'+str(i), marker_body('job'+str(i)))
    queued = wait(lambda: (h if len(h.get('active', []))==1 and h.get('queued')==2 else None) if (h:=host()) else None)
    result['queuedGuarded'] = queued['queued']
    began=time.monotonic();select('unrestricted')
    wait(lambda: (slice_path/'cpu.max').read_text().strip()=='max 100000')
    result['linuxRemoveMilliseconds']=(time.monotonic()-began)*1000
    wait(lambda: all((output/('job'+str(i)+'.json')).exists() for i in range(3)))
    markers=[json.loads((output/('job'+str(i)+'.json')).read_text()) for i in range(3)]
    # Exercise the actual Docker argument owner, mapping only its parent name
    # to this private slice so the real user's policy never changes.
    body="import importlib.machinery,os,subprocess,sys;sys.path.insert(0,"+repr(str(fixture))+");module=importlib.machinery.SourceFileLoader('guard',"+repr(str(fixture/'docker'))+").load_module();"+\
         "args=module.guarded(['run','--rm','--name',"+repr(container)+",'--entrypoint','/bin/sh','alpine:3','-c','sleep 90'],dict(os.environ,DOCKER_HOST="+repr(configured['dockerHost'])+"),True);"+\
         "assert '--cgroup-parent=berry-workloads.slice' in args;args[args.index('--cgroup-parent=berry-workloads.slice')]='--cgroup-parent="+slice_name+"';"+\
         "raise SystemExit(subprocess.call("+repr(docker)+"+args))"
    container_client=submit('container',body)
    def inspected():
        attempt=subprocess.run(docker+['inspect',container],capture_output=True,text=True)
        if attempt.returncode: return None
        info=json.loads(attempt.stdout)[0]
        return info if info['State']['Running'] else None
    info=wait(inspected)
    began=time.monotonic()
    wait(lambda: (slice_path/'cpu.max').read_text().strip()=='max 100000' and (slice_path/'memory.max').read_text().strip()=='max', .75)
    result['containerParentReassertMilliseconds']=(time.monotonic()-began)*1000
    container_pid=info['State']['Pid']
    result['container']={'pid':container_pid,'parent':info['HostConfig']['CgroupParent'],'owner':info['Config']['Labels']['berry.workload']}
    assert slice_name in Path('/proc/'+str(container_pid)+'/cgroup').read_text()
    for marker in markers:
        group=Path('/sys/fs/cgroup')/marker['group'].lstrip('/')
        assert (group/'memory.max').read_text().strip()=='max'
    began=time.monotonic();select('guarded')
    wait(lambda: (slice_path/'cpu.max').read_text().strip()=='100000 100000')
    wait(lambda: all((Path('/sys/fs/cgroup')/m['group'].lstrip('/')/'memory.max').read_text().strip()!='max' for m in markers))
    result['linuxRestoreMilliseconds']=(time.monotonic()-began)*1000
    assert inspected()['State']['Pid']==container_pid
    for marker in markers:
        assert str(marker['pid']) in (Path('/sys/fs/cgroup')/marker['group'].lstrip('/')/'cgroup.procs').read_text().split()
    result['sameLinuxAndContainerProcesses']=True
    submit('waiting',marker_body('waiting'))
    wait(lambda: host().get('queued')==1)
    sensor.clear()
    (fixture/'latest.json').unlink(missing_ok=True)
    select('unrestricted')
    wait(lambda: (output/'waiting.json').exists())
    wait(lambda: host().get('queued')==0 and host().get('decision',{}).get('admit'))
    # The missing-sensor observation must outlast freshness and still accept a
    # newly submitted job, rather than accidentally using one cached sample.
    time.sleep(limits['temperature']['freshSeconds']+.2)
    submit('no-sensor',marker_body('no-sensor'))
    wait(lambda: (output/'no-sensor.json').exists())
    assert host()['decision']['admit'] and not host()['decision']['stop']
    result['missingSensorAdmission']=True
    container_client.terminate()
    wait(lambda: inspected() is None)
    assert all(Path('/proc/'+str(m['pid'])).exists() for m in markers)
    result['containerCancellationPreservesPeers']=True
    result['passed']=True
except BaseException as error:
    result.update(passed=False,error=repr(error))
    raise
finally:
    stop.set()
    if thread.is_alive(): thread.join(2)
    for child,log in children:
        if child.poll() is None: child.terminate()
    for child,log in children:
        try: child.wait(timeout=12)
        except subprocess.TimeoutExpired: child.kill();child.wait(timeout=3)
        log.close()
    subprocess.run(docker+['rm','-f',container],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
    root('''import sys,subprocess
from pathlib import Path
unit=sys.argv[1]
subprocess.run(['systemctl','stop',unit+'.service',unit+'.slice'],check=False)
for suffix in ['.service','.slice']: (Path('/run/systemd/system')/(unit+suffix)).unlink(missing_ok=True)
subprocess.run(['systemctl','daemon-reload'],check=True)
''',unit)
    for path in fixture.glob('events-*.jsonl'): shutil.copy2(path, output/path.name)
    if (fixture/'host.json').exists(): shutil.copy2(fixture/'host.json',output/'host.json')
    (output/'verified.json').write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result),flush=True)
