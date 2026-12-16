#!/usr/bin/python3
"""Prepare a portable Gitea data directory and its ordinary-user service."""
import argparse
import configparser
import io
import json
import os
from pathlib import Path
import pwd
import re
import secrets
from urllib.parse import urlsplit

from common import HERE, command, digest, download, write_json, writer


def prepare(state, origin, port):
    url = urlsplit(origin)
    if (url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password
            or url.path not in ('', '/') or url.query or url.fragment
            or url.scheme == 'http' and url.hostname not in ('127.0.0.1', 'localhost', '::1')):
        raise ValueError('Use an HTTPS origin or loopback HTTP origin')
    if not 1 <= port <= 65535:
        raise ValueError('Invalid Gitea listen port')
    state = Path(state).resolve()
    origin = origin.rstrip('/')
    with writer(state):
        item = json.loads((HERE / 'inputs.json').read_text())['gitea']
        executable = state / 'tools' / item['sha256'] / 'gitea'
        executable.parent.mkdir(parents=True, exist_ok=True)
        if not executable.exists() or digest(executable) != item['sha256']:
            download(item, executable)
        executable.chmod(0o500)
        configuration = state / 'app.ini'
        config = configparser.ConfigParser(interpolation=None)
        config.optionxform = str
        if configuration.exists():
            # Gitea's INI has unsectioned application keys and rewrites this file
            # when it creates installation secrets. Keep its native spelling.
            config.read_string('[DEFAULT]\n' + configuration.read_text())
        # Installation owns placement; Gitea owns durable repository, Actions,
        # package and credential state, all beneath this one movable directory.
        sections = {
            'DEFAULT': {'APP_NAME': 'Berry', 'RUN_MODE': 'prod', 'RUN_USER': pwd.getpwuid(os.getuid()).pw_name},
            'server': {'PROTOCOL': 'http', 'HTTP_ADDR': '127.0.0.1', 'HTTP_PORT': str(port),
                       'ROOT_URL': origin + '/', 'DOMAIN': url.hostname, 'DISABLE_SSH': 'true', 'APP_DATA_PATH': str(state / 'data')},
            # SQLite has one writer. Queue short DB operations in the native
            # connection pool instead of racing runner heartbeats and logs.
            'database': {'DB_TYPE': 'sqlite3', 'PATH': str(state / 'data/gitea.db'), 'SQLITE_JOURNAL_MODE': 'WAL', 'MAX_OPEN_CONNS': '1'},
            'repository': {'ROOT': str(state / 'data/repositories'), 'DEFAULT_PRIVATE': 'private', 'FORCE_PRIVATE': 'true'},
            'service': {'DISABLE_REGISTRATION': 'true', 'REQUIRE_SIGNIN_VIEW': 'true'},
            'security': {'INSTALL_LOCK': 'true'},
            'actions': {'ENABLED': 'true', 'DEFAULT_ACTIONS_URL': 'https://github.com', 'WORKFLOW_DIRS': '.gitea/workflows',
                        'ARTIFACT_RETENTION_DAYS': '7', 'RUN_RETENTION_DAYS': '30'},
            'packages': {'ENABLED': 'true'},
            'log': {'MODE': 'console', 'LEVEL': 'Info', 'ENABLE_ACCESS_LOG': 'false'},
        }
        for section, values in sections.items():
            if section != 'DEFAULT' and not config.has_section(section):
                config.add_section(section)
            config[section].update(values)
        for section, key in [('security', 'SECRET_KEY'), ('security', 'INTERNAL_TOKEN')]:
            if not config.has_section(section):
                config.add_section(section)
            if not config.has_option(section, key):
                config[section][key] = secrets.token_urlsafe(48)
        contents = io.StringIO()
        config.write(contents)
        temporary = configuration.with_suffix('.tmp')
        temporary.write_text(contents.getvalue().removeprefix('[DEFAULT]\n'))
        temporary.chmod(0o600)
        temporary.replace(configuration)
        return {'origin': origin, 'state': str(state), 'executable': str(executable), 'configuration': str(configuration)}


def install(prepared):
    for key in ('state', 'executable', 'configuration'):
        if not re.fullmatch(r'[/A-Za-z0-9_.-]+', prepared[key]):
            raise ValueError('Unsupported service path')
    units = Path.home() / '.config/systemd/user'
    units.mkdir(parents=True, exist_ok=True)
    unit = f'''[Unit]
Description=Berry Gitea repositories, Actions and registry
After=network-online.target

[Service]
Type=simple
WorkingDirectory={prepared['state']}
ExecStart={prepared['executable']} --work-path {prepared['state']} --config {prepared['configuration']} web
Restart=on-failure
RestartSec=5
TimeoutStopSec=60
UMask=0077
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=default.target
'''
    (units / 'berry-gitea.service').write_text(unit)
    configuration = Path.home() / '.config/berry/gitea.json'
    configuration.parent.mkdir(parents=True, exist_ok=True)
    write_json(configuration, prepared)
    command(['systemctl', '--user', 'daemon-reload'])
    command(['systemctl', '--user', 'enable', 'berry-gitea.service'])
    command(['systemctl', '--user', 'restart', 'berry-gitea.service'])
    return {'service': 'berry-gitea.service', 'origin': prepared['origin'], 'state': prepared['state']}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--port', type=int, default=3000)
    parser.add_argument('--install', action='store_true')
    args = parser.parse_args()
    prepared = prepare(args.state, args.origin, args.port)
    result = install(prepared) if args.install else prepared
    print(json.dumps(result))
