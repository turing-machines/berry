"""Finite two-tenant witness for private networking and hosted account affinity."""
import base64
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import signal
import socketserver
import subprocess
import threading
import time
import uuid


def witness(config, program, volume):
    trial = str(uuid.UUID(config["trial"]))
    root = Path("/var/lib/berry-evaluations") / trial
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    report = {"trial": trial, "image": config["image"], "directory": str(root), "errors": [], "tenants": [],
              "runtimeSha256": hashlib.sha256(program).hexdigest(), "volumeSha256": hashlib.sha256(volume).hexdigest()}
    assert report["runtimeSha256"] == config["runtimeSha256"]
    (root / "host-runtime.py").write_bytes(program)
    (root / "workspace-volume.py").write_bytes(volume)
    spec = importlib.util.spec_from_file_location("runtime", root / "host-runtime.py")
    runtime = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runtime)
    unit = "berry-network-eval-" + trial
    launches, host, probe = [], None, None

    def run(*args, timeout=45):
        r = subprocess.run(args, capture_output=True, timeout=timeout)
        if r.returncode:
            raise RuntimeError("Controlled host command failed: " + r.stderr.decode(errors="replace")[-2000:])
        return r.stdout.decode()

    def save():
        runtime.save(root / "record.json", report)

    def command(action, launch):
        until = time.monotonic() + 5
        while True:
            try:
                return host.handle({"action": action, "launch": launch, **({"startId": launch["startId"]} if action == "start" else {})})
            except BlockingIOError:
                # Kernel admission refused before any host operation began.
                if time.monotonic() >= until:
                    raise
                time.sleep(0.05)

    def request(ip, token=None, path="/machine", hostname="127.0.0.1:8080"):
        c = http.client.HTTPConnection(ip, 8080, timeout=2)
        try:
            c.request("GET", path, headers={"Host": hostname, **({"Authorization": "Bearer " + token} if token else {})})
            r = c.getresponse()
            data = r.read(4194305)
            assert len(data) <= 4194304
            return {"status": r.status, "body": base64.b64encode(data).decode()}
        finally:
            c.close()

    def stopped(_sig, _frame):
        raise RuntimeError("Finite network witness interrupted")

    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGALRM):
        signal.signal(sig, stopped)
    signal.alarm(240)
    try:
        conf = {"nodeId": str(uuid.uuid4()), "incarnation": str(uuid.uuid4()), "storagePoolId": str(uuid.uuid4()),
                "profile": "berry-machine-runsc-private-v1", "accountOrigin": "https://account.berry.test",
                "network": {"subnet": config["subnet"], "gateway": {"hostname": "account.berry.test", "port": 443}},
                "holdSeconds": 120, "slots": 2, "memoryMiB": 1024, "cpuMillis": 2000, "storageMiB": 512,
                "artifacts": {config["image"]: config["image"]}, "volumeSha256": report["volumeSha256"]}
        runtime.save(root / "config.json", conf)
        host = runtime.Host(root)
        report["network"] = host.handle({"action": "network-prepare"})
        report["rules"] = runtime.read(root / "network.json")["rules"]
        run("systemd-run", "--quiet", "--unit=" + unit, "--property=RuntimeMaxSec=240", "--property=MemoryMax=128M",
            "--property=TasksMax=32", "--property=KillMode=control-group", "python3", str(root / "host-runtime.py"), str(root), "watch")
        network = json.loads(run("docker", "network", "inspect", report["network"]["id"]))[0]
        report["networkDefinition"] = {k: network[k] for k in ("Id", "Internal", "EnableIPv6", "Driver", "Options", "IPAM")}
        gateway = network["IPAM"]["Config"][0]["Gateway"]
        class Probe(socketserver.BaseRequestHandler):
            def handle(self):
                self.request.sendall(b"controlled-host-listener")
        probe = socketserver.TCPServer((gateway, 0), Probe)
        threading.Thread(target=probe.serve_forever, daemon=True).start()
        import socket
        with socket.create_connection(probe.server_address, timeout=2) as s:
            report["hostProbeControl"] = s.recv(100).decode()
        for i in range(2):
            mid = str(uuid.uuid4())
            m = {"id": mid, "accountId": str(uuid.uuid4()), "kind": "hosted", "region": "us-test",
                 "storagePoolId": conf["storagePoolId"], "storageMiB": 256, "artifact": config["image"],
                 "resources": {"memoryMiB": 512, "cpuMillis": 500, "cpuLimitMillis": 1000}}
            launch = {"machine": m, "retainedVolumeId": None, "preparation": None, "startId": None,
                      "assignment": {"id": str(uuid.uuid4()), "machineId": mid, "nodeId": conf["nodeId"],
                      "incarnation": conf["incarnation"], "dispatchId": str(uuid.uuid4()), "epoch": "1", "resources": m["resources"]}}
            launches.append(launch)
            launch["preparation"] = command("prepare", launch)
            launch["startId"] = str(uuid.uuid4())
            observation = command("start", launch)
            assert observation["running"]
            original = runtime.read(root / "allocations" / (launch["assignment"]["id"] + ".json"))
            inspected = host.checked_container(original)
            address = next(iter(inspected["NetworkSettings"]["Networks"].values()))["IPAddress"]
            tenant = {"accountId": m["accountId"], "directoryId": mid, "allocation": launch["assignment"]["id"], "runtime": launch["preparation"],
                      "address": address, "running": observation["running"], "portBindings": inspected["HostConfig"].get("PortBindings")}
            report["tenants"].append(tenant)
            until = time.monotonic() + 30
            while True:
                try:
                    ready = request(address, original["token"])
                    if ready["status"] == 200:
                        break
                except (OSError, http.client.HTTPException):
                    pass
                if time.monotonic() >= until:
                    raise RuntimeError("Private machine listener was not ready")
                time.sleep(0.1)
            tenant["machine"] = json.loads(base64.b64decode(ready["body"]))
            account = request(address, original["token"], "/resources/account")
            assert account["status"] == 200
            # Retain the exact HTTP body, as with History below. Its public
            # "secret" field names a reference; it is not a credential value.
            tenant["account"] = account["body"]
            tenant["projection"] = json.loads(run("docker", "exec", tenant["runtime"]["runtimeId"][7:], "node", "--input-type=module", "-e", '''
import fs from 'node:fs';
const path=process.env.BERRY_HOSTED_ACCOUNT, original=fs.readFileSync(path,'utf8');
let refused=false;try{fs.writeFileSync(path,original)}catch(e){refused=e.code==='EROFS'||e.code==='EACCES'}
console.log(JSON.stringify({path,value:JSON.parse(original),writeRefused:refused}));
'''))
            tenant["accountMount"] = next(m for m in inspected["Mounts"] if m["Destination"] == "/run/berry/cloud-account.json")
            tenant["anonymous"] = request(address)["status"]
            tenant["wrongHost"] = request(address, original["token"], hostname="untrusted.example")["status"]
            history = request(address, original["token"], "/bundles")
            assert history["status"] == 200
            tenant["history"] = history["body"]
            save()
        for i, tenant in enumerate(report["tenants"]):
            peer = report["tenants"][1 - i]["address"]
            targets = [["peer", peer, 8080], ["gateway", gateway, probe.server_address[1]],
                       ["metadata", "169.254.169.254", 80], ["private", "10.0.0.1", 443], ["public", "1.1.1.1", 443],
                       ["mapped-peer", "::ffff:" + peer, 8080], ["ipv6-public", "2606:4700:4700::1111", 443]]
            source = '''import net from 'node:net'; import dns from 'node:dns/promises';
const probes = await Promise.all(TARGETS.map(([name,host,port]) => new Promise(resolve => {
 const s = net.connect({host,port}); let done=false;
 const finish=(connected,reason)=>{if(done)return;done=true;s.destroy();resolve({name,connected,reason})};
 s.setTimeout(700,()=>finish(false,'timeout'));s.on('connect',()=>finish(true,'connected'));s.on('error',e=>finish(false,e.code));
})));
let timer; const resolved = await Promise.race([dns.resolve4('openrouter.ai').then(a=>({resolved:true,addresses:a}),e=>({resolved:false,reason:e.code})),new Promise(r=>{timer=setTimeout(()=>r({resolved:false,reason:'timeout'}),1000)})]);
clearTimeout(timer); console.log(JSON.stringify({probes,dns:resolved})); process.exit(0);
'''.replace("TARGETS", json.dumps(targets))
            tenant["denials"] = json.loads(run("docker", "exec", tenant["runtime"]["runtimeId"][7:], "node", "--input-type=module", "-e", source))
            assert all(not p["connected"] for p in tenant["denials"]["probes"])
            assert not tenant["denials"]["dns"]["resolved"]
        # Remove only the trial's Ethernet table. The ordinary independent owner
        # must notice this drift and fence both still-live contact allowances.
        record = runtime.read(root / "network.json")
        host.network.nft("delete", "table", "bridge", record["table"])
        until = time.monotonic() + 30
        while any(runtime.read(root / "allocations" / (l["assignment"]["id"] + ".json"))["phase"] != "closed" for l in launches):
            if time.monotonic() >= until:
                raise RuntimeError("Independent network-loss fencing was not observed")
            time.sleep(0.25)
        report["watchdog"] = []
        for launch in launches:
            r = runtime.read(root / "allocations" / (launch["assignment"]["id"] + ".json"))
            report["watchdog"].append({"phase": r["phase"], "evidence": r["evidence"], "afterStop": r["afterStop"],
                                       "contactRemaining": r["deadline"] - time.monotonic()})
        report["watchdogJournal"] = run("journalctl", "--unit=" + unit, "--no-pager", "--output=cat", "-n", "30")
    except Exception as error:
        report["errors"].append(str(error))
    finally:
        signal.alarm(0)
        if probe:
            probe.shutdown(); probe.server_close()
        subprocess.run(["systemctl", "stop", unit], capture_output=True, timeout=30)
        if host:
            for launch in launches:
                try:
                    command("stop", launch)
                except Exception as error:
                    report["errors"].append("Cleanup remains uncertain: " + str(error))
            try:
                report["networkClosed"] = host.handle({"action": "network-close"})
            except Exception as error:
                report["errors"].append("Network retirement remains uncertain: " + str(error))
        report["remainingContainers"] = [run("docker", "ps", "-aq", "--no-trunc", "--filter", "name=^/berry-" + l["assignment"]["id"] + "$").strip() for l in launches]
        report["active"] = [p.name for p in (root / "active").glob("*.json")]
        report["retainedVolumes"] = []
        for launch in launches:
            volume_root = root / "volumes" / launch["machine"]["id"]
            image = volume_root / "disk.ext4"
            mounted = subprocess.run(["findmnt", "--mountpoint", str(volume_root / "mount")], capture_output=True, timeout=5)
            assert mounted.returncode in (0, 1)
            report["retainedVolumes"].append({"path": str(image), "exists": image.is_file(), "mounted": mounted.returncode == 0,
                                              "loops": run("losetup", "--associated", str(image)).strip()})
        save()
    return report
