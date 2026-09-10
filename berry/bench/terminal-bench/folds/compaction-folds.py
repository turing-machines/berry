"""Folds over compactions: when each fired (the caller's remaining clock, the pressure), what it cost (the compactor's
generations and seconds, the caller's own clock while it ran), and what the caller read again after it: the read_file
and load paths of the five root generations before the compaction that recur in the five after (make-doom 2026-09-10:
a compaction at 121 s remaining folded away the file windows just read, 26 s of re-reads). One row per compaction,
then the run's totals. Usage: compaction-folds.py <results dir>.
"""
import glob, hashlib, json, os, re, sys
from datetime import datetime

BEFORE_AFTER = 5

def when(x):
    return datetime.fromisoformat(x["time"].replace("Z", "+00:00")).timestamp()

def data(blocks, address):
    return block(blocks, address)[1]

def block(blocks, address):
    with open(os.path.join(blocks, address), "rb") as stream:
        raw = stream.read()
    if hashlib.sha256(raw).hexdigest() != address:
        raise ValueError(f"Block identity mismatch: {address}")
    n = int.from_bytes(raw[:4], "big")
    return [raw[4 + 32*i:36 + 32*i].hex() for i in range(n)], raw[4 + 32*n:]

def child_identity(blocks, head):
    # The launch head is a selection, not an invocation ID. Follow only the recorded selection/frame relation.
    for _ in range(64):
        edges, raw = block(blocks, head)
        event = json.loads(raw)
        if event["event"] == "frame":
            request = edges[event["request"]]
            return request, f"{request}:{event['slot']}"
        if event["event"] != "selection":
            return None, None
        head = edges[event["head"]]
    return None, None

def paths_of(blocks, event):
    """The paths a root generation's calls read: read_file {path}, load {from} (an address is a path of the record)."""
    out = []
    for inv in event.get("invocations") or []:
        try:
            a = json.loads(data(blocks, inv["argument"]))
        except Exception:
            continue
        if not isinstance(a, dict):
            continue
        if inv.get("name") == "read_file" and isinstance(a.get("path"), str):
            out.append(("read_file", a["path"]))
        elif inv.get("name") == "load" and isinstance(a.get("from"), str):
            out.append(("load", a["from"][:19]))
        elif inv.get("name") == "bash" and isinstance(a.get("command"), str):
            # a line that reads a file by a reading command names the file it read
            for m in re.finditer(r"(?:^|[\s;&|(])(?:cat|head|tail|sed|grep|awk|wc|less|nl|od|xxd|hexdump)\b[^;&|\n]*", a["command"]):
                for tok in re.findall(r"(?<![\w-])[\w./-]+\.[A-Za-z]\w{0,7}(?![\w/])", m.group(0)):
                    if not tok.startswith("-"):
                        out.append(("bash", tok))
    return out

def fold(trial):
    log = os.path.join(trial, "agent", "berry", "berry.log")
    blocks = os.path.join(trial, "agent", "berry", ".berry", "blocks")
    if not os.path.exists(log):
        return []
    events = []
    with open(log, errors="replace") as stream:
        for line in stream:
            if not line.startswith("{"):
                continue
            try:
                event = json.loads(line)
                if event.get("event") in {"machine.model", "machine.model.end", "processor.step.begin", "processor.output", "processor.fork", "processor.result", "machine.compaction.start", "machine.compaction"}:
                    events.append(event)
            except Exception:
                pass
    root = None
    outputs = []  # (time, event) of root generations' outputs
    models = []  # (time, request, remainingMs)
    admissions = {}
    active = None
    for x in events:
        k = x.get("event")
        if k == "machine.model":
            d = x.get("data") or {}
            if root is None:
                root = d.get("request")
            admissions[d["head"]] = d
            models.append((when(x), d.get("request"), d.get("remainingMs")))
        elif k == "processor.step.begin":
            active = admissions.get((x.get("data") or {}).get("head"), {}).get("request")
        elif k == "processor.output" and active == root:
            outputs.append((when(x), x.get("data") or {}))
    rows = []
    starts = []
    automatic = set()
    forks = {x["data"]["selection"]: x["data"] for x in events if x.get("event") == "processor.fork"}
    results = {f"{x['data']['request']}:{x['data']['slot']}": x["data"].get("value") for x in events if x.get("event") == "processor.result"}
    for start in events:
        if start.get("event") != "machine.compaction.start":
            continue
        try:
            head = start["data"]["head"]
            fork = forks.get(head)
            request, compactor = (fork["request"], f"{fork['request']}:{fork['slot']}") if fork else child_identity(blocks, head)
        except (OSError, KeyError, ValueError):
            request, compactor = None, None
        automatic.add(compactor)
        starts.append((start, request, compactor, "automatic"))
    for output in events:
        if output.get("event") != "processor.output":
            continue
        d = output.get("data") or {}
        for slot, invocation in enumerate(d.get("invocations") or []):
            if invocation.get("name") != "compact":
                continue
            request = d.get("address")
            compactor = None if request is None else f"{request}:{slot}"
            if compactor not in automatic:
                starts.append((output, request, compactor, "model"))
    ends = [x for x in events if x.get("event") == "machine.compaction"]
    for start, request, compactor, initiator in sorted(starts, key=lambda row: when(row[0])):
        t0 = when(start)
        d0 = start.get("data") or {}
        # A batch may contain two compact calls. Its base alone cannot select a slot.
        sole = sum(1 for row in starts if request is not None and row[1] == request) == 1
        end = next((x for x in ends if request is not None and (x.get("data") or {}).get("base") == request and
                    (x["data"].get("result") == results[compactor] if compactor in results else sole)), None)
        t1 = when(end) if end else None
        remaining = next((r for (t, req, r) in reversed(models) if req == root and t <= t0), None)
        gens = [x for x in events if x.get("event") == "machine.model.end" and compactor is not None and admissions.get((x.get("data") or {}).get("head"), {}).get("request") == compactor]
        admitted = sum(1 for d in admissions.values() if compactor is not None and d.get("request") == compactor)
        gen_ms = None if compactor is None or len(gens) != admitted or any((x.get("data") or {}).get("ms") is None for x in gens) else sum(x["data"]["ms"] for x in gens) / 1000
        before = [e for (t, e) in outputs if t <= t0][-BEFORE_AFTER:]
        after = [e for (t, e) in outputs if t1 is not None and t > t1][:BEFORE_AFTER]
        read_before = set(p for e in before for p in paths_of(blocks, e))
        read_after = [p for e in after for p in paths_of(blocks, e)]
        reread = [p for p in read_after if p in read_before]
        rows.append({
            "task": os.path.basename(trial).split("__")[0],
            "invocation": compactor,
            "initiator": initiator,
            "adopted": end is not None,
            "remaining_s": None if remaining is None else round(remaining / 1000),
            "pressure": (d0.get("pressure") or {}).get("kind") if isinstance(d0.get("pressure"), dict) else d0.get("pressure"),
            "compactor_gens": None if compactor is None else len(gens),
            "compactor_s": None if gen_ms is None else round(gen_ms, 3),
            "wall_s": None if t1 is None else round(t1 - t0, 1),
            "bytes": None if end is None else f"{(end.get('data') or {}).get('beforeBytes')}->{(end.get('data') or {}).get('afterBytes')}",
            "reads_before": len(read_before),
            "reads_after": len(read_after),
            "reread": len(reread),
            "reread_paths": sorted(set(p for (_, p) in reread))[:6],
        })
    return rows

def main(results):
    rows = []
    for trial in sorted(glob.glob(os.path.join(results, "*"))):
        rows.extend(fold(trial))
    print(f"## {os.path.basename(results.rstrip('/'))}: compactions {len(rows)}")
    print("| task | initiator | adopted | remaining s | pressure | compactor gens | compactor s | wall s | bytes | reads before | reads after | reread | paths |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        print(f"| {r['task']} | {r['initiator']} | {r['adopted']} | {r['remaining_s']} | {r['pressure']} | {r['compactor_gens']} | {r['compactor_s']} | {r['wall_s']} | {r['bytes']} | {r['reads_before']} | {r['reads_after']} | {r['reread']} | {', '.join(r['reread_paths'])} |")
    if rows:
        closing = [r for r in rows if r["remaining_s"] is not None and r["remaining_s"] < 300]
        known = [r['compactor_s'] for r in rows if r['compactor_s'] is not None]
        print(f"\ncompactions {len(rows)}; in the closing stretch (under 300 s) {len(closing)}; with re-reads {sum(1 for r in rows if r['reread'] > 0)}; re-read paths total {sum(r['reread'] for r in rows)}; attributed compactor seconds {sum(known):.3f}; unknown costs {len(rows) - len(known)}; wall spans can overlap caller work")

if __name__ == "__main__":
    main(sys.argv[1])
