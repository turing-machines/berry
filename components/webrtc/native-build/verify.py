"""Verify immutable inputs shared by the native dependency build recipes."""
import hashlib
import json
from pathlib import Path
import tarfile


def tree_manifest(directory, exclude=()):
    rows = []
    for path in sorted(directory.rglob("*")):
        relative = path.relative_to(directory).as_posix()
        if relative in exclude:
            continue
        if path.is_symlink():
            rows.append({"path": relative, "link": str(path.readlink())})
        elif path.is_file():
            rows.append({"path": relative, "sha256": digest(path)})
    return (json.dumps(rows, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def checked(path, expected):
    if digest(path) != expected:
        raise RuntimeError(f"Pinned input changed: {path.name}")


def archive_matches(archive, directory):
    # Each distributed source file must be unchanged. Additional C/C++ input is
    # forbidden, including a new file admitted by CMake's source glob.
    expected = set()
    with tarfile.open(archive, "r:gz") as source:
        for item in source.getmembers():
            if not item.isfile():
                continue
            relative = Path(*Path(item.name).parts[1:])
            if relative.is_absolute() or ".." in relative.parts:
                raise RuntimeError("Invalid source archive path")
            expected.add(relative.as_posix())
            if source.extractfile(item).read() != (directory / relative).read_bytes():
                raise RuntimeError(f"Extracted source differs from its archive: {relative}")
    for path in directory.rglob("*"):
        if path.is_file() and path.suffix in [".cc", ".hh", ".h", ".cpp"] and path.relative_to(directory).as_posix() not in expected:
            raise RuntimeError(f"Additional native source: {path.name}")
