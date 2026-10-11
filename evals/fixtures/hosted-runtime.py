"""Finite remote artifact witness. All mutable resources belong to one trial."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import time
import uuid


def witness(config, volume_program):
    if os.geteuid() != 0 or not re.fullmatch(r"sha256:[a-f0-9]{64}", config["image"]):
        raise ValueError("An administrator and an exact preloaded image are required")
    trial = str(uuid.UUID(config["trial"]))
    directory = Path("/var/lib/berry-evaluations") / trial
    directory.mkdir(mode=0o700, parents=True, exist_ok=False)
    report = {"trial": trial, "image": config["image"], "volumeProgram": hashlib.sha256(volume_program).hexdigest(),
              "directory": str(directory), "containers": [], "cleanup": [], "errors": []}
    credential = secrets.token_hex(32)
    environment = {**os.environ, "BERRY_SERVER_TOKEN": credential}
    containers = []

    def save():
        with (directory / "record.json").open("w") as output:
            json.dump(report, output)
            output.flush()
            os.fsync(output.fileno())

    def run(*args, data=None, timeout=45):
        result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env=environment, timeout=timeout)
        if result.returncode:
            # Arguments can contain fixture credentials; retain only bounded stderr.
            raise RuntimeError(result.stderr.decode(errors="replace")[-8192:])
        return result.stdout

    def volume(action):
        args = ["python3", "-", action, str(directory / "volume")]
        if action == "prepare":
            args += ["256", "1000", "1000"]
        return json.loads(run(*args, data=volume_program))

    def inspect(container):
        value = json.loads(run("docker", "inspect", container))[0]
        host = value["HostConfig"]
        return {"id": value["Id"], "image": value["Image"], "state": value["State"],
                "limits": {name: host.get(name) for name in ["Memory", "MemorySwap", "NanoCpus", "PidsLimit",
                           "ReadonlyRootfs", "NetworkMode", "Runtime", "RestartPolicy", "CapDrop", "SecurityOpt", "Tmpfs"]},
                "mounts": value["Mounts"]}

    def node(container, source, detached=False):
        args = ["docker", "exec"] + (["--detach"] if detached else [])
        return run(*args, container, "node", "--input-type=module", "-e", source)

    def stop(container):
        run("docker", "stop", "--time", "15", container, timeout=25)
        observed = inspect(container)
        if observed["state"]["Running"] or observed["state"]["Pid"] != 0:
            raise RuntimeError("Container stop was not confirmed")
        run("docker", "rm", container)
        containers.remove(container)
        report["cleanup"].append(observed)
        save()

    def start(sequence, workspace):
        name = "berry-eval-" + trial + "-" + str(sequence)
        container = run("docker", "create", "--name", name, "--label", "berry.evaluation=" + trial,
                        "--runtime", "runsc", "--network", "none", "--memory", "512m", "--memory-swap", "512m",
                        "--cpus", "1", "--pids-limit", "128", "--ulimit", "nproc=64:64", "--read-only",
                        "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=33554432", "--cap-drop", "ALL",
                        "--security-opt", "no-new-privileges", "--restart", "no", "--no-healthcheck",
                        "--log-driver", "local", "--log-opt", "max-size=1m", "--log-opt", "max-file=2",
                        "--mount", "type=bind,src=" + workspace + ",dst=/data", "--env", "BERRY_SERVER_TOKEN",
                        config["image"], "/data/state/machine.sqlite", "/data/probe/assembly.yaml", "/data/workspace").decode().strip()
        if not re.fullmatch(r"[a-f0-9]{64}", container):
            raise RuntimeError("Daemon did not return a complete container identity")
        containers.append(container)
        report["containers"].append(inspect(container))
        save()
        run("docker", "start", container)
        # Readiness GETs never repeat a machine invocation or create another process.
        source = """
const until = Date.now() + 30000;
for (;;) {
  try {
    const response = await fetch('http://127.0.0.1:8080/machine', {headers: {authorization: 'Bearer ' + process.env.BERRY_SERVER_TOKEN}, signal: AbortSignal.timeout(1000)});
    if (response.ok) {console.log(JSON.stringify(await response.json())); break}
  } catch {}
  if (Date.now() >= until) throw new Error('Machine readiness was not observed');
  await new Promise(resolve => setTimeout(resolve, 100));
}
"""
        try:
            report["ready" + str(sequence)] = json.loads(node(container, source))
        finally:
            report["logs" + str(sequence)] = run("docker", "logs", container).decode(errors="replace")[-32768:]
            save()
        return container

    def interrupted(_signal, _frame):
        raise RuntimeError("Finite host witness interrupted")

    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    signal.signal(signal.SIGALRM, interrupted)
    signal.alarm(240)
    try:
        info = json.loads(run("docker", "info", "--format", "{{json .}}"))
        if info["CgroupVersion"] != "2" or "runsc" not in info["Runtimes"] or not all(info.get(key) for key in ["MemoryLimit", "SwapLimit", "CpuCfsQuota", "PidsLimit"]):
            raise RuntimeError("Required sandbox or cgroup controls are unavailable")
        image = json.loads(run("docker", "image", "inspect", config["image"]))[0]
        if image["Id"] != config["image"] or image["Config"].get("Volumes") or image["Config"]["User"] != "1000:1000":
            raise RuntimeError("Published image ownership or writable volume contract differs")
        report["volume"] = volume("prepare")
        workspace = Path(report["volume"]["workspace"])
        for name in ["state", "workspace", "home"]:
            path = workspace / name
            path.mkdir(mode=0o700)
            os.chown(path, 1000, 1000)
        probe = workspace / "probe"
        (probe / "report").mkdir(parents=True)
        (probe / "assembly.yaml").write_text("capabilities: [word-count]\npackages: {test/hosted-report: {version: \"1\", source: ./report/package.yaml}}\nentry: test/hosted-report\npermissions: [word-count]\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n")
        (probe / "report/package.yaml").write_text('kind: agent\nname: test/hosted-report\nversion: "1"\ntitle: Hosted Report\ndescription: Count the supplied words.\nentry: count_report\n')
        (probe / "report/count_report.md").write_text("---\nname: count_report\ndescription: Count the supplied words through the ordinary granted Tool.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\ntools: [word-count]\n---\nexport default async function(input, tools) { return 'Words: ' + await tools['word-count'](input) }\n")
        first = start(1, str(workspace))
        report["execution"] = json.loads(node(first, """
const headers = {authorization: 'Bearer ' + process.env.BERRY_SERVER_TOKEN, 'content-type': 'application/json'};
const denied = await fetch('http://127.0.0.1:8080/machine');
if (denied.status !== 401) throw new Error('Machine accepted an unauthenticated client');
const response = await fetch('http://127.0.0.1:8080/executions', {method: 'POST', headers, body: JSON.stringify({requestId: 'hosted-artifact', input: 'one two three'})});
if (response.status !== 202) throw new Error('Machine invocation was not admitted: ' + response.status + ' ' + await response.text());
const accepted = await response.json(), until = Date.now() + 10000;
for (;;) {
  const view = await (await fetch('http://127.0.0.1:8080/executions/' + encodeURIComponent(accepted.executionId), {headers})).json();
  if (view.outcome) {console.log(JSON.stringify({accepted, view, unauthenticatedStatus: denied.status})); break}
  if (Date.now() >= until) throw new Error('Original execution did not finish');
  await new Promise(resolve => setTimeout(resolve, 50));
}
"""))
        report["storage"] = json.loads(node(first, """
import {openSync, writeSync, fsyncSync, closeSync, unlinkSync, existsSync} from 'node:fs';
let rootDenied = false;
try {closeSync(openSync('/opt/berry/forbidden', 'wx'))} catch(error) {rootDenied = ['EROFS', 'EACCES'].includes(error.code)}
const path = '/data/workspace/pressure', fd = openSync(path, 'wx'), block = Buffer.alloc(1048576, 37);
let bytes = 0, code = null;
try {while (bytes < 536870912) bytes += writeSync(fd, block); fsyncSync(fd)} catch(error) {code = error.code}
finally {closeSync(fd); unlinkSync(path)}
console.log(JSON.stringify({rootDenied, code, bytes, privateCloud: existsSync('/opt/berry/cloud/src')}));
"""))
        node(first, "import {writeFileSync} from 'node:fs'; setInterval(() => writeFileSync('/data/workspace/descendant', String(Date.now())), 50)", True)
        heartbeat = workspace / "workspace/descendant"
        until = time.monotonic() + 5
        while not heartbeat.exists() and time.monotonic() < until:
            time.sleep(0.05)
        before = heartbeat.read_text()
        time.sleep(0.2)
        if heartbeat.read_text() == before:
            raise RuntimeError("The isolated descendant never became active")
        stop(first)
        last = heartbeat.read_text()
        time.sleep(0.3)
        report["descendantStopped"] = heartbeat.read_text() == last
        report["released"] = volume("detach")
        report["reattached"] = volume("prepare")
        second = start(2, report["reattached"]["workspace"])
        execution = report["execution"]["accepted"]["executionId"]
        report["recovered"] = json.loads(node(second, """
const headers = {authorization: 'Bearer ' + process.env.BERRY_SERVER_TOKEN};
const view = await (await fetch('http://127.0.0.1:8080/executions/' + encodeURIComponent(EXECUTION), {headers})).json();
const history = await (await fetch('http://127.0.0.1:8080/bundles', {headers})).bytes();
console.log(JSON.stringify({view, history: Buffer.from(history).toString('base64')}));
""".replace("EXECUTION", json.dumps(execution))))
        save()
    except Exception as error:
        report["errors"].append(str(error))
    finally:
        signal.alarm(0)
        for container in list(containers):
            try:
                stop(container)
            except Exception as error:
                report["errors"].append("Stop remains unconfirmed: " + str(error))
        if not containers:
            try:
                report["finalRelease"] = volume("detach")
            except Exception as error:
                report["errors"].append("Storage release remains unconfirmed: " + str(error))
        save()
    return report
