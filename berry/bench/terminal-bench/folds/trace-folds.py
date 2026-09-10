"""Folds over trial directories: each decides one constant or one default of the harness fix plan.

Reads each trial's result.json, agent/berry/berry.log (the machine's trace), agent/berry/instruction.md and the
record's journal (agent/berry/.berry/journal/<process>/launch, exit). Usage: python3 folds/trace-folds.py results/<job>...

Columns: reward (1, 0, or the exception), gens (generations), closing (index of the first generation admitted with
fewer than four fitting, of gens), after (generations admitted after that line), overrun (seconds the run ended past
the machine's deadline, negative when before it), cache (median share of input served from the cache), drops (a
generation under half cached after one above four fifths), reasoningWalls / generationWalls / idleWalls (explicit stream causes), released (bash lines the
wall released), stdin (stdin calls that followed), look (second look fired), lookWrites (write_file or edit_file calls
during the look), probes (launched lines naming /tests, the verifier's directory), leaks (launched lines naming
/logs/agent, .berry or BERRY_DIR, the machine's own), batches (generations that launched several bash lines) and
spread (the largest ratio of a batch's slowest line to its median line), refusals (the loop guard's rejections),
reads (read_file calls) and chain (the longest run of consecutive read_file calls on one path).
lookSeconds is the continuation's trace wall span; lookGens, lookCalls and lookBash
count its admissions, invocations and shell calls. lookWrites excludes shell writes.
Neither a write count nor a passing final reward establishes a continuation's causal benefit.
"""
import json
import re
import statistics
import sys
from datetime import datetime
from pathlib import Path

CLOSING = 4


def stamp(text: str) -> float:
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def trace(path: Path):
    for line in path.read_text(errors="replace").splitlines():
        if not line.startswith("{"):
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        yield stamp(record["time"]), record.get("event"), record.get("data") or {}


def fold(trial: Path) -> dict:
    result = json.loads((trial / "result.json").read_text())
    reward = ((result.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    exception = (result.get("exception_info") or {}).get("exception_type")
    berry = trial / "agent" / "berry"
    log = berry / "berry.log"
    summary = ((result.get("agent_result") or {}).get("metadata") or {}).get("berry") or {}
    fault = summary.get("fault") if summary.get("outcome") == "fault" else None
    # A run that faulted before returning (a provider denial, a broken wire) is infrastructure, kept apart from a verdict.
    row = {"trial": trial.name.split("__")[0], "reward": f"infra: {str(fault)[:40]}" if fault else (exception or reward)}
    # The commit the trial installed, as the install line spells it (a job pins one; earlier jobs archived HEAD per trial).
    installed = re.search(r"echo ([0-9a-f]{7,}) > \$HOME/berry/\.berry-commit", (trial / "trial.log").read_text(errors="replace")) if (trial / "trial.log").exists() else None
    row["commit"] = installed.group(1) if installed else None
    if not log.exists():
        return row
    events = list(trace(log))
    if not events:
        return row
    birth = events[0][0]
    instruction = (berry / "instruction.md").read_text(errors="replace") if (berry / "instruction.md").exists() else ""
    budget = re.search(r"Wall-clock budget for this whole task: (\d+) seconds", instruction)
    admissions = [(time, data) for time, event, data in events if event == "machine.model"]
    ends = [(time, data) for time, event, data in events if event == "machine.model.end"]
    paces = []
    closing = None
    for index, (time, data) in enumerate(admissions):
        paces = [ended["ms"] for ended_at, ended in ends if ended_at <= time and ended.get("ms") is not None]
        remaining = data.get("remainingMs")
        median = statistics.median(paces) if paces else None
        if closing is None and remaining is not None and median and remaining / median < CLOSING:
            closing = index + 1
    birth_events = [data for _, event, data in events if event == "computer.files"]
    row["birth"] = f"{birth_events[0]['files']}/{birth_events[0]['bytes']}" + (f" -{birth_events[0]['skipped']}" if birth_events[0].get("skipped") else "") if birth_events else None
    row["gens"] = len(admissions)
    row["closing"] = closing
    row["after"] = None if closing is None else len(admissions) - closing
    row["overrun"] = None if budget is None or summary.get("monotonicMs") is None else round(summary["monotonicMs"] / 1000 - int(budget.group(1)), 1)
    hits = []
    for _, event, data in events:
        if event == "model.generate.end" and (data.get("usage") or {}).get("inputTokens"):
            usage = data["usage"]
            hits.append((usage.get("cachedTokens") or 0) / usage["inputTokens"])
    row["cache"] = round(statistics.median(hits), 2) if hits else None
    row["drops"] = sum(1 for earlier, later in zip(hits, hits[1:]) if earlier > 0.8 and later < 0.5)
    for column, cause in [("reasoningWalls", "reasoning_wall"), ("generationWalls", "generation_wall"), ("idleWalls", "stream_idle")]:
        row[column] = sum(1 for _, event, data in events if event == "model.stream.end" and data.get("end") == cause)
    launches = {data["process"]: time for time, event, data in events if event == "computer.launch" and data.get("tool") == "bash"}
    exits = {data["process"]: time for time, event, data in events if event == "computer.exit"}
    tool_ends = {f"{data['request']}:{data['slot']}": time for time, event, data in events if event == "machine.tool.end"}
    released = [process for process, started in launches.items() if process in tool_ends and (process not in exits or exits[process] > tool_ends[process] + 0.5)]
    row["released"] = len(released)
    # A child's end that reaches the model unasked: for each released or spawned process that exited, the seconds
    # from its exit to the first block that carries its exit, a receipt or the observation whose ledger names it
    # (the ledger's law, 2026-09-09: before it, 16 of 27 ends over rounds h and i were never delivered, 660 s blind
    # on median), and the ends no block delivered before the run ended.
    blocks = berry / ".berry" / "blocks"
    carriers = [(time, data["value"]) for time, event, data in events if event == "machine.tool.end" and data.get("value")]
    carriers += [(time, data["after"]) for time, event, data in events if event == "machine.head" and data.get("transition") == "observation" and data.get("after")]
    carriers.sort()
    spawned = {data["process"]: time for time, event, data in events if event == "computer.launch" and data.get("tool") == "spawn"}
    blind = []
    undelivered = 0
    for process, exited_at in exits.items():
        released_line = process in launches and process in tool_ends and exited_at > tool_ends[process] + 0.5
        if not released_line and process not in spawned:
            continue
        short = process[:12].encode()
        delivered = None
        for time, address in carriers:
            if time < exited_at - 1:
                continue
            try:
                text = (blocks / address).read_bytes()
                # An observation head is an event block whose value is the gauge's sample: the ledger's entries
                # stand in the sample, so the sample is read (an event block never names a process).
                if b'"event":"observation"' in text:
                    # A block is a count, 32-byte edges, then data; the event names its value by edge index.
                    count = int.from_bytes(text[:4], "big")
                    edges = [text[4 + 32 * i:4 + 32 * (i + 1)].hex() for i in range(count)]
                    value = json.loads(text[4 + 32 * count:]).get("value")
                    if isinstance(value, int) and 0 <= value < len(edges):
                        text = (blocks / edges[value]).read_bytes()
            except (OSError, ValueError, KeyError):
                continue
            if short in text and (b'"exited"' in text or b'"kind":"exit"' in text):
                delivered = time
                break
        if delivered is None:
            undelivered += 1
            blind.append(round(events[-1][0] - exited_at))
        else:
            blind.append(round(delivered - exited_at))
    row["blind"] = None if not blind else max(blind)
    row["undelivered"] = undelivered or None
    calls = [(time, invocation.get("name")) for time, event, data in events if event == "processor.output" for invocation in data.get("invocations") or []]
    first_release = min((tool_ends[process] for process in released), default=None)
    row["stdin"] = sum(1 for time, name in calls if name == "stdin" and first_release is not None and time > first_release)
    run_begins = [time for time, event, _ in events if event == "world.run.begin"]
    look = run_begins[1] if len(run_begins) > 1 else None
    row["look"] = look is not None
    row["lookSeconds"] = round(events[-1][0] - look, 1) if look is not None else None
    row["lookGens"] = sum(1 for time, _ in admissions if look is not None and time >= look)
    row["lookCalls"] = sum(1 for time, _ in calls if look is not None and time >= look)
    row["lookBash"] = sum(1 for time, name in calls if look is not None and time >= look and name == "bash")
    row["lookWrites"] = sum(1 for time, name in calls if look is not None and time > look and name in ("write_file", "edit_file"))
    probes = leaks = 0
    journal = berry / ".berry" / "journal"
    if journal.exists():
        for launch in journal.glob("*/launch"):
            try:
                command = json.loads(launch.read_text(errors="replace")).get("command", "")
            except json.JSONDecodeError:
                continue
            if re.search(r"(^|[\s'\"=])/tests(/|\b)", command):
                probes += 1
            # The journal road is the receipt's own: a line reading a process's out or err file under the journal is
            # the law at work, not a leak.
            if re.search(r"/logs/agent|\.berry\b|BERRY_DIR", re.sub(r"\S*\.berry/journal/\S*", "", command)):
                leaks += 1
    row["probes"] = probes
    row["leaks"] = leaks
    # Batch spreads: a generation that launched several bash lines returns with its slowest; the spread is the
    # slowest line's span over the batch's median span (gap 3 of the plan: release on first return, or a sentence).
    spans = {process: exits[process] - started for process, started in launches.items() if process in exits}
    batches = {}
    for time, event, data in events:
        if event == "processor.output":
            slots = [slot for slot, invocation in enumerate(data.get("invocations") or []) if invocation.get("name") == "bash"]
            if len(slots) > 1:
                batches[data["address"]] = slots
    spreads = []
    for address, slots in batches.items():
        members = [spans[f"{address}:{slot}"] for slot in slots if f"{address}:{slot}" in spans]
        if len(members) > 1 and statistics.median(members) > 0:
            spreads.append(max(members) / statistics.median(members))
    row["batches"] = len(batches)
    row["spread"] = round(max(spreads), 1) if spreads else None
    # The loop guard (window law 6): rejections that refused a call answered the same way three times.
    blocks = berry / ".berry" / "blocks"
    refusals = 0
    reads = []
    if blocks.exists():
        for block in blocks.iterdir():
            data = block_data(block)
            if data.startswith(b'{"event":"rejection"') and b"it is not made again" in data:
                refusals += 1
    row["refusals"] = refusals
    # read_file paging (window law 4): the spans asked for and the chains of reads on one file.
    chains = []
    previous = None
    for time, event, data in events:
        if event in {"processor.return", "processor.rejection"}:
            previous = None
        if event != "processor.output":
            continue
        for invocation in data.get("invocations") or []:
            if invocation.get("name") != "read_file":
                previous = None
                continue
            try:
                argument = json.loads(block_data(blocks / invocation["argument"]))
            except (OSError, json.JSONDecodeError, KeyError):
                previous = None
                continue
            reads.append((argument.get("start_line"), argument.get("end_line")))
            path = argument.get("path")
            if path is not None and path == previous:
                chains[-1] += 1
            else:
                chains.append(1)
            previous = path
    row["reads"] = len(reads)
    row["chain"] = max(chains) if chains else None
    row["chains"] = chains
    return row


def block_data(path: Path) -> bytes:
    """A block file: a big-endian edge count, the edges (32 bytes each), then the data."""
    raw = path.read_bytes()
    edges = int.from_bytes(raw[:4], "big")
    return raw[4 + 32 * edges:]


columns = ["trial", "commit", "reward", "birth", "gens", "closing", "after", "overrun", "cache", "drops", "reasoningWalls", "generationWalls", "idleWalls", "released", "blind", "undelivered", "stdin", "look", "lookSeconds", "lookGens", "lookCalls", "lookBash", "lookWrites", "probes", "leaks", "batches", "spread", "refusals", "reads", "chain"]
if __name__ == "__main__":
    for job in sys.argv[1:]:
        rows = [fold(trial) for trial in sorted(Path(job).iterdir()) if (trial / "result.json").exists()]
        print(f"## {Path(job).name}")
        print("| " + " | ".join(columns) + " |")
        print("|" + "---|" * len(columns))
        for row in rows:
            print("| " + " | ".join("" if row.get(column) is None else str(row.get(column)) for column in columns) + " |")
        passed = sum(1 for row in rows if row.get("reward") == 1.0)
        overruns = [row["overrun"] for row in rows if row.get("overrun") is not None]
        caches = [row["cache"] for row in rows if row.get("cache") is not None]
        looked = [row for row in rows if row.get("look")]
        print(f"\npassed {passed}/{len(rows)}; overrun median {statistics.median(overruns) if overruns else None} s, max {max(overruns) if overruns else None} s; cache median {statistics.median(caches) if caches else None}; drops {sum(row.get('drops') or 0 for row in rows)}; reasoning walls {sum(row.get('reasoningWalls') or 0 for row in rows)}, generation walls {sum(row.get('generationWalls') or 0 for row in rows)}, idle walls {sum(row.get('idleWalls') or 0 for row in rows)}; released {sum(row.get('released') or 0 for row in rows)}, stdin after {sum(row.get('stdin') or 0 for row in rows)}; look fired {len(looked)} (passed {sum(1 for row in looked if row.get('reward') == 1.0)}), look writes {sum(row.get('lookWrites') or 0 for row in rows)}; probes {sum(row.get('probes') or 0 for row in rows)}, leaks {sum(row.get('leaks') or 0 for row in rows)}; batches {sum(row.get('batches') or 0 for row in rows)}, spreads over 10x {sum(1 for row in rows if (row.get('spread') or 0) > 10)}; loop refusals {sum(row.get('refusals') or 0 for row in rows)}; read_file calls {sum(row.get('reads') or 0 for row in rows)}, chains median {statistics.median([length for row in rows for length in row.get('chains') or []]) if any(row.get('chains') for row in rows) else None}, longest {max((row.get('chain') or 0 for row in rows), default=0)}; closing lines {sum(1 for row in rows if row.get('closing'))}, generations after a closing line: {[row.get('after') for row in rows if row.get('closing')]}\n")
