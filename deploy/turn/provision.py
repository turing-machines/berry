"""Prepare the separate staging relay and refresh its borrowed certificate."""
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile


def run(*args, data=None):
    return subprocess.check_output(args, input=data, stderr=subprocess.PIPE, timeout=30)


def write(path, value, mode=0o400, uid=65534):
    temporary = path.with_name(path.name + ".next")
    with temporary.open("xb") as output:
        os.fchmod(output.fileno(), mode)
        os.fchown(output.fileno(), uid, uid)
        output.write(value)
        output.flush()
        os.fsync(output.fileno())
    temporary.replace(path)


def certificate(profile, directory):
    name = profile["tls_hostname"]
    if not re.fullmatch(r"[a-z0-9.-]+", name):
        raise ValueError("Invalid TLS hostname")
    source = Path(profile["certificate_directory"])
    cert, key = source / (name + ".crt"), source / (name + ".key")
    cert_bytes, key_bytes = cert.read_bytes(), key.read_bytes()
    # x509 -checkhost prints a mismatch but still exits zero on OpenSSL 3.0.
    # verify checks the hostname and complete public trust chain with a failing status.
    with tempfile.TemporaryDirectory(prefix="berry-turn-certificate-") as temporary:
        candidate = Path(temporary) / "chain.pem"
        candidate.write_bytes(cert_bytes)
        run("openssl", "verify", "-verify_hostname", name, "-untrusted", str(candidate), str(candidate))
    run("openssl", "x509", "-noout", "-checkend", "86400", data=cert_bytes)
    public = run("openssl", "x509", "-pubkey", "-noout", data=cert_bytes)
    if public != run("openssl", "pkey", "-pubout", data=key_bytes):
        raise ValueError("The certificate and key do not match")
    pairs = [(directory / "certificate.pem", cert_bytes), (directory / "key.pem", key_bytes)]
    changed = any(not target.exists() or target.read_bytes() != value for target, value in pairs)
    if changed:
        for target, value in pairs:
            write(target, value)
    return changed, hashlib.sha256(cert_bytes).hexdigest()


def main():
    if os.geteuid() != 0 or len(sys.argv) != 3 or sys.argv[1] not in ("prepare", "refresh-certificate"):
        raise ValueError("Usage as root: provision.py prepare|refresh-certificate PROFILE.json")
    profile = json.loads(Path(sys.argv[2]).read_text())
    address = str(ipaddress.IPv4Address(profile["public_ipv4"]))
    root = Path(profile["directory"])
    if root != Path("/opt/berry-turn-staging"):
        raise ValueError("This profile owns only /opt/berry-turn-staging")
    for name in ("listen_port", "tls_port", "relay_min", "relay_max"):
        if type(profile[name]) is not int or not 1024 < profile[name] < 65536:
            raise ValueError("Invalid unprivileged port")
    if not profile["relay_min"] <= profile["relay_max"] or profile["relay_max"] - profile["relay_min"] > 255:
        raise ValueError("Invalid bounded relay range")
    marker = root / "owner.json"
    encoded = (json.dumps(profile, sort_keys=True, indent=2) + "\n").encode()
    if marker.exists() and marker.read_bytes() != encoded:
        raise ValueError("Existing relay profile differs; review an explicit migration")
    if sys.argv[1] == "refresh-certificate" and not marker.exists():
        raise ValueError("Relay is not prepared")
    root.mkdir(mode=0o700, exist_ok=True)
    if root.is_symlink() or root.stat().st_uid != 0 or root.stat().st_mode & 0o077:
        raise ValueError("Relay directory must be root-owned and private")
    private = root / "private"
    created = not marker.exists()
    if created:
        if private.exists() or (root / "issuer.secret").exists():
            raise ValueError("Unowned relay custody already exists")
        # Refuse listener conflicts before writing custody or opening the firewall.
        for port, kinds in [(profile["listen_port"], [socket.SOCK_DGRAM, socket.SOCK_STREAM]),
                            (profile["tls_port"], [socket.SOCK_STREAM])]:
            for kind in kinds:
                with socket.socket(socket.AF_INET, kind) as probe:
                    probe.bind((address, port))
        private.mkdir(mode=0o700)
        os.chown(private, 65534, 65534)
        write(root / "issuer.secret", (secrets.token_hex(32) + "\n").encode(), 0o600, 0)
        write(marker, encoded, 0o600, 0)
    changed, cert_hash = certificate(profile, private)
    if sys.argv[1] == "refresh-certificate":
        receipt = root / "certificate-loaded.sha256"
        if changed or not receipt.exists() or receipt.read_text().strip() != cert_hash:
            container = run("docker", "compose", "-f", str(root / "compose.yaml"), "ps", "-q", "turn").decode().strip()
            if not re.fullmatch(r"[a-f0-9]{64}", container):
                raise ValueError("No unique running staging relay to reload")
            owner = json.loads(run("docker", "inspect", container))[0]
            labels = owner["Config"].get("Labels", {})
            if labels.get("com.docker.compose.project") != "berry-turn-staging" or labels.get("com.docker.compose.service") != "turn":
                raise ValueError("Refuse to signal another deployment's container")
            run("docker", "kill", "--signal=USR2", container)
            write(receipt, (cert_hash + "\n").encode(), 0o600, 0)
        print(json.dumps({"certificate_changed": changed, "certificate_sha256": cert_hash}))
        return
    issuer = (root / "issuer.secret").read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}", issuer):
        raise ValueError("Invalid retained issuer; never regenerate existing custody")
    lines = ["# Berry isolated staging relay", "listening-ip=" + address, "relay-ip=" + address,
             "listening-port=" + str(profile["listen_port"]), "tls-listening-port=" + str(profile["tls_port"]),
             "min-port=" + str(profile["relay_min"]), "max-port=" + str(profile["relay_max"]),
             "realm=berry-turn-staging", "fingerprint", "use-auth-secret", "static-auth-secret=" + issuer,
             # This pinned release supports TLS 1.2+; CLI and DTLS are opt-in.
             "cert=/run/berry-turn/certificate.pem", "pkey=/run/berry-turn/key.pem",
             "no-tcp-relay", "no-multicast-peers", "relay-threads=1",
             "user-quota=4", "total-quota=32", "max-bps=128000", "bps-capacity=2048000",
             "max-allocate-lifetime=600", "stale-nonce=600", "pidfile=/tmp/turn.pid", "log-file=stdout", "simple-log"]
    # Only IPv4 relay addresses are configured. Deny private peers in both families;
    # a blanket IPv6 interval also matches mapped IPv4 in this coturn build.
    for interval in ["0.0.0.0-0.255.255.255", "10.0.0.0-10.255.255.255", "100.64.0.0-100.127.255.255",
                     "127.0.0.0-127.255.255.255", "169.254.0.0-169.254.255.255", "172.16.0.0-172.31.255.255",
                     "192.0.0.0-192.0.0.255", "192.168.0.0-192.168.255.255", "198.18.0.0-198.19.255.255",
                     "224.0.0.0-255.255.255.255", "::1", "fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
                     "fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff"]:
        lines.append("denied-peer-ip=" + interval)
    rendered = ("\n".join(lines) + "\n").encode()
    config = private / "turn.conf"
    if config.exists() and config.read_bytes() != rendered:
        raise ValueError("Existing TURN configuration differs; refuse silent replacement")
    if not config.exists():
        write(config, rendered)
    for port, protocol in [(str(profile["listen_port"]), "udp"), (str(profile["listen_port"]), "tcp"),
                           (str(profile["tls_port"]), "tcp"), (str(profile["relay_min"]) + ":" + str(profile["relay_max"]), "udp")]:
        run("ufw", "allow", "proto", protocol, "to", address, "port", port, "comment", "Berry isolated staging TURN")
    print(json.dumps({"prepared": True, "directory": str(root), "certificate_sha256": cert_hash, "issuer_created": created}))


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        # Native diagnostics may contain custody; publish only the executable and status.
        raise SystemExit(f"{error.cmd[0]} exited with status {error.returncode}") from None
