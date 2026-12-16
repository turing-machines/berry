"""Publish an already built Windows workload helper without replacing old images."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import uuid


def windows_temp_directory(config):
    windows_temp = subprocess.check_output([config['powershell'], '-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'], text=True).strip()
    return Path(subprocess.check_output(['wslpath', '-u', windows_temp], text=True).strip())


def install(config, build_path):
    source = Path(__file__).resolve().parent
    repo = source.parent.parent
    build = json.loads(Path(build_path).read_text())
    names = ['evals/windows/job.cs', 'evals/host/HostPolicy.cs']
    hashes = {name: hashlib.sha256((repo/name).read_bytes()).hexdigest() for name in names}
    if any(build['sourceSha256'].get(name) != value for name, value in hashes.items()):
        raise ValueError('Windows helper sources changed: build the final native helper before delivery')
    image = Path(build['windowsGuard']).read_bytes()
    digest = hashlib.sha256(image).hexdigest()
    if digest != build['windowsGuardSha256']:
        raise ValueError('Built Windows workload helper differs from its receipt')
    local = Path(config['windowsDirectory']).parent.parent
    folder = local/'Programs/BerryWorkloads'
    folder.mkdir(parents=True, exist_ok=True)
    target = folder/('job-'+digest+'.exe')
    if target.exists():
        if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
            raise ValueError('Existing installed Windows helper differs')
    else:
        temporary = folder/(str(uuid.uuid4())+'.exe')
        try:
            temporary.write_bytes(image)
            # Never overwrite an image that another evaluation may be running.
            os.link(temporary, target)
        except FileExistsError:
            if hashlib.sha256(target.read_bytes()).hexdigest() != digest: raise
        finally:
            temporary.unlink(missing_ok=True)
    windows_path = subprocess.check_output(['wslpath', '-w', str(target)], text=True).strip()
    receipt = {'protocol':'berry-workload-job/v1', 'hostExecutable':str(target), 'executable':windows_path,
               'sha256':digest, 'sourceSha256':hashes, 'cacheDirectory':str(windows_temp_directory(config)/'berry-evaluations')}
    path = Path(config['windowsDirectory'])/'windows-job.json'
    temporary = path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    try:
        temporary.write_text(json.dumps(receipt, indent=2)+'\n')
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return receipt


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--build', required=True)
    options = parser.parse_args()
    config = json.loads((Path.home()/'.config/berry/workloads.json').read_text())
    print(json.dumps(install(config, options.build), indent=2))
