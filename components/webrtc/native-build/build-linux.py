"""Build a candidate from explicitly prepared, pinned inputs; never install it."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess


HERE = Path(__file__).resolve().parent
INPUTS = json.loads((HERE / "inputs.json").read_text())
GN_ARGS = 'is_debug=false target_cpu="x64" rtc_build_examples=false rtc_use_x11=false rtc_enable_protobuf=false rtc_include_pulse_audio=false rtc_include_tests=false rtc_build_tools=false use_custom_libcxx=false use_lld=true clang_use_chrome_plugins=false'
TARGETS = ["webrtc", "libjingle_peerconnection", "builtin_video_encoder_factory", "builtin_video_decoder_factory", "rtc_internal_video_codecs"]


from verify import digest, checked, archive_matches


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prepared", type=Path)
    parser.add_argument("--cmake", type=Path, required=True)
    parser.add_argument("--ninja", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=4)
    options = parser.parse_args()
    if platform.system() != "Linux" or platform.machine() != "x86_64" or not 1 <= options.jobs <= 8:
        raise RuntimeError("This recipe requires Linux x64 and one to eight explicit compilation jobs")
    root = options.prepared.resolve()
    cmake, ninja = options.cmake.resolve(), options.ninja.resolve()
    src = root / "webrtc/src"
    compiler = src / "third_party/llvm-build/Release+Asserts/bin/clang"
    gn = src / "buildtools/linux64/gn"
    checked(root / "addon-source.tar.gz", INPUTS["addon"]["archiveSha256"])
    checked(root / "node-headers.tar.gz", INPUTS["linux"]["nodeHeadersSha256"])
    checked(root / "cacert.pem", INPUTS["roots"]["sha256"])
    checked(compiler, INPUTS["linux"]["clangSha256"])
    checked(gn, INPUTS["linux"]["gnSha256"])
    integrity = "sha512-" + base64.b64encode(hashlib.sha512((root / "node-addon-api.tgz").read_bytes()).digest()).decode()
    if integrity != INPUTS["linux"]["nodeAddonApiIntegrity"]:
        raise RuntimeError("Node addon API archive changed")
    archive_matches(root / "addon-source.tar.gz", root / "addon")
    archive_matches(root / "node-headers.tar.gz", root / "node-v24.21.0")
    archive_matches(root / "node-addon-api.tgz", root / "addon-deps/node_modules/node-addon-api")
    for path, expected in [(src, INPUTS["webrtc"]["commit"]), (root / "depot_tools", INPUTS["depotTools"]["commit"])]:
        if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=path, text=True).strip() != expected:
            raise RuntimeError("Source checkout does not match its reviewed commit")
    subprocess.run(["git", "diff", "--exit-code", "HEAD", "--", ".", ":(exclude)rtc_base/ssl_roots.h"], cwd=src, check=True)
    versions = {"cmake": subprocess.check_output([cmake, "--version"], text=True).splitlines()[0],
                "ninja": subprocess.check_output([ninja, "--version"], text=True).strip()}
    if versions != {"cmake": "cmake version " + INPUTS["linux"]["cmake"], "ninja": INPUTS["linux"]["ninja"]}:
        raise RuntimeError("Build tools differ from the qualified recipe")
    env = dict(os.environ, DEPOT_TOOLS_UPDATE="0", VPYTHON_BYPASS="manually managed python not supported by chrome operations",
               PATH=str(root / "depot_tools") + os.pathsep + os.environ.get("PATH", ""))
    revisions = subprocess.check_output(["python3", root / "depot_tools/gclient.py", "revinfo", "-a"], cwd=root / "webrtc", env=env, text=True)
    if hashlib.sha256(revisions.encode()).hexdigest() != INPUTS["linux"]["dependenciesSha256"]:
        raise RuntimeError("The complete dependency revisions differ from the reviewed checkout")
    for line in revisions.splitlines():
        name = line.split(": ", 1)[0]
        path = root / "webrtc" / name
        if path != src and (path / ".git").exists():
            subprocess.run(["git", "diff", "--exit-code", "HEAD"], cwd=path, check=True)
    subprocess.run(["git", "diff", "--exit-code", "HEAD"], cwd=root / "depot_tools", check=True)
    def run(command, cwd, log):
        with (root / log).open("w") as output:
            subprocess.run(command, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT, check=True)
    run(["node", HERE / "roots.ts", root / "cacert.pem", src / "rtc_base/ssl_roots.h"], root, "roots.log")
    run([gn, "gen", "out/berry-tls", "--args=" + GN_ARGS], src, "gn.log")
    run([ninja, "-C", "out/berry-tls", "-j", str(options.jobs), *TARGETS], src, "webrtc-build.log")
    out = root / "addon-out"
    run([cmake, "-S", HERE, "-B", out, "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release",
         "-DCMAKE_MAKE_PROGRAM=" + str(ninja), "-DCMAKE_C_COMPILER=" + str(compiler),
         "-DCMAKE_CXX_COMPILER=" + str(compiler.parent / "clang++"), "-DADDON_SOURCE=" + str(root / "addon"),
         "-DWEBRTC_SOURCE=" + str(src), "-DWEBRTC_BUILD=" + str(src / "out/berry-tls"),
         "-DNODE_HEADERS=" + str(root / "node-v24.21.0/include/node"),
         "-DNODE_ADDON_API=" + str(root / "addon-deps/node_modules")], root, "addon-configure.log")
    run([ninja, "-C", out, "-j", str(options.jobs)], root, "addon-build.log")
    run(["python3", src / "tools_webrtc/libs/generate_licenses.py", "--target", "//:webrtc", root, "out/berry-tls"], src, "licenses.log")
    licenses = (root / "LICENSE.md").read_text()
    for name, path in [("Node WebRTC addon", root / "addon/LICENSE.md"),
                       ("Node addon API", root / "addon-deps/node_modules/node-addon-api/LICENSE.md"),
                       ("Mozilla CA data", HERE / "LICENSE-MPL-2.0.txt")]:
        licenses += "\n\n## " + name + "\n\n" + path.read_text()
    (root / "THIRD-PARTY-LICENSES.txt").write_text(licenses)
    (root / "dependency-revisions.txt").write_text(revisions)
    receipt = {"inputs": INPUTS, "host": platform.platform(), "tools": versions, "gnArgs": GN_ARGS,
               "targets": TARGETS, "binary": {"path": str(out / "wrtc.node"), "sha256": digest(out / "wrtc.node")},
               "rootsHeaderSha256": digest(src / "rtc_base/ssl_roots.h"),
               "dependenciesSha256": digest(root / "dependency-revisions.txt"),
               "licensesSha256": digest(root / "THIRD-PARTY-LICENSES.txt"),
               "recipe": {name: digest(HERE / name) for name in ["inputs.json", "CMakeLists.txt", "roots.ts", "build-linux.py", "verify.py", "LICENSE-MPL-2.0.txt"]},
               "acceptedForRuntime": False}
    (root / "build-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps(receipt["binary"]))


if __name__ == "__main__":
    main()
