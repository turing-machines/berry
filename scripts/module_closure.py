"""Select repository modules needed by an installed native Node entry point."""
from pathlib import Path
import re


def module_closure(root, entries):
    root = Path(root).resolve()
    pending, found = list(entries), set()
    imports = re.compile(
        r"""(?:^[ \t]*(?:import\s*|(?:import|export)\b[^'";]*?\bfrom\s*)|\bimport\s*\(\s*)['"](\.{1,2}/[^'"]+)['"]""",
        re.M)
    while pending:
        name = pending.pop()
        if name in found:
            continue
        found.add(name)
        source = root / name
        for match in imports.finditer(source.read_text()):
            path = source.parent / match.group(1)
            pending.append(path.resolve().relative_to(root).as_posix())
    return sorted(found)
