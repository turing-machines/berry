"""Freeze source bytes and install locked dependencies outside task workspaces."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[4]
DATASET_COMMIT = "7131e4375048a0e408a8fb404b5f499d726b695b"
SOURCE_DIRS = ("runtime", "host", "server", "adapters", "utils", "sdk/client", "bench/terminal-bench/fixtures")
SOURCE_FILES = {
    "package.json", "package-lock.json", "distribution.yaml", "mise.lock", "scripts/dependencies.ts",
    "bench/terminal-bench/pyproject.toml", "bench/terminal-bench/uv.lock",
    "sdk/node/runtime.ts", "sdk/python/berry/observations.json",
}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def source_files(root: Path, commit: str = "HEAD") -> dict[str, bytes]:
    data = subprocess.check_output(["git", "archive", "--format=tar", commit, "--", *sorted(SOURCE_FILES),
                                    *SOURCE_DIRS, "bench/terminal-bench/src"], cwd=root, timeout=30)
    result = {}
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for entry in archive:
            path = Path(entry.name)
            if entry.isdir() or entry.name not in SOURCE_FILES and (path.suffix not in {".ts", ".mjs", ".md", ".yaml", ".json", ".py", ".html"}
                                                               or path.name.endswith('.test.ts')):
                continue
            if not entry.isfile() or path.is_absolute() or '..' in path.parts:
                raise ValueError(f"Source must be a regular project file: {entry.name}")
            result[entry.name] = archive.extractfile(entry).read()
        # npm resolves file dependencies relative to each selected project's lock.
        for lock, content in list(result.items()):
            if Path(lock).name != "package-lock.json":
                continue
            for package in json.loads(content).get("packages", {}).values():
                resolved = package.get("resolved", "")
                if resolved.startswith("file:"):
                    path = Path(lock).parent / resolved.removeprefix("file:")
                    if path.is_absolute() or ".." in path.parts or not archive.getmember(path.as_posix()).isfile():
                        raise ValueError(f"Invalid locked dependency archive: {path}")
                    result[path.as_posix()] = archive.extractfile(path.as_posix()).read()
    if not SOURCE_FILES <= result.keys():
        raise ValueError("Selected commit lacks required runtime manifests")
    return result


def write_source(path: Path, files: dict[str, bytes]) -> str:
    # Stable headers make the archive itself an identity of these source bytes.
    with tarfile.open(path, "w") as archive:
        for name, content in sorted(files.items()):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(content), 0o644
            archive.addfile(info, io.BytesIO(content))
    return sha256(path.read_bytes())


def node_runtime(cache: Path, lock: bytes) -> tuple[Path, str, str]:
    node = tomllib.loads(lock.decode())["tools"]["node"][0]
    version = node["version"]
    name = f"node-v{version}-linux-x64.tar.gz"
    target = node["platforms.linux-x64"]
    expected = target["checksum"].removeprefix("sha256:")
    if Path(name).name != name or target["url"] != f"https://nodejs.org/dist/v{version}/{name}":
        raise ValueError("Locked Node archive does not match the selected runtime")
    # The installed agent keeps this exact archive even if another revision is prepared concurrently.
    archive = (cache / expected / name).resolve()
    subprocess.run(["node", "--input-type=module", "-e",
                    "import {downloadDistribution} from './adapters/distribution/download.ts'; "
                    "await downloadDistribution(process.argv[1], process.argv[2], process.argv[3], {signal: AbortSignal.timeout(120000)})",
                    target["url"], expected, str(archive)], cwd=ROOT, check=True, timeout=130)
    return archive, expected, version


def prepare(root: Path, cache: Path, revision: str = "HEAD") -> Path:
    commit = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}"],
                                     cwd=root, text=True, timeout=30).strip()
    cache.mkdir(parents=True, exist_ok=True)
    files = source_files(root, commit)
    node, node_hash, node_version = node_runtime(cache, files["mise.lock"])
    with tempfile.TemporaryDirectory(dir=cache, prefix="prepare-") as temporary:
        stage = Path(temporary)
        source = stage / "source.tar"
        source_hash = write_source(source, files)
        package = cache / commit / source_hash
        package.parent.mkdir(parents=True, exist_ok=True)
        if package.exists():
            manifest = json.loads((package / "manifest.json").read_text())
            if (manifest["git_head"] != commit or manifest["source_sha256"] != source_hash
                    or manifest["node_sha256"] != node_hash or manifest["node_version"] != node_version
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
        runtime = stage / "runtime" / f"node-v{node_version}-linux-x64"
        environment = {**os.environ, "PATH": f"{runtime / 'bin'}:{os.environ.get('PATH', '')}"}
        # No host node_modules: npm verifies the lock's integrity hashes and installs
        # for the same Linux architecture as the task runtime. No install scripts.
        with (stage / "npm.log").open("w") as log:
            subprocess.run([str(runtime / "bin/node"), "--input-type=module", "-e",
                            "import {installLockedDependencies, runtimeDependencyProjects} from './scripts/dependencies.ts'; "
                            "for (const project of ['', ...runtimeDependencyProjects]) "
                            "await installLockedDependencies(process.cwd(), project, process.argv[1], {platform:'linux',arch:'x64'}); "
                            "await import('./bench/terminal-bench/src/task.ts')",
                            str(runtime / "lib/node_modules/npm/bin/npm-cli.js")],
                           cwd=app, env=environment, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=900)
        frozen = stage / "package"
        frozen.mkdir()
        with tarfile.open(frozen / "agent.tar.gz", "w:gz", compresslevel=1) as archive:
            archive.add(app, arcname=".")
        manifest = {"source_sha256": source_hash, "git_head": commit,
                    "node_version": node_version, "node_sha256": node_hash,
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
