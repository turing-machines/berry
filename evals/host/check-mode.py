"""Bounded installed-host and actual Windows widget/job mode witnesses."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
from settings import implementation

source = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True)
parser.add_argument('--widget-build')
parser.add_argument('--linux', action='store_true')
args = parser.parse_args()
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)
config = json.loads((Path.home()/'.config/berry/workloads.json').read_text())
directory = Path(config['windowsDirectory'])
def host():
    try: return json.loads((directory/'host.json').read_text())
    except (FileNotFoundError, json.JSONDecodeError): return {}
def wait(condition, seconds=8):
    deadline = time.monotonic()+seconds
    while True:
        value = condition()
        if value: return value
        if time.monotonic() >= deadline: raise RuntimeError('Mode witness timed out')
        time.sleep(.025)

if args.widget_build:
    build = json.loads(Path(args.widget_build).read_text())
    for path, expected in [(build['executable'], build['exeSha256']), (build['windowsGuard'], build['windowsGuardSha256'])]:
        assert hashlib.sha256(Path(path).read_bytes()).hexdigest() == expected
    observed = host()
    assert not observed.get('stopped') and time.time()*1000-observed['unixMs']<6000, 'A live host session is required'
    wp = lambda path: subprocess.check_output(['wslpath','-w',str(path)],text=True).strip()
    command = subprocess.list2cmdline([r'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe',
        '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',wp(source/'test-mode.ps1'),
        '-Job',wp(build['windowsGuard']),'-Widget',wp(build['executable']),'-Output',wp(output/'windows.json')])
    with (output/'windows.log').open('wb') as log:
        child = subprocess.Popen([build['windowsGuard'],'55000',wp(output),command,config['windowsPath'],observed['session']],
                                 stdin=subprocess.PIPE,stdout=log,stderr=log)
        try: code = child.wait(timeout=60)
        finally:
            child.stdin.close()
            if child.poll() is None: child.wait(timeout=8)
        assert code == 0, (output/'windows.log').read_text()
    print((output/'windows.json').read_text(encoding='utf-8-sig'), flush=True)

if args.linux:
    # This controller must remain outside the host so each submission has its
    # own lifetime and can actually queue. Children only wait; no load heating.
    assert '/berry-workloads.service/work/' not in Path('/proc/self/cgroup').read_text()
    installed = implementation(config['bin'])
    assert installed == implementation(), 'Installed host code differs'
    current = host()
    assert current.get('stopped') or current.get('implementation') == installed, 'Older accepted work must drain first'
    selection = directory/'mode'
    original = selection.read_bytes() if selection.exists() else None
    children = []
    def select(mode):
        temporary = selection.with_name('mode.witness.tmp')
        temporary.write_text(mode+'\n');temporary.replace(selection)
    try:
        select('guarded')
        count = 10
        for index in range(count):
            marker = output/('linux-'+str(index)+'.json')
            script = "import os,time,json;from pathlib import Path;p=Path("+repr(str(marker))+");p.write_text(json.dumps({'pid':os.getpid(),'cgroup':Path('/proc/self/cgroup').read_text()}));time.sleep(60)"
            log = (output/('linux-'+str(index)+'.log')).open('wb')
            child = subprocess.Popen(['/usr/bin/python3',config['client'],'/usr/bin/python3','-c',script],stdout=log,stderr=log)
            children.append((child,log))
        queued = wait(lambda: host() if host().get('queued',0)>0 and host().get('decision',{}).get('mode')=='guarded' else None, 45)
        slice_path = Path('/sys/fs/cgroup/berry.slice/berry-workloads.slice')
        began = time.monotonic();select('unrestricted')
        wait(lambda: (slice_path/'cpu.max').read_text().strip()=='max 100000')
        capacity_latency = (time.monotonic()-began)*1000
        free = wait(lambda: host() if host().get('decision',{}).get('mode')=='unrestricted' else None)
        latency = (time.monotonic()-began)*1000
        wait(lambda: all((output/('linux-'+str(i)+'.json')).exists() for i in range(count)))
        markers = [json.loads((output/('linux-'+str(i)+'.json')).read_text()) for i in range(count)]
        groups = [Path('/sys/fs/cgroup')/m['cgroup'].strip().split('::')[1].lstrip('/') for m in markers]
        for group in groups:
            assert (group/'memory.max').read_text().strip()=='max'
            assert (group/'pids.max').read_text().strip()=='max'
        assert slice_path == groups[0].parent.parent.parent
        assert (slice_path/'cpu.max').read_text().strip()=='max 100000'
        began=time.monotonic();select('guarded')
        wait(lambda: (slice_path/'cpu.max').read_text().strip()!='max 100000')
        capacity_restored=(time.monotonic()-began)*1000
        guarded=wait(lambda: host() if host().get('decision',{}).get('mode')=='guarded' else None)
        restored=(time.monotonic()-began)*1000
        for marker,group in zip(markers,groups):
            assert str(marker['pid']) in (group/'cgroup.procs').read_text().split()
            assert (group/'memory.max').read_text().strip()!='max'
        result={'passed':True,'implementation':installed,'queuedBefore':queued['queued'],'admitted':count,
                'capacitySwitchMilliseconds':capacity_latency,'capacityRestoreMilliseconds':capacity_restored,
                'receiptSwitchMilliseconds':latency,'receiptRestoreMilliseconds':restored,'originalPids':[m['pid'] for m in markers],
                'unrestricted':free['decision'],'guarded':guarded['decision']}
        (output/'linux.json').write_text(json.dumps(result,indent=2)+'\n')
        print(json.dumps(result),flush=True)
    finally:
        if original is None: selection.unlink(missing_ok=True)
        else:
            temporary=selection.with_name('mode.witness.tmp');temporary.write_bytes(original);temporary.replace(selection)
        for child,log in children:
            if child.poll() is None: child.terminate()
        for child,log in children:
            try:
                try: child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill();child.wait(timeout=5)
            finally: log.close()
