"""Freeze source bytes and install locked dependencies outside task workspaces."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[4]
NODE_VERSION = "24.20.0"
DATASET_COMMIT = "7131e4375048a0e408a8fb404b5f499d726b695b"
SOURCE_DIRS = ("machine", "server", "adapters", "routines", "utils", "composition", "assemblies", "bundles")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def source_files(root: Path) -> dict[str, bytes]:
    paths = [root / "package.json", root / "package-lock.json"]
    for name in (*SOURCE_DIRS, "bench/terminal-bench/src"):
        paths.extend(path for path in (root / name).rglob("*")
                     if path.suffix in {".ts", ".md", ".yaml", ".json", ".py"}
                     and not path.name.endswith('.test.ts') and path.is_file())
    paths += [root / "bench/terminal-bench/pyproject.toml", root / "bench/terminal-bench/uv.lock"]
    result = {}
    for path in sorted(paths):
        if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
            raise ValueError(f"Source must be a regular project file: {path}")
        result[path.relative_to(root).as_posix()] = path.read_bytes()
    return result


def write_source(path: Path, files: dict[str, bytes]) -> str:
    # Stable headers make the archive itself an identity of these source bytes.
    with tarfile.open(path, "w") as archive:
        for name, content in sorted(files.items()):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(content), 0o644
            archive.addfile(info, io.BytesIO(content))
    return sha256(path.read_bytes())


def node_runtime(cache: Path) -> tuple[Path, str]:
    name = f"node-v{NODE_VERSION}-linux-x64.tar.gz"
    base = f"https://nodejs.org/dist/v{NODE_VERSION}"
    # Verify cached bytes too; a cache hit is not an integrity check.
    with urllib.request.urlopen(f"{base}/SHASUMS256.txt", timeout=60) as response:
        expected = next(line.split()[0] for line in response.read().decode().splitlines()
                        if line.split()[-1] == name)
    target = cache / name
    if not target.exists() or sha256(target.read_bytes()) != expected:
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temporary:
            staged = Path(temporary.name)
            try:
                with urllib.request.urlopen(f"{base}/{name}", timeout=120) as response:
                    while chunk := response.read(1024 * 1024):
                        temporary.write(chunk)
                temporary.flush()
                if sha256(staged.read_bytes()) != expected:
                    raise RuntimeError("Node archive checksum mismatch")
                staged.replace(target)
            finally:
                staged.unlink(missing_ok=True)
    return target, expected


def prepare(root: Path, cache: Path) -> Path:
    cache.mkdir(parents=True, exist_ok=True)
    node, node_hash = node_runtime(cache)
    files = source_files(root)
    with tempfile.TemporaryDirectory(dir=cache, prefix="prepare-") as temporary:
        stage = Path(temporary)
        source = stage / "source.tar"
        source_hash = write_source(source, files)
        package = cache / source_hash
        if package.exists():
            manifest = json.loads((package / "manifest.json").read_text())
            if sha256((package / "agent.tar.gz").read_bytes()) != manifest["archive_sha256"]:
                raise RuntimeError("Prepared agent archive checksum mismatch; remove this cache entry and prepare again")
            return package
        app = stage / "app"
        app.mkdir()
        with tarfile.open(source) as archive:
            archive.extractall(app, filter="data")
        with tarfile.open(node) as archive:
            archive.extractall(stage / "runtime", filter="data")
        runtime = stage / "runtime" / f"node-v{NODE_VERSION}-linux-x64"
        environment = {**os.environ, "PATH": f"{runtime / 'bin'}:{os.environ.get('PATH', '')}"}
        # No host node_modules: npm verifies the lock's integrity hashes and installs
        # for the same Linux architecture as the task runtime. No install scripts.
        with (stage / "npm.log").open("w") as log:
            subprocess.run([str(runtime / "bin/node"), str(runtime / "lib/node_modules/npm/bin/npm-cli.js"),
                            "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
                           cwd=app, env=environment, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=300)
        frozen = stage / "package"
        frozen.mkdir()
        with tarfile.open(frozen / "agent.tar.gz", "w:gz") as archive:
            archive.add(app, arcname=".")
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
        manifest = {"source_sha256": source_hash, "git_head": commit,
                    "node_version": NODE_VERSION, "node_sha256": node_hash,
                    "archive_sha256": sha256((frozen / "agent.tar.gz").read_bytes()),
                    "files": {name: sha256(content) for name, content in sorted(files.items())}}
        (frozen / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        # The host adapter comes from exactly the same snapshot as the container.
        for name, content in files.items():
            if name.startswith("bench/terminal-bench/src/") and name.endswith(".py"):
                destination = frozen / name.removeprefix("bench/terminal-bench/src/")
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(content)
        (frozen / "node.tar.gz").symlink_to(node.resolve())
        (stage / "npm.log").replace(frozen / "npm.log")
        frozen.rename(package)
        return package


def dataset(cache: Path) -> Path:
    target = cache / "datasets" / DATASET_COMMIT
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target.parent) as temporary:
            stage = Path(temporary) / "dataset"
            subprocess.run(["git", "init", "-q", str(stage)], check=True)
            subprocess.run(["git", "-C", str(stage), "fetch", "--depth=1",
                            "https://github.com/harbor-framework/terminal-bench-2-1.git", DATASET_COMMIT], check=True)
            subprocess.run(["git", "-C", str(stage), "checkout", "-q", "--detach", "FETCH_HEAD"], check=True)
            stage.rename(target)
    revision = subprocess.check_output(["git", "-C", str(target), "rev-parse", "HEAD"], text=True).strip()
    dirty = subprocess.check_output(["git", "-C", str(target), "status", "--porcelain"], text=True).strip()
    if revision != DATASET_COMMIT or dirty:
        raise RuntimeError("TB2.1 dataset differs from its pinned clean revision")
    return target / "tasks"
