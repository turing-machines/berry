"""Capture native Mac inputs or build an unqualified candidate from that capture."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import stat
import subprocess
import sys

from verify import archive_matches, checked, digest


HERE = Path(__file__).resolve().parent
INPUTS = json.loads((HERE / "inputs.json").read_text())
TARGETS = ["webrtc", "libjingle_peerconnection", "builtin_video_encoder_factory", "builtin_video_decoder_factory", "rtc_internal_video_codecs", "libc++"]


def output(command, cwd=None, env=None):
    return subprocess.check_output(command, cwd=cwd, env=env, text=True, timeout=120).strip()


def gn_string(value):
    # GN is not JSON: '$' expands variables and its byte escapes preserve UTF-8
    # without depending on the host command-line locale accepting non-ASCII.
    return '"' + ''.join('\\' + chr(byte) if chr(byte) in ['\\', '"', '$'] else
                         f'$0x{byte:02X}' if byte < 32 or byte > 126 else chr(byte)
                         for byte in value.encode('utf-8')) + '"'


def run_owned(command, cwd, env, file, timeout):
    child = subprocess.Popen(command, cwd=cwd, env=env, stdout=file, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        status = child.wait(timeout=timeout)
        if status:
            raise subprocess.CalledProcessError(status, command)
    except BaseException:
        file.flush()
        with Path(file.name).open("rb") as log:
            log.seek(0, 2)
            log.seek(max(0, log.tell() - 8192))
            sys.stderr.write(log.read().decode("utf-8", errors="replace"))
        raise
    finally:
        # Compilation owns its whole process group, including any descendants
        # left by a failed Ninja task. Never address unrelated host processes.
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait(timeout=10)


def native_architecture():
    arch = {"arm64": "arm64", "x86_64": "x64"}.get(platform.machine())
    if platform.system() != "Darwin" or arch is None:
        raise RuntimeError("This candidate requires a native macOS arm64 or x64 host")
    translated = subprocess.run(["/usr/sbin/sysctl", "-in", "sysctl.proc_translated"],
                                capture_output=True, text=True, timeout=10)
    if translated.returncode not in [0, 1] or translated.stdout.strip() not in ["", "0"]:
        raise RuntimeError("Run the recipe with a native interpreter, outside Rosetta")
    return arch


def inventory(directory):
    directory = directory.resolve(strict=True)
    rows = []
    for path in sorted(directory.rglob("*")):
        if len(rows) >= 300000:
            raise RuntimeError("Native SDK/tool inventory exceeds its entry bound")
        relative = path.relative_to(directory).as_posix()
        mode = path.lstat().st_mode
        if stat.S_ISLNK(mode):
            if not path.resolve(strict=True).is_relative_to(directory):
                raise RuntimeError(f"Native SDK/tool link leaves its captured tree: {relative}")
            rows.append({"path": relative, "link": str(path.readlink())})
        elif stat.S_ISREG(mode):
            rows.append({"path": relative, "mode": stat.S_IMODE(mode), "sha256": digest(path)})
        elif not stat.S_ISDIR(mode):
            raise RuntimeError(f"Unexpected native SDK/tool entry: {relative}")
    return {"sha256": hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest(), "entries": len(rows)}


def clean_checkout(path, patched_src=None):
    command = ["git", "diff", "--exit-code", "HEAD", "--", "."]
    if patched_src is not None:
        validate_patched_sources(patched_src)
        if path == patched_src:
            command.append(":(exclude)rtc_base/ssl_roots.h")
        command.extend(":(exclude)" + (patched_src / name).relative_to(path).as_posix()
                       for name in INPUTS["macos"]["sdkFiles"] if (patched_src / name).is_relative_to(path))
    subprocess.run(command, cwd=path, check=True, timeout=120, stdout=subprocess.DEVNULL)
    untracked = output(["git", "ls-files", "--others", "--exclude-standard", "-z"], cwd=path)
    if any(Path(name).suffix in [".cc", ".hh", ".h", ".cpp", ".mm", ".m", ".gn", ".gni"] for name in untracked.split("\0") if name):
        raise RuntimeError("Additional native source is not part of the pinned checkout")


def validate_patched_sources(src):
    checked(HERE / "macos/sdk.patch", INPUTS["macos"]["sdkPatchSha256"])
    for name, sha256 in INPUTS["macos"]["sdkFiles"].items():
        checked(src / name, sha256)


def capture(root, cmake, ninja, arch):
    src = root / "webrtc/src"
    checked(root / "addon-source.tar.gz", INPUTS["addon"]["archiveSha256"])
    checked(root / "node-headers.tar.gz", INPUTS["linux"]["nodeHeadersSha256"])
    checked(root / "cacert.pem", INPUTS["roots"]["sha256"])
    integrity = "sha512-" + base64.b64encode(hashlib.sha512((root / "node-addon-api.tgz").read_bytes()).digest()).decode()
    if integrity != INPUTS["linux"]["nodeAddonApiIntegrity"]:
        raise RuntimeError("Node addon API archive changed")
    for archive, directory in [("addon-source.tar.gz", "addon"), ("node-headers.tar.gz", "node-v24.21.0"),
                               ("node-addon-api.tgz", "addon-deps/node_modules/node-addon-api")]:
        archive_matches(root / archive, root / directory)
    for path, commit in [(src, INPUTS["webrtc"]["commit"]), (root / "depot_tools", INPUTS["depotTools"]["commit"])]:
        if output(["git", "rev-parse", "HEAD"], cwd=path) != commit:
            raise RuntimeError("Source checkout does not match its pinned commit")
        clean_checkout(path, patched_src=src if path == src else None)
    developer = Path(os.environ.get("DEVELOPER_DIR") or output(["/usr/bin/xcode-select", "-print-path"])).resolve(strict=True)
    env = {name: os.environ[name] for name in ["HOME", "TMPDIR", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE"] if name in os.environ}
    env.update(DEVELOPER_DIR=str(developer), DEPOT_TOOLS_UPDATE="0",
               PYTHONPATH=str(root / "tools"), PYTHONDONTWRITEBYTECODE="1",
               VPYTHON_BYPASS="manually managed python not supported by chrome operations",
               PATH=str(root / "depot_tools") + os.pathsep + os.environ.get("PATH", ""))
    sdk = Path(output(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"], env=env)).resolve(strict=True)
    xcode = output(["/usr/bin/xcodebuild", "-version"], env=env)
    compiler = Path(output(["/usr/bin/xcrun", "--find", "clang"], env=env)).resolve(strict=True)
    compiler_tree = compiler.parent.parent.parent
    if not compiler_tree.is_relative_to(developer / "Toolchains"):
        raise RuntimeError("Use the compiler from the selected Xcode toolchain")
    gn = src / "buildtools/mac/gn"
    node = Path(shutil.which("node", path=env["PATH"]) or "").resolve(strict=True)
    node_version = output([node, "-p", "process.platform + '/' + process.arch + ' ' + process.versions.node"], env=env)
    if node_version != "darwin/" + arch + " 24.21.0":
        raise RuntimeError("Use native Node 24.21.0 for this prepared candidate")
    versions = {"cmake": output([cmake, "--version"]).splitlines()[0], "ninja": output([ninja, "--version"])}
    if versions != {"cmake": "cmake version " + INPUTS["linux"]["cmake"], "ninja": INPUTS["linux"]["ninja"]}:
        raise RuntimeError("Use the explicit pinned CMake and Ninja versions")
    revisions = output([sys.executable, root / "depot_tools/gclient.py", "revinfo", "-a"], cwd=root / "webrtc", env=env) + "\n"
    for line in revisions.splitlines():
        path = root / "webrtc" / line.split(": ", 1)[0]
        if path != src and (path / ".git").exists():
            patched = any((src / name).is_relative_to(path) for name in INPUTS["macos"]["sdkFiles"])
            clean_checkout(path, patched_src=src if patched else None)
    tools = {name: {"path": str(path), "sha256": digest(path)} for name, path in
             [("cmake", cmake), ("ninja", ninja), ("clang", compiler), ("clang++", compiler.parent / "clang++"),
              ("gn", gn), ("node", node), ("python", Path(sys.executable).resolve()),
              ("linker", Path(output(["/usr/bin/xcrun", "--find", "ld"], env=env)).resolve(strict=True))]}
    result = {"format": "berry-webrtc-macos-inputs-1", "prepared": str(root), "arch": arch, "sources": INPUTS,
              "tools": tools, "versions": versions, "clangVersion": output([compiler, "--version"], env=env),
              "pythonVersion": platform.python_version(), "nodeVersion": node_version,
              "developerDirectory": str(developer), "xcode": xcode, "sdk": {"path": str(sdk),
              "version": output(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"], env=env),
              "build": output(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-build-version"], env=env),
              "inventory": inventory(sdk)}, "compilerInventory": inventory(compiler_tree),
              "preparationToolsInventory": inventory(root / "tools") if (root / "tools").is_dir() else None,
              "dependencyRevisions": revisions, "deploymentTarget": "13.5",
              "compilerProfile": "Selected Xcode Clang for the same captured macOS SDK",
              "cxxRuntime": "Pinned Chromium libc++/libc++abi, namespace Cr, ABI 2", "acceptedForRuntime": False}
    return result, env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prepared", type=Path)
    parser.add_argument("--cmake", type=Path, required=True)
    parser.add_argument("--ninja", type=Path, required=True)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--capture-inputs", type=Path)
    choice.add_argument("--inputs", type=Path)
    parser.add_argument("--jobs", type=int, default=4)
    options = parser.parse_args()
    if not 1 <= options.jobs <= 8:
        raise RuntimeError("Choose one to eight compilation jobs within the workload guard")
    arch = native_architecture()
    root = options.prepared.resolve(strict=True)
    if root.is_relative_to(HERE.parents[2]) or HERE.is_relative_to(root):
        raise RuntimeError("Use a separate prepared input directory, outside the live repository")
    inputs, env = capture(root, options.cmake.resolve(strict=True), options.ninja.resolve(strict=True), arch)
    if options.capture_inputs:
        with options.capture_inputs.open("x") as file:
            file.write(json.dumps(inputs, indent=2) + "\n")
        print("Captured native inputs; no candidate was built or admitted")
        return
    if json.loads(options.inputs.read_text()) != inputs:
        raise RuntimeError("Native inputs changed after capture; retain the failed attempt and make a new capture")
    src = root / "webrtc/src"
    tools = inputs["tools"]
    # M106's warning policy predates Xcode's newer sequence-checker analysis.
    # Retain those warnings in the exact build log without changing native code.
    gn_args = 'is_debug=false target_os="mac" target_cpu=' + gn_string(arch) + ' rtc_build_examples=false rtc_include_tests=false rtc_build_tools=false rtc_enable_protobuf=false use_custom_libcxx=true use_lld=false clang_use_chrome_plugins=false treat_warnings_as_errors=false mac_deployment_target="13.5" mac_min_system_version="13.5" mac_sdk_path=' + gn_string(inputs["sdk"]["path"]) + ' clang_base_path=' + gn_string(str(Path(tools["clang"]["path"]).parent.parent))
    logs = root / "macos-build-logs"
    logs.mkdir(exist_ok=True)
    def cancel(signum, frame):
        raise KeyboardInterrupt("Native build cancelled")
    signal.signal(signal.SIGTERM, cancel)
    def run(command, cwd, log, timeout=7200):
        with (logs / log).open("x") as file:
            run_owned(command, cwd, env, file, timeout)
    run([tools["clang++"]["path"], "-fsyntax-only", "-std=c++17", "-fobjc-arc", "-fno-rtti", "-fno-exceptions",
         "-arch", "arm64" if arch == "arm64" else "x86_64", "-mmacosx-version-min=13.5",
         "-isysroot", inputs["sdk"]["path"], "-nostdinc++", "-D_LIBCPP_ABI_NAMESPACE=Cr", "-D_LIBCPP_ABI_VERSION=2",
         "-isystem", src / "buildtools/third_party/libc++/trunk/include",
         "-isystem", src / "buildtools/third_party/libc++abi/trunk/include",
         "-I", src / "buildtools/third_party/libc++", HERE / "macos/toolchain-probe.mm"], root, "sdk-preflight.log", 120)
    run([tools["node"]["path"], HERE / "roots.ts", root / "cacert.pem", src / "rtc_base/ssl_roots.h"], root, "roots.log", 120)
    run([tools["gn"]["path"], "gen", "out/berry-macos-tls", "--args=" + gn_args, "--fail-on-unused-args"], src, "gn.log", 300)
    run([tools["ninja"]["path"], "-C", "out/berry-macos-tls", "-j", str(options.jobs), *TARGETS], src, "webrtc-build.log")
    out = root / "addon-out"
    run([tools["cmake"]["path"], "-S", HERE / "macos", "-B", out, "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release",
         "-DCMAKE_MAKE_PROGRAM=" + tools["ninja"]["path"], "-DCMAKE_C_COMPILER=" + tools["clang"]["path"],
         "-DCMAKE_CXX_COMPILER=" + tools["clang++"]["path"], "-DCMAKE_OSX_SYSROOT=" + inputs["sdk"]["path"],
         "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.5", "-DCMAKE_OSX_ARCHITECTURES=" + ("arm64" if arch == "arm64" else "x86_64"),
         "-DADDON_SOURCE=" + str(root / "addon"), "-DWEBRTC_SOURCE=" + str(src),
         "-DWEBRTC_BUILD=" + str(src / "out/berry-macos-tls"), "-DNODE_HEADERS=" + str(root / "node-v24.21.0/include/node"),
         "-DNODE_ADDON_API=" + str(root / "addon-deps/node_modules")], root, "addon-configure.log", 300)
    run([tools["ninja"]["path"], "-C", out, "-j", str(options.jobs)], root, "addon-build.log")
    run([sys.executable, src / "tools_webrtc/libs/generate_licenses.py", "--target", "//:webrtc", root, "out/berry-macos-tls"], src, "licenses.log", 300)
    licenses = (root / "LICENSE.md").read_text()
    for name, path in [("Node WebRTC addon", root / "addon/LICENSE.md"),
                       ("Node addon API", root / "addon-deps/node_modules/node-addon-api/LICENSE.md"),
                       ("Mozilla CA data", HERE / "LICENSE-MPL-2.0.txt")]:
        licenses += "\n\n## " + name + "\n\n" + path.read_text()
    (root / "THIRD-PARTY-LICENSES.txt").write_text(licenses)
    receipt = {"inputs": inputs, "host": platform.platform(), "gnArgs": gn_args, "targets": TARGETS,
               "binary": {"path": str(out / "wrtc.node"), "sha256": digest(out / "wrtc.node")},
               "rootsHeaderSha256": digest(src / "rtc_base/ssl_roots.h"),
               "licensesSha256": digest(root / "THIRD-PARTY-LICENSES.txt"),
               "recipe": {name: digest(HERE / name) for name in ["inputs.json", "macos/CMakeLists.txt", "macos/sdk.patch", "macos/toolchain-probe.mm", "roots.ts", "build-macos.py", "verify.py", "LICENSE-MPL-2.0.txt"]},
               "acceptedForRuntime": False}
    with (root / "build-receipt.json").open("x") as file:
        file.write(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps(receipt["binary"]))


if __name__ == "__main__":
    main()
