"""Folds over generations: what hidden reasoning costs, what cuts and walls cut, and what followed them.

Reads each trial's agent/berry/berry.log. Usage: python3 folds/generation-folds.py results/<job>...

Per job: generations completed with visible output (a mechanical label: a text or a call arrived; not progress, not
correctness) and their hidden time before the first visible item (the reasoning wall's fold) and output tokens (the
output limit's fold); cuts by the output limit split by channel (nothing visible, words, a call); walls the adapter
made (reasoning_wall, generation_wall); seconds lost in cuts and walls; and the generation that followed each wall
or cut within the same computation (paired by the request identity the diagnostics carry, never by file order, since
a child's generations interleave with its parent's), with its duration. These numbers decide
BERRY_REASONING_CEILING_MS, BERRY_REASONING_SHARE and BERRY_MAX_OUTPUT.
"""
import collections
import json
import statistics
import sys
from pathlib import Path

WALLS = ("reasoning_wall", "generation_wall")


def pct(values, share):
    values = sorted(values)
    return round(values[min(len(values) - 1, int(share * (len(values) - 1)))], 1) if values else None


def sequence(log: Path):
    """The stream ends and generation ends of one tape, in order, each with the request (the computation) it belongs to."""
    out = []
    for line in log.read_text(errors="replace").splitlines():
        if '"model.stream.end"' in line:
            record = json.loads(line)
            data = record["data"]
            out.append(("end", data.get("end"), data.get("visibleMs"), data.get("ms", 0), record.get("request")))
        elif '"model.generate.end"' in line:
            record = json.loads(line)
            data = record["data"]
            usage = data.get("usage") or {}
            out.append(("gen", data.get("status"), data.get("ms", 0), bool(data.get("calls")), data.get("textBytes", 0) > 0, usage, record.get("request")))
    return out


def same(item, request):
    """Whether an item belongs to the request; an item without one is unknown and never paired."""
    return request is not None and item[-1] == request


for job in sys.argv[1:]:
    hidden, outputs = [], []
    channels = collections.Counter()
    channel_ms = collections.Counter()
    walls = collections.Counter()
    wall_ms = collections.Counter()
    after = {kind: collections.Counter() for kind in ("cut", "wall")}
    after_ms = {kind: [] for kind in ("cut", "wall")}
    visible = 0
    unpaired = 0
    label = lambda generation: "completed with visible output" if generation[1] == "completed" and (generation[3] or generation[4]) else (generation[1] or "unknown")
    for log in sorted(Path(job).glob("*/agent/berry/berry.log")):
        items = sequence(log)
        for index, item in enumerate(items):
            request = item[-1]
            if item[0] == "end":
                kind = item[1]
                if kind in WALLS:
                    walls[kind] += 1
                    wall_ms[kind] += item[3]
                    following = [held for held in items[index + 1:] if held[0] == "gen" and same(held, request)]
                    # following[0] is the walled generation's own end; the next one of the same computation is what the wall bought.
                    if request is None:
                        unpaired += 1
                    elif len(following) >= 2:
                        after["wall"][label(following[1])] += 1
                        after_ms["wall"].append(following[1][2] / 1000)
                elif kind == "response.completed":
                    following = next((held for held in items[index + 1:] if held[0] == "gen" and same(held, request)), None)
                    if following is not None and following[1] == "completed" and (following[3] or following[4]) and item[2] is not None:
                        hidden.append(item[2] / 1000)
                continue
            status, ms, called, spoke, usage = item[1], item[2], item[3], item[4], item[5]
            if status == "completed":
                if called or spoke:
                    visible += 1
                    if usage.get("outputTokens"):
                        outputs.append(usage["outputTokens"])
            elif status == "incomplete":
                ended = next((held for held in reversed(items[:index]) if held[0] == "end" and same(held, request)), None)
                if ended is None or ended[1] in WALLS:
                    continue
                channel = "call" if called else "words" if spoke else "nothing visible"
                channels[channel] += 1
                channel_ms[channel] += ms
                following = next((held for held in items[index + 1:] if held[0] == "gen" and same(held, request)), None)
                if request is None:
                    unpaired += 1
                elif following is not None:
                    after["cut"][label(following)] += 1
                    after_ms["cut"].append(following[2] / 1000)
    print(f"## {Path(job).name}")
    print(f"generations completed with visible output {visible}; hidden time before the first visible item, s: median {pct(hidden, .5)}, p90 {pct(hidden, .9)}, p95 {pct(hidden, .95)}, p99 {pct(hidden, .99)}, max {pct(hidden, 1)}, over 60 s {sum(1 for value in hidden if value > 60)}, over 120 s {sum(1 for value in hidden if value > 120)}")
    print(f"output tokens of those generations: median {pct(outputs, .5)}, p95 {pct(outputs, .95)}, p99 {pct(outputs, .99)}, max {pct(outputs, 1)}, over 16384: {sum(1 for value in outputs if value > 16384)}")
    if unpaired:
        print(f"unknown: {unpaired} walls or cuts without a request identity were not paired")
    print(f"output-limit cuts by channel: {dict(channels)}; seconds lost {{{', '.join(f'{key}: {round(value / 1000)}' for key, value in channel_ms.items())}}}")
    print(f"walls: {dict(walls)}; seconds spent {{{', '.join(f'{key}: {round(value / 1000)}' for key, value in wall_ms.items())}}}")
    for kind in ("wall", "cut"):
        print(f"the generation after a {kind}: {dict(after[kind])}; its median s {pct(after_ms[kind], .5)}, p90 {pct(after_ms[kind], .9)}")
    print()
