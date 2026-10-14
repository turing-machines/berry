"""Prepare pinned inputs in a new private directory for the native Mac recipe."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import runpy
import signal
import sys
import tarfile
import time
import urllib.request

from verify import checked


HERE = Path(__file__).resolve().parent
RECIPE = runpy.run_path(str(HERE / "build-macos.py"))
INPUTS = RECIPE["INPUTS"]


def download(url, destination, sha256=None, integrity=None):
    if not url.startswith("https://"):
        raise RuntimeError("Native input downloads require HTTPS")
    deadline = time.monotonic() + 300
    with urllib.request.urlopen(url, timeout=120) as response, destination.open("xb") as file:
        if not response.url.startswith("https://"):
            raise RuntimeError("Native input download redirected outside HTTPS")
        size = 0
        while chunk := response.read(1048576):
            if time.monotonic() >= deadline:
                raise RuntimeError("Native input download exceeded its deadline")
            size += len(chunk)
            if size > 67108864:
                raise RuntimeError("Native source archive exceeds its download bound")
            file.write(chunk)
    if sha256:
        checked(destination, sha256)
    if integrity and "sha512-" + base64.b64encode(hashlib.sha512(destination.read_bytes()).digest()).decode() != integrity:
        raise RuntimeError("Native archive does not match its npm integrity")


def extract(archive, destination):
    # These source archives contain one root and ordinary files/directories.
    # Refuse links and duplicate destinations before extracting any content.
    with tarfile.open(archive, "r:gz") as source:
        members = []
        paths = set()
        roots = set()
        size = 0
        for item in source:
            members.append(item)
            if len(members) > 100000:
                raise RuntimeError("Native source archive exceeds its entry bound")
            path = Path(item.name)
            if path.is_absolute() or ".." in path.parts or not path.parts or not (item.isfile() or item.isdir()):
                raise RuntimeError("Unexpected native source archive entry")
            roots.add(path.parts[0])
            relative = Path(*path.parts[1:])
            if relative == Path('.') and not item.isdir():
                raise RuntimeError("Native source archive root must be a directory")
            if relative in paths:
                raise RuntimeError("Duplicate native source archive entry")
            paths.add(relative)
            size += item.size
        if len(roots) != 1 or size > 1073741824:
            raise RuntimeError("Native source archive exceeds its extraction boundary")
        destination.mkdir(parents=True)
        for item in members:
            relative = Path(*Path(item.name).parts[1:])
            path = destination / relative
            if item.isdir():
                path.mkdir(parents=True, exist_ok=True)
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                with source.extractfile(item) as input_file, path.open("xb") as output_file:
                    while chunk := input_file.read(1048576):
                        output_file.write(chunk)
                path.chmod(0o755 if item.mode & 0o111 else 0o644)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prepared", type=Path)
    parser.add_argument("--jobs", type=int, default=4)
    options = parser.parse_args()
    RECIPE["native_architecture"]()
    if not 1 <= options.jobs <= 8:
        raise RuntimeError("Choose one to eight jobs within the workload guard")
    root = options.prepared.resolve()
    if root.is_relative_to(HERE.parents[2]) or HERE.is_relative_to(root):
        raise RuntimeError("Use a new private directory outside the live repository")
    root.mkdir(parents=True)
    logs = root / "macos-preparation-logs"
    logs.mkdir()
    env = dict(os.environ, DEPOT_TOOLS_UPDATE="0", PYTHONDONTWRITEBYTECODE="1",
               VPYTHON_BYPASS="manually managed python not supported by chrome operations")

    def cancel(signum, frame):
        raise KeyboardInterrupt("Native preparation cancelled")
    signal.signal(signal.SIGTERM, cancel)

    def run(command, log, cwd=root, timeout=600):
        with (logs / log).open("x") as file:
            RECIPE["run_owned"](command, cwd, env, file, timeout)

    archives = [
        ("addon-source.tar.gz", INPUTS["addon"]["url"].replace("https://github.com/", "https://codeload.github.com/") + "/tar.gz/" + INPUTS["addon"]["commit"], "addon", INPUTS["addon"]["archiveSha256"], None),
        ("node-headers.tar.gz", INPUTS["linux"]["nodeHeadersUrl"], "node-v24.21.0", INPUTS["linux"]["nodeHeadersSha256"], None),
        ("node-addon-api.tgz", "https://registry.npmjs.org/node-addon-api/-/node-addon-api-7.0.0.tgz", "addon-deps/node_modules/node-addon-api", None, INPUTS["linux"]["nodeAddonApiIntegrity"]),
    ]
    for name, url, directory, sha256, integrity in archives:
        download(url, root / name, sha256, integrity)
        extract(root / name, root / directory)
    download(INPUTS["roots"]["url"], root / "cacert.pem", INPUTS["roots"]["sha256"])
    run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--no-warn-script-location", "--target", root / "tools",
         "cmake==" + INPUTS["linux"]["cmake"], "ninja==1.11.1.4", "httplib2==0.13.1", "six==1.10.0"], "tools.log")
    env["PYTHONPATH"] = str(root / "tools")
    for directory, key in [("depot_tools", "depotTools"), ("webrtc/src", "webrtc")]:
        target = root / directory
        target.mkdir(parents=True)
        run(["git", "init"], directory.replace("/", "-") + "-init.log", target)
        run(["git", "remote", "add", "origin", INPUTS[key]["url"]], directory.replace("/", "-") + "-remote.log", target)
        run(["git", "fetch", "--depth=1", "origin", INPUTS[key]["commit"]], directory.replace("/", "-") + "-fetch.log", target)
        run(["git", "checkout", "--detach", "FETCH_HEAD"], directory.replace("/", "-") + "-checkout.log", target)
    env["PATH"] = str(root / "depot_tools") + os.pathsep + env.get("PATH", "")
    gclient = [sys.executable, root / "depot_tools/gclient.py"]
    run([*gclient, "config", "--unmanaged", "--spec", "solutions=" + repr([{"name": "src", "url": INPUTS["webrtc"]["url"]}])], "gclient-config.log", root / "webrtc")
    run([*gclient, "sync", "--shallow", "--no-history", "--nohooks", "-r", "src@" + INPUTS["webrtc"]["commit"], "-j", str(options.jobs)],
        "gclient-sync.log", root / "webrtc", 3600)
    src = root / "webrtc/src"
    checked(HERE / "macos/audio-sdk.patch", INPUTS["macos"]["audioSdkPatchSha256"])
    run(["git", "apply", "--check", HERE / "macos/audio-sdk.patch"], "audio-sdk-check.log", src)
    run(["git", "apply", HERE / "macos/audio-sdk.patch"], "audio-sdk-apply.log", src)
    run([sys.executable, "tools/clang/scripts/update.py"], "clang.log", src)
    run([sys.executable, "lastchange.py", "-o", "LASTCHANGE"], "lastchange.log", src / "build/util")
    cmake = root / "tools/cmake/data/bin/cmake"
    ninja = root / "tools/bin/ninja"
    run([sys.executable, HERE / "build-macos.py", root, "--cmake", cmake, "--ninja", ninja,
         "--capture-inputs", root / "macos-inputs.json"], "capture.log", timeout=600)
    print(json.dumps({"prepared": str(root), "inputs": str(root / "macos-inputs.json"), "cmake": str(cmake), "ninja": str(ninja)}))


if __name__ == "__main__":
    main()
