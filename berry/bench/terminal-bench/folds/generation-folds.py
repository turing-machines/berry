"""Folds over generations: what hidden reasoning costs, what cuts and walls cut, and what followed them.

Reads each trial's agent/berry/berry.log. Usage: python3 folds/generation-folds.py results/<job>...

Per job: productive generations (completed, with a visible item) and their hidden time before the first visible
item (the reasoning wall's fold) and output tokens (the output limit's fold); cuts by the output limit split by
channel (nothing visible, words, a call); walls the adapter made (reasoning_wall, generation_wall); seconds lost in
cuts and walls; and the generation that followed each wall or cut, productive or not, with its duration. These
numbers decide BERRY_REASONING_CEILING_MS, BERRY_REASONING_SHARE and BERRY_MAX_OUTPUT.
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
    """The stream ends and generation ends of one tape, in order."""
    out = []
    for line in log.read_text(errors="replace").splitlines():
        if '"model.stream.end"' in line:
            data = json.loads(line)["data"]
            out.append(("end", data.get("end"), data.get("visibleMs"), data.get("ms", 0)))
        elif '"model.generate.end"' in line:
            data = json.loads(line)["data"]
            usage = data.get("usage") or {}
            out.append(("gen", data.get("status"), data.get("ms", 0), bool(data.get("calls")), data.get("textBytes", 0) > 0, usage))
    return out


for job in sys.argv[1:]:
    hidden, outputs = [], []
    channels = collections.Counter()
    channel_ms = collections.Counter()
    walls = collections.Counter()
    wall_ms = collections.Counter()
    after = {kind: collections.Counter() for kind in ("cut", "wall")}
    after_ms = {kind: [] for kind in ("cut", "wall")}
    productive = 0
    for log in sorted(Path(job).glob("*/agent/berry/berry.log")):
        items = sequence(log)
        for index, item in enumerate(items):
            if item[0] == "end":
                kind = item[1]
                if kind in WALLS:
                    walls[kind] += 1
                    wall_ms[kind] += item[3]
                    following = [held for held in items[index + 1:] if held[0] == "gen"]
                    # following[0] is the walled generation's own end; the next one is what the wall bought.
                    if len(following) >= 2:
                        after["wall"]["productive" if following[1][1] == "completed" and (following[1][3] or following[1][4]) else following[1][1]] += 1
                        after_ms["wall"].append(following[1][2] / 1000)
                elif kind == "response.completed":
                    following = next((held for held in items[index + 1:] if held[0] == "gen"), None)
                    if following is not None and following[1] == "completed" and (following[3] or following[4]) and item[2] is not None:
                        hidden.append(item[2] / 1000)
                continue
            status, ms, called, spoke, usage = item[1], item[2], item[3], item[4], item[5]
            if status == "completed":
                if called or spoke:
                    productive += 1
                    if usage.get("outputTokens"):
                        outputs.append(usage["outputTokens"])
            elif status == "incomplete" and index > 0 and items[index - 1][0] == "end" and items[index - 1][1] not in WALLS:
                channel = "call" if called else "words" if spoke else "nothing visible"
                channels[channel] += 1
                channel_ms[channel] += ms
                following = [held for held in items[index + 1:] if held[0] == "gen"]
                if following:
                    after["cut"]["productive" if following[0][1] == "completed" and (following[0][3] or following[0][4]) else following[0][1]] += 1
                    after_ms["cut"].append(following[0][2] / 1000)
    print(f"## {Path(job).name}")
    print(f"productive generations {productive}; hidden time before the first visible item, s: median {pct(hidden, .5)}, p90 {pct(hidden, .9)}, p95 {pct(hidden, .95)}, p99 {pct(hidden, .99)}, max {pct(hidden, 1)}, over 60 s {sum(1 for value in hidden if value > 60)}, over 120 s {sum(1 for value in hidden if value > 120)}")
    print(f"output tokens of productive generations: median {pct(outputs, .5)}, p95 {pct(outputs, .95)}, p99 {pct(outputs, .99)}, max {pct(outputs, 1)}, over 16384: {sum(1 for value in outputs if value > 16384)}")
    print(f"output-limit cuts by channel: {dict(channels)}; seconds lost {{{', '.join(f'{key}: {round(value / 1000)}' for key, value in channel_ms.items())}}}")
    print(f"walls: {dict(walls)}; seconds spent {{{', '.join(f'{key}: {round(value / 1000)}' for key, value in wall_ms.items())}}}")
    for kind in ("wall", "cut"):
        print(f"the generation after a {kind}: {dict(after[kind])}; its median s {pct(after_ms[kind], .5)}, p90 {pct(after_ms[kind], .9)}")
    print()
