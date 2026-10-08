"""Read-only staging relay health for systemd and a future CI monitor."""
import hashlib
import json
import socket
import ssl
import subprocess
import time
from pathlib import Path


def run(*args):
    return subprocess.check_output(args, stderr=subprocess.PIPE, timeout=15).decode().strip()


def main():
    profile = json.loads(Path('/opt/berry-turn-staging/staging.json').read_text())
    container = 'berry-turn-staging-turn-1'
    state = json.loads(run('docker', 'inspect', '--format', '{{json .State}}', container))
    labels = json.loads(run('docker', 'inspect', '--format', '{{json .Config.Labels}}', container))
    if labels.get('com.docker.compose.project') != 'berry-turn-staging' or labels.get('com.docker.compose.service') != 'turn':
        raise ValueError('Unexpected relay owner')
    refresh = dict(line.split('=', 1) for line in run('systemctl', 'show', 'berry-turn-certificate.service',
                   '-p', 'Result', '-p', 'ExecMainStatus').splitlines())
    timer = run('systemctl', 'is-active', 'berry-turn-certificate.timer')
    # Observe the completed refresh, including an operator's explicit run.
    # systemctl renders monotonic durations as human-readable spans; D-Bus
    # preserves the integer microseconds required for the age comparison.
    kind, value = run('busctl', 'get-property', 'org.freedesktop.systemd1',
                      '/org/freedesktop/systemd1/unit/berry_2dturn_2dcertificate_2eservice',
                      'org.freedesktop.systemd1.Service', 'ExecMainExitTimestampMonotonic').split()
    if kind != 't':
        raise ValueError('Unexpected certificate timer timestamp type')
    triggered = int(value)
    refresh_age = time.monotonic() - triggered / 1000000 if triggered else None
    context = ssl.create_default_context()
    expected_pem = Path('/opt/berry-turn-staging/private/certificate.pem').read_text().split('-----END CERTIFICATE-----', 1)[0] + '-----END CERTIFICATE-----'
    expected_leaf = hashlib.sha256(ssl.PEM_cert_to_DER_cert(expected_pem)).hexdigest()
    with socket.create_connection((profile['public_ipv4'], profile['tls_port']), timeout=5) as raw:
        with context.wrap_socket(raw, server_hostname=profile['tls_hostname']) as connection:
            certificate = connection.getpeercert()
            served_leaf = hashlib.sha256(connection.getpeercert(binary_form=True)).hexdigest()
            remaining = ssl.cert_time_to_seconds(certificate['notAfter']) - time.time()
            protocol = connection.version()
    memory, pids = run('docker', 'stats', '--no-stream', '--format', '{{.MemPerc}} {{.PIDs}}', container).split()
    memory = float(memory.removesuffix('%'))
    healthy = state.get('Running') is True and state.get('Health', {}).get('Status') == 'healthy' and not state.get('OOMKilled')
    healthy &= refresh.get('Result') == 'success' and refresh.get('ExecMainStatus') == '0' and timer == 'active'
    healthy &= refresh_age is not None and 0 <= refresh_age < 4500
    healthy &= served_leaf == expected_leaf and remaining > 7 * 86400 and memory < 85 and int(pids) < 58
    print(json.dumps({'healthy': bool(healthy), 'listener': state.get('Health', {}).get('Status'),
                      'tls_protocol': protocol, 'certificate_days_remaining': round(remaining / 86400, 2),
                      'served_certificate_matches': served_leaf == expected_leaf,
                      'certificate_refresh_age_seconds': round(refresh_age) if refresh_age is not None else None,
                      'memory_percent': memory, 'pids': int(pids),
                      'scope': 'Listener, public TLS identity, certificate refresh and container pressure; not authenticated media acceptance'}))
    return 0 if healthy else 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, subprocess.SubprocessError, ssl.SSLError) as error:
        # Do not copy native command output or service configuration into logs.
        print(json.dumps({'healthy': False, 'error': type(error).__name__}))
        raise SystemExit(1) from None
