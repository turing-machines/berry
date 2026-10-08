"""Cross-build a Windows x64 candidate from pinned private inputs; never install it."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tarfile

from verify import digest, checked, archive_matches, tree_manifest

HERE = Path(__file__).resolve().parent
INPUTS = json.loads((HERE / "inputs.json").read_text())
TARGETS = ["webrtc", "libjingle_peerconnection", "builtin_video_encoder_factory", "builtin_video_decoder_factory", "rtc_internal_video_codecs", "libc++"]


def patch(repository, file, expected, paths):
    checked(file, expected)
    changes = subprocess.check_output(["git", "diff", "HEAD", "--", *paths], cwd=repository)
    if not changes:
        subprocess.run(["git", "apply", "--check", file], cwd=repository, check=True)
        subprocess.run(["git", "apply", file], cwd=repository, check=True)
        changes = subprocess.check_output(["git", "diff", "HEAD", "--", *paths], cwd=repository)
    if changes != file.read_bytes():
        raise RuntimeError("Native source patch differs from the reviewed input")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prepared", type=Path)
    parser.add_argument("--shared", type=Path, required=True, help="Prepared addon, Node, CA, depot tools and pinned Linux-hosted compiler inputs")
    parser.add_argument("--cmake", type=Path, required=True)
    parser.add_argument("--ninja", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=4)
    options = parser.parse_args()
    if platform.system() != "Linux" or platform.machine() != "x86_64" or not 1 <= options.jobs <= 8:
        raise RuntimeError("This recipe requires Linux x64 and one to eight explicit compilation jobs")
    root, shared = options.prepared.resolve(), options.shared.resolve()
    src, sdk = root / "webrtc/src", root / "sdk"
    cmake, ninja = options.cmake.resolve(), options.ninja.resolve()
    compiler = shared / "webrtc/src/third_party/llvm-build/Release+Asserts"
    gn = src / "buildtools/linux64/gn"
    pins = INPUTS["windows"]
    for file, expected in [
        (shared / "addon-source.tar.gz", INPUTS["addon"]["archiveSha256"]),
        (shared / "node-headers.tar.gz", INPUTS["linux"]["nodeHeadersSha256"]),
        (shared / "cacert.pem", INPUTS["roots"]["sha256"]),
        (compiler / "bin/clang", pins["clangSha256"]), (compiler / "bin/llvm-ar", pins["llvmArSha256"]),
        (gn, INPUTS["linux"]["gnSha256"]), (root / "node.lib", pins["nodeImportLibrarySha256"]),
        (root / "cmake-js.tgz", pins["cmakeJsArchiveSha256"]), (root / "win_delay_load_hook.cc", pins["delayHookSha256"]),
        (root / "lld-21.deb", pins["lldDebSha256"]), (root / "libllvm21.deb", pins["libLLVMDebSha256"]),
        (root / "lld/usr/lib/llvm-21/bin/lld", pins["lldSha256"]),
        (root / "lld/usr/lib/x86_64-linux-gnu/libLLVM.so.21.1", pins["libLLVMSha256"]),
    ]:
        checked(file, expected)
    integrity = "sha512-" + base64.b64encode(hashlib.sha512((shared / "node-addon-api.tgz").read_bytes()).digest()).decode()
    if integrity != INPUTS["linux"]["nodeAddonApiIntegrity"]:
        raise RuntimeError("Node addon API archive changed")
    for archive, directory in [("addon-source.tar.gz", "addon"), ("node-headers.tar.gz", "node-v24.21.0"), ("node-addon-api.tgz", "addon-deps/node_modules/node-addon-api")]:
        archive_matches(shared / archive, shared / directory)
    compiler_files = tree_manifest(compiler)
    if hashlib.sha256(compiler_files).hexdigest() != pins["compilerFilesSha256"]:
        raise RuntimeError("Compiler files changed")
    (root / "compiler-files.json").write_bytes(compiler_files)
    # These two environment files are regenerated below from explicit SDK paths.
    files = tree_manifest(sdk, ("Windows Kits/10/bin/SetEnv.x86.json", "Windows Kits/10/bin/SetEnv.x64.json"))
    if hashlib.sha256(files).hexdigest() != pins["sdkFilesSha256"]:
        raise RuntimeError("Windows SDK/CRT files or case aliases changed")
    (root / "sdk-files.json").write_bytes(files)
    env = dict({key: value for key, value in os.environ.items() if key in
                ["HOME", "USER", "LOGNAME", "PATH", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP"]},
               DEPOT_TOOLS_UPDATE="0", DEPOT_TOOLS_WIN_TOOLCHAIN="1",
               VPYTHON_BYPASS="manually managed python not supported by chrome operations",
               LD_LIBRARY_PATH=str(root / "lld/usr/lib/x86_64-linux-gnu"),
               PATH=str(shared / "depot_tools") + os.pathsep + os.environ.get("PATH", ""))
    for path, expected in [(src, INPUTS["webrtc"]["commit"]), (shared / "depot_tools", INPUTS["depotTools"]["commit"])]:
        if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=path, text=True).strip() != expected:
            raise RuntimeError("Source checkout does not match the reviewed commit")
    revisions = subprocess.check_output(["python3", shared / "depot_tools/gclient.py", "revinfo", "-a"], cwd=root / "webrtc", env=env)
    if hashlib.sha256(revisions).hexdigest() != pins["dependenciesSha256"]:
        raise RuntimeError("Complete Windows dependency revisions changed")
    patch(src / "build", HERE / "windows/cross-toolchain.patch", pins["crossToolchainPatchSha256"], ["."])
    patch(src, HERE / "windows/sigslot-msvc-abi.patch", pins["sigslotPatchSha256"], ["rtc_base/third_party/sigslot/sigslot.h"])
    subprocess.run(["git", "diff", "--exit-code", "HEAD", "--", ".", ":(exclude)rtc_base/ssl_roots.h", ":(exclude)rtc_base/third_party/sigslot/sigslot.h"], cwd=src, check=True)
    for line in revisions.decode().splitlines():
        path = root / "webrtc" / line.split(": ", 1)[0]
        if path not in [src, src / "build"] and (path / ".git").exists():
            subprocess.run(["git", "diff", "--exit-code", "HEAD"], cwd=path, check=True)
    subprocess.run(["git", "diff", "--exit-code", "HEAD"], cwd=shared / "depot_tools", check=True)
    versions = {"cmake": subprocess.check_output([cmake, "--version"], text=True).splitlines()[0],
                "ninja": subprocess.check_output([ninja, "--version"], text=True).strip(),
                "lld": subprocess.check_output([root / "lld/usr/lib/llvm-21/bin/lld-link", "--version"], env=env, text=True).strip()}
    if versions != {"cmake": "cmake version " + INPUTS["linux"]["cmake"], "ninja": INPUTS["linux"]["ninja"], "lld": "Ubuntu LLD " + pins["lldVersion"]}:
        raise RuntimeError("Build tools differ from the pinned Windows recipe")
    win, vc = sdk / "Windows Kits/10", sdk / ("VC/Tools/MSVC/" + pins["crt"])
    (win / "bin").mkdir(exist_ok=True)
    for arch in ["x86", "x64"]:
        includes = [vc / "include", *[win / "Include" / pins["sdk"] / name for name in ["ucrt", "shared", "um", "winrt"]]]
        libraries = [vc / "lib" / arch, win / "Lib" / pins["sdk"] / "um" / arch, win / "Lib" / pins["sdk"] / "ucrt" / arch]
        setup = {"VSINSTALLDIR": [["."]], "PATH": [[str(compiler / "bin")]],
                 "INCLUDE": [[str(path)] for path in includes], "LIB": [[str(path)] for path in libraries]}
        (win / ("bin/SetEnv." + arch + ".json")).write_text(json.dumps({"env": setup}, indent=2) + "\n")
    args = {"is_debug": False, "target_cpu": "x64", "target_os": "win", "rtc_build_examples": False,
            "rtc_use_x11": False, "rtc_enable_protobuf": False, "rtc_include_pulse_audio": False, "rtc_include_tests": False,
            "rtc_build_tools": False, "use_custom_libcxx": True, "use_lld": True, "clang_use_chrome_plugins": False,
            "clang_base_path": str(compiler), "visual_studio_path": str(sdk), "visual_studio_version": "2019",
            "wdk_path": str(win), "windows_sdk_path": str(win)}
    (src / "out/berry-tls").mkdir(parents=True, exist_ok=True)
    (src / "out/berry-tls/args.gn").write_text("\n".join(key + " = " + json.dumps(value) for key, value in args.items()) + "\n")
    def run(command, cwd, log):
        with (root / log).open("w") as output:
            subprocess.run(command, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT, check=True)
    run(["node", HERE / "roots.ts", shared / "cacert.pem", src / "rtc_base/ssl_roots.h"], root, "roots.log")
    run([gn, "gen", "out/berry-tls"], src, "gn.log")
    run([ninja, "-C", "out/berry-tls", "-j", str(options.jobs), *TARGETS], src, "webrtc-build.log")
    (root / "tools").mkdir(exist_ok=True)
    librarian = root / "tools/llvm-lib"
    if librarian.is_symlink():
        librarian.unlink()
    librarian.symlink_to(compiler / "bin/llvm-ar")
    # LLVM's librarian mode is selected by argv[0]; it is the pinned llvm-ar.
    toolchain = {"CMAKE_SYSTEM_NAME": "Windows", "CMAKE_SYSTEM_PROCESSOR": "AMD64", "CMAKE_TRY_COMPILE_TARGET_TYPE": "STATIC_LIBRARY",
                 "CMAKE_C_COMPILER": str(compiler / "bin/clang-cl"), "CMAKE_CXX_COMPILER": str(compiler / "bin/clang-cl"),
                 "CMAKE_LINKER": str(root / "lld/usr/lib/llvm-21/bin/lld-link"), "CMAKE_AR": str(librarian),
                 "CMAKE_C_FLAGS_INIT": "/winsysroot" + str(sdk), "CMAKE_CXX_FLAGS_INIT": "/winsysroot" + str(sdk)}
    (root / "toolchain.cmake").write_text("\n".join("set(" + key + " " + json.dumps(value) + ")" for key, value in toolchain.items()) + "\n")
    out = root / "addon-out"
    settings = {"CMAKE_BUILD_TYPE": "Release", "CMAKE_MAKE_PROGRAM": ninja, "CMAKE_TOOLCHAIN_FILE": root / "toolchain.cmake",
                "ADDON_SOURCE": shared / "addon", "WEBRTC_SOURCE": src, "WEBRTC_BUILD": src / "out/berry-tls",
                "NODE_HEADERS": shared / "node-v24.21.0/include/node", "NODE_ADDON_API": shared / "addon-deps/node_modules",
                "WINDOWS_SYSROOT": sdk, "NODE_IMPORT_LIBRARY": root / "node.lib", "NODE_DELAY_HOOK": root / "win_delay_load_hook.cc"}
    run([cmake, "-S", HERE / "windows", "-B", out, "-G", "Ninja", *["-D" + key + "=" + str(value) for key, value in settings.items()]], root, "addon-configure.log")
    run([ninja, "-C", out, "-j", str(options.jobs)], root, "addon-build.log")
    run(["python3", src / "tools_webrtc/libs/generate_licenses.py", "--target", "//:webrtc", root, "out/berry-tls"], src, "licenses.log")
    licenses = (root / "LICENSE.md").read_text()
    for name, path in [("Node WebRTC addon", shared / "addon/LICENSE.md"), ("Node addon API", shared / "addon-deps/node_modules/node-addon-api/LICENSE.md"), ("Mozilla CA data", HERE / "LICENSE-MPL-2.0.txt")]:
        licenses += "\n\n## " + name + "\n\n" + path.read_text()
    with tarfile.open(root / "cmake-js.tgz") as archive:
        licenses += "\n\n## CMake.js delay-load hook\n\n" + archive.extractfile("package/LICENSE").read().decode()
    (root / "THIRD-PARTY-LICENSES.txt").write_text(licenses)
    (root / "dependency-revisions.txt").write_bytes(revisions)
    receipt = {"inputs": INPUTS, "host": platform.platform(), "tools": versions, "gnArgs": args, "targets": TARGETS,
               "binary": {"path": str(out / "wrtc.node"), "sha256": digest(out / "wrtc.node")},
               "rootsHeaderSha256": digest(src / "rtc_base/ssl_roots.h"), "sdkFilesSha256": digest(root / "sdk-files.json"),
               "compilerFilesSha256": digest(root / "compiler-files.json"),
               "licensesSha256": digest(root / "THIRD-PARTY-LICENSES.txt"),
               "recipe": {name: digest(HERE / name) for name in ["inputs.json", "build-windows.py", "verify.py", "roots.ts", "windows/CMakeLists.txt", "windows/cross-toolchain.patch", "windows/sigslot-msvc-abi.patch"]},
               "acceptedForRuntime": False}
    (root / "build-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps(receipt["binary"]))


if __name__ == "__main__":
    main()
