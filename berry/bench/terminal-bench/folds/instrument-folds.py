"""Folds over the instruments of the measurement package: the cycle's seconds by owner (machine.cycle), the window's
anatomy and the prefix that stands from one window to the next (machine.window), and the stream's progress
(model.stream.end firstEventMs, maxGapMs, visibleChars). One row per trial, then the run's totals. Usage:
instrument-folds.py <results dir>.
Cycle model/tools seconds cover closed measured cycles, excluding terminal and
unclosed cycles; overlapping computations are not an additive wall-clock partition.
"""
import glob, json, os, sys

def pct(values, q):
    if not values:
        return None
    values = sorted(values)
    return values[min(len(values) - 1, int(q * len(values)))]

def fold(trial):
    log = os.path.join(trial, "agent", "berry", "berry.log")
    if not os.path.exists(log):
        return None
    cycles, windows, streams = [], [], []
    with open(log, errors="replace") as stream:
        for line in stream:
            if not line.startswith("{"):
                continue
            try:
                x = json.loads(line)
            except Exception:
                continue
            k = x.get("event"); d = x.get("data") or {}
            if k == "machine.cycle":
                cycles.append(d)
            elif k == "machine.window":
                windows.append(d)
            elif k == "model.stream.end":
                streams.append(d)
    # Compare only explicitly attributed windows. Legacy global prefixes cannot establish a per-computation
    # change, let alone lost history. A changed projection does not delete a Block.
    breaks = 0
    unknown = 0
    previous = {}
    for cur in windows:
        request = cur.get("request")
        if request is None:
            unknown += 1
            continue
        key = (cur.get("run"), request)
        prev = previous.get(key)
        previous[key] = cur
        if prev is None:
            continue
        if cur["stable"] < prev["messages"] - 1:
            breaks += 1
    last = windows[-1]["bytes"] if windows else {}
    total = sum(last.values()) or 1
    firsts = [s["firstEventMs"] for s in streams if s.get("firstEventMs") is not None]
    gaps = [s["maxGapMs"] for s in streams if s.get("maxGapMs") is not None]
    return {
        "task": os.path.basename(trial).split("__")[0],
        "cycles": len(cycles),
        "overhead_p50": pct([c["overheadMs"] for c in cycles], 0.5),
        "overhead_max": max((c["overheadMs"] for c in cycles), default=None),
        "overhead_total_s": round(sum(c["overheadMs"] for c in cycles) / 1000, 1),
        "cycle_model_s": round(sum(c["modelMs"] for c in cycles) / 1000),
        "cycle_tools_s": round(sum(c["toolsMs"] for c in cycles) / 1000),
        "windows": len(windows),
        "breaks": breaks,
        "unattributed_windows": unknown,
        "receipts_share": round(100 * last.get("receipts", 0) / total),
        "words_share": round(100 * (last.get("words", 0) + last.get("calls", 0)) / total),
        "system_share": round(100 * last.get("system", 0) / total),
        "first_event_p50": pct(firsts, 0.5),
        "first_event_p90": pct(firsts, 0.9),
        "max_gap_p90": pct(gaps, 0.9),
        "max_gap_max": max(gaps, default=None),
        "silent_over_60s": sum(1 for g in gaps if g > 60000),
    }

def main(results):
    rows = [r for r in (fold(t) for t in sorted(glob.glob(os.path.join(results, "*")))) if r and r["cycles"]]
    print(f"## {os.path.basename(results.rstrip('/'))}: instruments over {len(rows)} trials")
    print("| task | cycles | overhead p50 ms | max | total s | cycle model s | cycle tools s | windows | prefix changes | unattributed windows | receipts % | words % | system % | first event p50/p90 ms | max gap p90/max ms | silent >60 s |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        print(f"| {r['task']} | {r['cycles']} | {r['overhead_p50']} | {r['overhead_max']} | {r['overhead_total_s']} | {r['cycle_model_s']} | {r['cycle_tools_s']} | {r['windows']} | {r['breaks']} | {r['unattributed_windows']} | {r['receipts_share']} | {r['words_share']} | {r['system_share']} | {r['first_event_p50']}/{r['first_event_p90']} | {r['max_gap_p90']}/{r['max_gap_max']} | {r['silent_over_60s']} |")
    if rows:
        print(f"\noverhead total {round(sum(r['overhead_total_s'] for r in rows))} s over {sum(r['cycles'] for r in rows)} measured cycles; prefix changes {sum(r['breaks'] for r in rows)}; unattributed windows {sum(r['unattributed_windows'] for r in rows)}; streams silent over 60 s {sum(r['silent_over_60s'] for r in rows)}; model, tool and computation spans may overlap; prefix changes are not lost history")

if __name__ == "__main__":
    main(sys.argv[1])
