"""Folds over the record for the two experimental candidates of the perception-action RFC, before either is built.

Reads each trial's record (agent/berry/.berry/blocks) and trace. Usage: python3 folds/coverage-folds.py results/<job>...

1. Presentation coverage: sources the machine showed in part (a bash stream past the inline bound, shown as a head
   with its address; a file read_file returned whose window is shorter than the file) and whether the same
   computation later asked for more of them (a load of the address, or a further read_file of the path). Counted per
   trial at the end of the run, split by verdict; the record shows what was offered, never what the model understood.
2. Checkable expectations: a bash line whose command names a check (test, pytest, make, build, verify, check, assert,
   diff, cmp, grep -q) that exited non-zero, and whether the next three calls of the computation touched the same
   command again (a retry or a fix) or moved on. A crude proxy for an expectation the receipt contradicted.
Neither association is causation; the chain to a wrong answer is read per tape.
"""
import json
import re
import sys
from pathlib import Path

HEAD_CHARS = 1_024
PAGE_LINES = 200
CHECK = re.compile(r"\b(pytest|make\b|npm test|cargo test|go test|verify|check|assert|diff\b|cmp\b|grep -q|test_|tests?\b|ctest|bats)")


def block(path: Path) -> bytes:
    raw = path.read_bytes()
    edges = int.from_bytes(raw[:4], "big")
    return raw[4 + 32 * edges:]


def loads_json(data: bytes):
    try:
        return json.loads(data)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None


def fold(trial: Path) -> dict:
    result = json.loads((trial / "result.json").read_text())
    reward = ((result.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    exception = (result.get("exception_info") or {}).get("exception_type")
    row = {"trial": trial.name.split("__")[0], "reward": exception or reward}
    blocks = trial / "agent" / "berry" / ".berry" / "blocks"
    log = trial / "agent" / "berry" / "berry.log"
    if not blocks.exists() or not log.exists():
        return row
    values = {}
    for path in blocks.iterdir():
        data = block(path)
        if data[:1] == b"{":
            values[path.name] = data
    # Calls in order, with their argument and result, from the trace (processor.output names the tool; processor.result names the value).
    calls = []
    results = {}
    for line in log.read_text(errors="replace").splitlines():
        if '"processor.output"' in line:
            data = json.loads(line)["data"]
            for invocation in data.get("invocations") or []:
                calls.append({"request": data["address"], "name": invocation.get("name"), "argument": invocation.get("argument")})
        elif '"processor.result"' in line:
            data = json.loads(line)["data"]
            results[(data["request"], data["slot"])] = data["value"]
    for index, call in enumerate(calls):
        call["slot"] = sum(1 for earlier in calls[:index] if earlier["request"] == call["request"])
        call["args"] = loads_json(values.get(call["argument"], b"")) or {}
        value = results.get((call["request"], call["slot"]))
        call["receipt"] = loads_json(values.get(value, b"")) if value else None
    # 1. Presentation coverage.
    partial = []  # (kind, source address or path, total)
    asked = set()
    for call in calls:
        receipt = call["receipt"]
        if call["name"] == "bash" and isinstance(receipt, dict):
            for stream in ("stdout", "stderr"):
                shown = receipt.get(stream)
                if isinstance(shown, dict) and "address" in shown:
                    partial.append(("stream", shown["address"], shown.get("bytes")))
        if call["name"] == "read_file" and isinstance(receipt, dict) and isinstance(call["args"].get("path"), str):
            path = call["args"]["path"]
            start, end = call["args"].get("start_line") or 1, call["args"].get("end_line")
            asked.add(("path", path, start))
            text = values.get(str(receipt.get("file", "")).replace("sha256:", ""), b"")
            lines = text.count(b"\n") + 1 if text else None
            window_end = end if end is not None else start + PAGE_LINES - 1
            if lines is not None and lines > window_end:
                partial.append(("file", path, lines))
        if call["name"] == "load" and isinstance(call["args"].get("from"), str):
            asked.add(("address", call["args"]["from"].replace("sha256:", "")[:12]))
    never = []
    for kind, source, total in partial:
        if kind == "stream":
            key = ("address", source.replace("sha256:", "")[:12])
            if key not in asked:
                never.append((kind, source[:19], total))
        else:
            starts = [start for k, path, start in asked if k == "path" and path == source]
            if len(starts) <= 1:
                never.append((kind, source, total))
    row["partial"] = len(partial)
    row["never"] = len(never)
    row["neverList"] = never[:6]
    # 2. Checkable expectations.
    contradicted = 0
    ignored = 0
    for index, call in enumerate(calls):
        if call["name"] != "bash" or not isinstance(call["receipt"], dict):
            continue
        command = str(call["args"].get("command", ""))
        code = call["receipt"].get("exitCode")
        if not CHECK.search(command) or code in (0, None):
            continue
        contradicted += 1
        head = command.split()[0] if command.split() else command
        later = [c for c in calls[index + 1:index + 4] if c["name"] in ("bash", "edit_file", "write_file")]
        if not any((c["name"] == "bash" and head in str(c["args"].get("command", ""))) or c["name"] in ("edit_file", "write_file") for c in later):
            ignored += 1
    row["checksFailed"] = contradicted
    row["movedOn"] = ignored
    return row


columns = ["trial", "reward", "partial", "never", "checksFailed", "movedOn"]
for job in sys.argv[1:]:
    rows = [fold(trial) for trial in sorted(Path(job).iterdir()) if (trial / "result.json").exists()]
    print(f"## {Path(job).name}")
    print("| " + " | ".join(columns) + " |")
    print("|" + "---|" * len(columns))
    for row in rows:
        print("| " + " | ".join("" if row.get(column) is None else str(row.get(column)) for column in columns) + " |")
    passed = [row for row in rows if row.get("reward") == 1.0]
    failed = [row for row in rows if row.get("reward") != 1.0]
    total = lambda group, key: sum(row.get(key) or 0 for row in group)
    print(f"\npassed {len(passed)}: partial {total(passed, 'partial')}, never asked for more {total(passed, 'never')}, checks failed {total(passed, 'checksFailed')}, moved on {total(passed, 'movedOn')}")
    print(f"failed {len(failed)}: partial {total(failed, 'partial')}, never asked for more {total(failed, 'never')}, checks failed {total(failed, 'checksFailed')}, moved on {total(failed, 'movedOn')}")
    for row in failed:
        if row.get("neverList"):
            print(f"  {row['trial']}: never asked for more of {row['neverList']}")
    print()
