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
SOURCE_DIRS = ("machine", "server", "adapters", "native", "utils", "composition", "components", "assemblies", "examples/machines", "bundles")
# `npm run ui:build` writes these into an ignored directory and the renderer
# adapter reads them at import. They are the working tree's built bytes, not the
# selected commit's: the manifest records their hashes, and the adapter refuses a
# set that does not match the version recorded in its own catalog.
GENERATED = tuple(f"adapters/json-render/dist/{name}" for name in ("catalog.json", "client.js", "style.css", "stream.js", "stream.d.ts"))


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def source_files(root: Path, commit: str = "HEAD") -> dict[str, bytes]:
    required = {"package.json", "package-lock.json", "distribution.yaml", "bench/terminal-bench/pyproject.toml", "bench/terminal-bench/uv.lock"}
    data = subprocess.check_output(["git", "archive", "--format=tar", commit, "--", *sorted(required),
                                    *SOURCE_DIRS, "bench/terminal-bench/src"], cwd=root, timeout=30)
    result = {}
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for entry in archive:
            path = Path(entry.name)
            if entry.isdir() or entry.name not in required and (path.suffix not in {".ts", ".mjs", ".md", ".yaml", ".json", ".py", ".html"}
                                                               or path.name.endswith('.test.ts')):
                continue
            if not entry.isfile() or path.is_absolute() or '..' in path.parts:
                raise ValueError(f"Source must be a regular project file: {entry.name}")
            result[entry.name] = archive.extractfile(entry).read()
    if not required <= result.keys():
        raise ValueError("Selected commit lacks required runtime manifests")
    return result


def generated_files(root: Path, files: dict[str, bytes]) -> dict[str, bytes]:
    if "adapters/json-render/catalog.ts" not in files:
        return {}
    if missing := [name for name in GENERATED if not (root / name).is_file()]:
        raise RuntimeError(f"Renderer artifacts are not built ({', '.join(missing)}); run npm run ui:build")
    return {name: (root / name).read_bytes() for name in GENERATED}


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


def prepare(root: Path, cache: Path, revision: str = "HEAD") -> Path:
    commit = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}"],
                                     cwd=root, text=True, timeout=30).strip()
    cache.mkdir(parents=True, exist_ok=True)
    node, node_hash = node_runtime(cache)
    files = source_files(root, commit)
    files.update(generated_files(root, files))
    with tempfile.TemporaryDirectory(dir=cache, prefix="prepare-") as temporary:
        stage = Path(temporary)
        source = stage / "source.tar"
        source_hash = write_source(source, files)
        package = cache / commit / source_hash
        package.parent.mkdir(parents=True, exist_ok=True)
        if package.exists():
            manifest = json.loads((package / "manifest.json").read_text())
            if (manifest["git_head"] != commit or manifest["source_sha256"] != source_hash
                    or manifest["node_sha256"] != node_hash or manifest["node_version"] != NODE_VERSION
                    or manifest["files"] != {name: sha256(content) for name, content in files.items()}):
                raise RuntimeError("Prepared agent manifest differs from selected commit or runtime")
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
