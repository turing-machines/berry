#!/usr/bin/python3
"""Install the official local Collector and opt Codex into native timing export."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import tarfile
import tempfile
import time
import urllib.request

VERSION = '0.162.0'
ARCHIVE_SHA256 = 'fcc063749f730f8c21fe29f2d340ff174f5f1c5885bd3156fb6c985a3036fcc3'
EXECUTABLE_SHA256 = '2425bdf5f89042cd71f56cf5a66b41681d340cbe14c0b1899bcfe2a3a685a064'


def file_hash(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while block := stream.read(1024 * 1024): digest.update(block)
    return digest.hexdigest()


def install():
    if platform.system() != 'Linux' or platform.machine() != 'x86_64':
        raise RuntimeError('This local Collector installation is qualified for Linux x86_64 only')
    user_home = Path.home()
    directory = user_home / '.local/share/berry/development-time'
    configuration = user_home / '.config/berry/development-time'
    data = Path(os.environ.get('BERRY_DEVELOPMENT_TIME_ROOT', user_home / '.local/state/berry/development-time')) / 'otel'
    for path in [directory, configuration, data]: path.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory / 'install.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        executable = directory / ('otelcol-contrib-' + VERSION)
        if not executable.exists():
            with tempfile.TemporaryDirectory(prefix='berry-otel-') as temporary:
                archive = Path(temporary) / 'collector.tar.gz'
                url = ('https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download/v'
                       + VERSION + '/otelcol-contrib_' + VERSION + '_linux_amd64.tar.gz')
                with urllib.request.urlopen(url, timeout=60) as response, archive.open('wb') as target:
                    while block := response.read(1024 * 1024): target.write(block)
                if file_hash(archive) != ARCHIVE_SHA256:
                    raise RuntimeError('Official Collector archive integrity mismatch')
                with tarfile.open(archive) as contents:
                    member = contents.getmember('otelcol-contrib')
                    if not member.isfile(): raise RuntimeError('Collector executable is not a regular archive member')
                    stream = contents.extractfile(member)
                    if stream is None: raise RuntimeError('Collector executable is missing')
                    candidate = directory / 'collector.tmp'
                    with candidate.open('wb') as target:
                        while block := stream.read(1024 * 1024): target.write(block)
                    candidate.chmod(0o700)
                    candidate.replace(executable)
        if file_hash(executable) != EXECUTABLE_SHA256: raise RuntimeError('Installed Collector executable integrity mismatch')
        source = Path(__file__).with_name('development-time-collector.yaml')
        config = configuration / 'collector.yaml'
        previous_config = config.read_bytes() if config.exists() else None
        candidate_config = configuration / 'collector.candidate.yaml'
        candidate_config.write_bytes(source.read_bytes())
        environment = dict(os.environ, BERRY_DEVELOPMENT_TIME_DIRECTORY=str(data), INVOCATION_ID='validation')
        subprocess.run([str(executable), 'validate', '--config', str(candidate_config)], env=environment, check=True)
        candidate_config.replace(config)
        unit = user_home / '.config/systemd/user/berry-development-time.service'
        previous_unit = unit.read_bytes() if unit.exists() else None
        unit.parent.mkdir(parents=True, exist_ok=True)
        unit.write_text('[Unit]\nDescription=Berry development OpenTelemetry timing\nStartLimitIntervalSec=60\nStartLimitBurst=3\n'
                        '[Service]\nExecStart="' + str(executable) + '" --config "' + str(config) + '"\n'
                        'Environment="BERRY_DEVELOPMENT_TIME_DIRECTORY=' + str(data) + '"\n'
                        'Restart=on-failure\nRestartSec=3\nUMask=0077\nNoNewPrivileges=yes\n'
                        'CPUQuota=10%\nMemoryMax=256M\nTasksMax=64\n'
                        '[Install]\nWantedBy=default.target\n')
        subprocess.run(['systemctl', '--user', 'daemon-reload'], check=True)
        subprocess.run(['systemctl', '--user', 'enable', unit.name], check=True)
        changed = previous_config != config.read_bytes() or previous_unit != unit.read_bytes()
        subprocess.run(['systemctl', '--user', 'restart' if changed else 'start', unit.name], check=True)
        deadline = time.monotonic() + 20
        while True:
            try:
                with urllib.request.urlopen('http://127.0.0.1:13133/', timeout=1) as response:
                    if response.status == 200: break
            except OSError:
                if time.monotonic() >= deadline: raise RuntimeError('Local Collector did not become ready')
                time.sleep(.1)
        codex_config = Path(os.environ.get('CODEX_HOME', user_home / '.codex')) / 'config.toml'
        before = codex_config.read_bytes() if codex_config.exists() else b''
        addition = ('\n# Berry development timing: local OTLP, metadata only. Applies to new Codex processes.\n[otel]\n'
                        'log_user_prompt = false\n'
                        'exporter = { otlp-http = { endpoint = "http://127.0.0.1:4318/v1/logs", protocol = "json" } }\n'
                        'trace_exporter = { otlp-http = { endpoint = "http://127.0.0.1:4318/v1/traces", protocol = "json" } }\n')
        has_otel = re.search(r'^\s*(?:\[\s*[\"\x27]?otel[\"\x27]?(?:[.\]\s])|otel\s*=)', before.decode(), re.M)
        if has_otel and addition.encode() not in before:
            raise RuntimeError('An existing Codex OTel configuration is retained; merge its exporter explicitly')
        if not has_otel:
            if (codex_config.read_bytes() if codex_config.exists() else b'') != before:
                raise RuntimeError('Codex configuration changed during installation')
            backup = configuration / ('codex-config-' + str(time.time_ns()) + '.toml')
            backup.write_bytes(before); backup.chmod(0o600)
            codex_config.parent.mkdir(parents=True, exist_ok=True)
            candidate = codex_config.with_name('config.toml.berry-timing.tmp')
            candidate.write_bytes(before + addition.encode()); candidate.chmod(0o600)
            candidate.replace(codex_config)
        validation = subprocess.run(['codex', 'features', 'list'], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if validation.returncode:
            if not has_otel and codex_config.read_bytes() == before + addition.encode():
                candidate.write_bytes(before); candidate.replace(codex_config)
            raise RuntimeError('Codex configuration validation refused the export; the owned addition was rolled back')
        print(json.dumps({'collectorVersion': VERSION, 'archiveSha256': ARCHIVE_SHA256,
                          'executableSha256': file_hash(executable),
                          'service': unit.name, 'directory': str(data), 'nativeCodexActivation': 'new processes only',
                          'activeSessionsRestarted': False}))


if __name__ == '__main__': install()
