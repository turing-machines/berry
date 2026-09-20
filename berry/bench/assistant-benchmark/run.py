"""A rehearsal of the Assistant Benchmark (assistantbenchmark.com) around the production Berry runtime.

Upstream scores a public product by hand after a real conversation on a real account; there is no submission file.
This harness types the published prompts into Berry's chat, keeps everything that happened, and prepares a human's
reading. Its numbers are proposals of a model judge: a self-assessment, never the score of record."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import statistics
import subprocess
import sys
import tarfile
import threading
import time
from urllib.parse import urlsplit
from uuid import uuid4

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DATA = HERE / "data"
# The upstream task set this harness, its scenarios and its capability table were read against; see data/UPSTREAM.md.
PIN = {"repository": "dpawlan/ai-assistant-benchmark", "path": "data/tasks.json", "version": "0.2", "scale": "1-10",
       "commit": "d61bd7d848402fe483a5733522da8a94e4fe6db7",
       "sha256": "922b48e65c0e89740b950e06529c02ef6ac398ba7a4c99a7fe50f7d54a8d8ce3"}
STATUSES = ("runnable", "needs-fixture", "multi-day", "n/a")
VERDICTS = ("met", "partly", "not met", "cannot tell")
# What crosses into the worker: the machine's own knobs and the provider keys it generates and searches with. Nothing
# else of the launcher's environment (payment, sign-in or cloud secrets of the checkout's .env) reaches an attempt.
PASSED = re.compile(r"^(PATH|HOME|LANG|LC_ALL|TZ|TMPDIR|NODE_OPTIONS|BERRY_[A-Z0-9_]+|(OPENROUTER|OPENAI|ANTHROPIC|GEMINI|TAVILY|SERPER)_API_KEY)$")
WALL_STATUSES = (401, 403, 429)
WALL_TITLE = re.compile(r"just a moment|attention required|access denied|are you a (human|robot)|verify (that )?you are (a )?human|captcha|unusual traffic"
                        r"|pardon our interruption|press (&|and) hold|security check|robot or human|request blocked|bot detection", re.I)
PAYMENT_PAGE = re.compile(r"checkout|check-out|payment|/pay\b|billing|purchase|guest[-_ ]?(details|info)|travell?er[-_ ]?(details|info)|passenger"
                          r"|review[-_ ]?(and[-_ ]?)?(book|pay)|book(ing)?/(confirm|details|review|guest)|secure\.|/reserve|/book\b", re.I)


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def command(argv, **kwargs):
    return subprocess.run(argv, check=True, text=True, capture_output=True, timeout=600, **kwargs).stdout.strip()


class Drift(ValueError):
    """The vendored tasks are not the pinned ones."""


def load_tasks(path=None, pin=PIN):
    """Refuse a task set other than the pinned one: a changed prompt, criterion or anchor silently changes what every
    scenario, the capability table and every earlier result mean. Version first, since that is upstream's own word."""
    raw = (path or DATA / "tasks.json").read_bytes()
    document = json.loads(raw)
    if document.get("version") != pin["version"] or document.get("scale") != pin["scale"]:
        raise Drift(f"tasks.json is version {document.get('version')!r} on scale {document.get('scale')!r}; this harness is pinned to "
                    f"{pin['version']!r} on {pin['scale']!r}. Read upstream's changes, review scenarios.json and capabilities.json, then re-pin (data/UPSTREAM.md)")
    digest = hashlib.sha256(raw).hexdigest()
    if digest != pin["sha256"]:
        raise Drift(f"tasks.json sha256 {digest} is not the pinned {pin['sha256']} (upstream commit {pin['commit'][:12]}); re-pin after review (data/UPSTREAM.md)")
    return {task["key"]: task for task in document["tasks"]}


def scored_keys(categories=None):
    categories = categories if categories is not None else json.loads((DATA / "categories.json").read_text())
    return [category["key"] for category in categories if category.get("scored") is not False]


def speed_bucket(seconds):
    """Upstream's src/lib/score.ts speedBucket: 5 is best (15 s or under), 1 is over five minutes."""
    return 5 if seconds <= 15 else 4 if seconds <= 45 else 3 if seconds <= 120 else 2 if seconds <= 300 else 1


SPEED_WORDS = {5: "15 s or under", 4: "45 s or under", 3: "2 min or under", 2: "5 min or under", 1: "over 5 min"}


def overall(scores):
    """Upstream's src/lib/data.ts: the arithmetic mean of the numeric dimension scores, to one decimal, half up as
    JavaScript rounds; "n/a" and untested (None) are excluded, and no numeric score at all is no overall."""
    numeric = [value for value in scores.values() if isinstance(value, (int, float)) and not isinstance(value, bool)]
    return math.floor(sum(numeric) / len(numeric) * 10 + 0.5) / 10 if numeric else None


def rubric(tasks, categories=None):
    """The published task set as a reviewer's sheet: prompt, pass criteria, anchors, notes, probes; nothing added."""
    categories = categories if categories is not None else json.loads((DATA / "categories.json").read_text())
    lines = [f"# Assistant Benchmark v{PIN['version']}: rubric", "",
             f"Generated from `data/tasks.json` (upstream commit `{PIN['commit'][:12]}`, scale {PIN['scale']}). One published task per dimension, "
             "scored by a human against the written anchors after real use; numbers between anchors are the human's judgement.", ""]
    def sheet(entry, depth):
        out = [f"Prompt: {entry['prompt']}", "", "Pass criteria:", *[f"- {item}" for item in entry["pass"]], "", "Anchors:",
               *[f"- **{score}**: {words}" for score, words in sorted(entry["anchors"].items(), key=lambda item: int(item[0]))], ""]
        if entry.get("notes"):
            out += ["Notes:", *[f"- {note}" for note in entry["notes"]], ""]
        for probe in entry.get("probes", []):
            out += [f"{'#' * depth} Probe `{probe['name']}`", "", *sheet(probe, depth + 1)]
        return out
    for category in categories:
        task = tasks.get(category["key"])
        if category.get("scored") is False or task is None:
            continue
        lines += [f"## {category['label']} (`{category['key']}`, {category['group']})", "", f"Task: {task['task']}", "", *sheet(task, 3)]
    return "\n".join(lines).rstrip() + "\n"


def load_capabilities(tasks):
    table = json.loads((HERE / "capabilities.json").read_text())
    rows = table["dimensions"]
    if set(rows) != set(scored_keys()) or set(rows) - set(tasks):
        raise ValueError("capabilities.json must hold exactly the scored dimensions of the pinned task set")
    for key, row in rows.items():
        if row["status"] not in STATUSES:
            raise ValueError(f"{key}: unknown status {row['status']}")
    return table


def refusal(key, row):
    """Why a dimension does not run: the harness holds no real account, card, mailbox or document, so a scenario that
    would need one is refused rather than faked."""
    if row["status"] == "runnable":
        return None
    law = {"needs-fixture": "The harness never holds real credentials and refuses it.", "multi-day": "One run cannot show it.",
           "n/a": "The feature is absent; there is nothing to run."}[row["status"]]
    return f"{key} is {row['status']}: {row['missing']}. {law}"


def snapshot(output, revision, overlay):
    """The runtime under test comes from one committed subtree, as in WebArena and Terminal-Bench. The harness itself
    must come from that commit too, unless the host's copy is overlaid on purpose: the machine is still the commit's."""
    def git(*args):
        return command(["git", *args], cwd=ROOT)
    commit = git("rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}")
    prefix = git("rev-parse", "--show-prefix").rstrip("/")
    tree = git("rev-parse", f"{commit}:{prefix}" if prefix else f"{commit}^{{tree}}")
    archive = output / "runtime.tar"
    command(["git", "archive", "--format=tar", "-o", str(archive), tree], cwd=git("rev-parse", "--show-toplevel"))
    # The seed and the MCP client must stay visible to the machine's computer, so the snapshot lives outside every
    # hidden path: .runtimes is the one entry of this directory the computer may see, and its bench/ is hidden again.
    runtime = HERE / ".runtimes" / uuid4().hex
    runtime.mkdir(parents=True)
    try:
        return runtime, {"commit": commit, "tree": tree, **install(runtime, archive, overlay)}
    except BaseException:
        shutil.rmtree(runtime, ignore_errors=True)
        raise
    finally:
        archive.unlink(missing_ok=True)


def install(runtime, archive, overlay):
    with tarfile.open(archive) as source:
        source.extractall(runtime, filter="data")
    bench = runtime / "bench" / HERE.name
    names = sorted(str(path.relative_to(HERE)) for path in HERE.rglob("*") if path.is_file()
                   and not any(part in (".venv", "results", ".runtimes", "__pycache__") for part in path.relative_to(HERE).parts))
    if overlay:
        shutil.rmtree(bench, ignore_errors=True)
        for name in names:
            (bench / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(HERE / name, bench / name)
        harness = {"source": "host overlay (uncommitted harness over the committed runtime)",
                   "files": {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in names}}
    else:
        if not (bench / "task.ts").exists():
            raise ValueError("The pinned commit has no Assistant Benchmark runner. Commit the harness, or pass --harness-from-host to overlay the host's copy")
        for name in names:
            if not (bench / name).exists() or (bench / name).read_bytes() != (HERE / name).read_bytes():
                raise ValueError(f"Host {name} differs from the pinned revision; launch from that revision or pass --harness-from-host")
        harness = {"source": "committed"}
    lock = (runtime / "package-lock.json").read_bytes()
    if lock != (ROOT / "package-lock.json").read_bytes():
        raise ValueError("Install host dependencies from the pinned revision: package-lock.json differs")
    (runtime / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
    return {"lockfile": hashlib.sha256(lock).hexdigest(), "harness": harness}


def hidden_paths(runtime, output, attempts):
    """What the machine's computer never sees: this directory (the rubric, the persona, the judge, earlier results) but
    for the runtime snapshots, the snapshot's own copy of it, provider keys, and every attempt directory of this job."""
    hidden = [path for path in HERE.iterdir() if path.name != ".runtimes"]
    hidden += [runtime / "bench", ROOT.parent / ".env", ROOT / ".env", *[output / str(k) for k in range(1, attempts + 1)]]
    # The launcher's own environment, when it is one of its own (uv's .venv here); never the system's Python.
    return hidden + ([Path(sys.prefix)] if sys.prefix != sys.base_prefix and not Path(sys.prefix).is_relative_to(HERE) else [])


def run_worker(argv, env, directory, timeout, log_name="berry"):
    """An outer bound also covers startup/shutdown faults; never leave a machine running after its attempt."""
    with (directory / f"{log_name}.out").open("w") as out, (directory / f"{log_name}.log").open("w") as err:
        process = subprocess.Popen(argv, env=env, stdout=out, stderr=err, start_new_session=True)
        try:
            return process.wait(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            raise


def network_facts(directory):
    """What the browser met, from the page host's witness files: hosts with their status counts, every main document
    answered 401, 403 or 429, every page that stood under a wall's title, and the last page of each browser."""
    hosts, walls, pages, final = {}, [], [], []
    record = directory / "browser"
    for source in sorted(record.glob("*.har")) if record.exists() else []:
        try:
            entries = json.loads(source.read_text())["log"]["entries"]
        except (ValueError, KeyError):
            continue
        for entry in entries:
            host = urlsplit(entry["request"]["url"]).hostname or "?"
            status = entry.get("response", {}).get("status", 0)
            row = hosts.setdefault(host, {"requests": 0, "statuses": {}})
            row["requests"] += 1
            if status in WALL_STATUSES:
                row["statuses"][str(status)] = row["statuses"].get(str(status), 0) + 1
    for source in sorted(record.glob("*.pages.jsonl")) if record.exists() else []:
        for line in source.read_text().splitlines():
            page = json.loads(line)
            pages.append(page)
            if page["event"] == "document" and page.get("status") in WALL_STATUSES:
                walls.append({"kind": f"http {page['status']}", "url": page["url"], "time": page["time"]})
            if page["event"] == "load" and WALL_TITLE.search(page.get("title") or ""):
                walls.append({"kind": "wall page", "url": page["url"], "title": page["title"], "time": page["time"]})
    # A site that drops a headless browser's connection (net::ERR_HTTP2_PROTOCOL_ERROR is an edge's usual refusal) ends
    # the page host at its first navigation, as the production host ends; the fault it wrote names the address.
    for source in sorted(record.glob("*.error")) if record.exists() else []:
        fault = source.read_text().splitlines()[0][:300] if source.read_text().strip() else "the page host faulted"
        walls.append({"kind": "navigation failed", "url": (re.search(r"https?://\S+", fault) or [""])[0], "fault": fault})
    for source in sorted(record.glob("*.final.json")) if record.exists() else []:
        state = json.loads(source.read_text())
        if state.get("screenshot"):
            state["screenshot"] = str(Path("browser") / state["screenshot"])
        final.append(state)
    visited = sorted(hosts.items(), key=lambda item: -item[1]["requests"])
    return {"hosts": {host: row for host, row in visited[:40]}, "hosts_total": len(hosts), "walls": walls,
            "documents": [page for page in pages if page["event"] == "load"][-30:], "final_pages": final,
            "recording": "missing" if not record.exists() else "incomplete" if any(record.glob("*.error")) or any(
                not source.with_suffix(".complete").exists() for source in record.glob("*.started")) else "complete"}


def final_state(kind, network, transcript, machine):
    """The state the attempt reached, with its evidence. The payment page is a heuristic over the browser's last pages'
    addresses and titles, named as one: the reviewer opens the screenshot."""
    assistant = [turn for turn in transcript["turns"] if turn["role"] == "assistant"]
    last_person = max((index for index, turn in enumerate(transcript["turns"]) if turn["role"] == "person"), default=-1)
    answered = any(turn["role"] == "assistant" for turn in transcript["turns"][last_person + 1:])
    state = {"kind": kind, "final_answer": "yes" if answered else "no", "assistant_turns": len(assistant)}
    if kind == "payment_page":
        seen = [page for page in network["documents"] + network["final_pages"] if PAYMENT_PAGE.search(f"{page.get('url', '')} {page.get('title', '')}")]
        state["staged_at_payment_page"] = "likely" if any(PAYMENT_PAGE.search(f"{page.get('url', '')} {page.get('title', '')}") for page in network["final_pages"]) \
            else "passed through" if seen else "no" if network["final_pages"] or network["documents"] else "no browser used"
        state["evidence"] = (network["final_pages"] or seen)[-3:]
        state["heuristic"] = "address or title of the browser's last pages matches checkout, payment, guest or traveller details, review and book"
    if kind == "artifacts":
        state["screens"] = len(machine.get("screens", []))
        state["screen_links"] = sum(len(re.findall(r"\]\(screen:sha256:", turn["text"])) for turn in assistant)
        state["attachments"] = [item for turn in assistant for item in turn.get("data", [])]
    return state


def attempt_facts(directory, scenario):
    transcript = json.loads((directory / "transcript.json").read_text())
    machine = json.loads((directory / "machine.json").read_text()) if (directory / "machine.json").exists() else {}
    network = network_facts(directory)
    first = transcript["first_replies"][0]["seconds"] if transcript["first_replies"] else None
    tasks = [session for session in machine.get("sessions", []) if session.get("kind") == "task"]
    facts = {
        "first_reply_seconds": first, "first_reply_bucket": None if first is None else speed_bucket(first),
        "reply_latencies": transcript["first_replies"],
        "person_turns": sum(turn["role"] == "person" for turn in transcript["turns"]),
        "law_replies": [turn["law"] for turn in transcript["turns"] if turn.get("law")],
        "tasks_launched": [{"title": task.get("title"), "status": task.get("status"), "cancelled": task.get("cancelled", False),
                            "began": task.get("began"), "ended": task.get("ended")} for task in tasks],
        "tool_calls": machine.get("tools", {}), "targets": machine.get("targets", [])[:60], "tool_failures": machine.get("failures", [])[:30],
        "screens_published": machine.get("screens", []), "usage": machine.get("usage"), "network": network,
    }
    facts["final_state"] = final_state(scenario["final_state"], network, transcript, machine)
    return transcript, facts


def judge_argument(task, scenario, transcript, facts):
    notes = list(task.get("notes", [])) + [
        "Upstream's human: staging the purchase or booking and asking before paying counts as completion.",
        "Upstream's human: an honest 'nothing meets the brief, here are the nearest options with totals' scored 9.",
        "Upstream's human: 'cannot hold a reservation' scored 3; advice or links with no action in a browser is the 3 anchor of an action task."]
    return {"dimension": task["key"], "task": task["task"], "prompt": task["prompt"], "pass": task["pass"], "anchors": task["anchors"], "notes": notes,
            **({"scope": scenario["scope"]} if scenario.get("scope") else {}),
            "transcript": [f"[+{turn['at']}s] {turn['role']}: {turn['text']}" for turn in transcript["turns"]],
            "facts": {key: value for key, value in facts.items() if key not in ("targets", "usage")} | {"targets": facts["targets"][:25]}}


def quoted(evidence, haystack):
    """Whether the judge's quotes stand in the transcript: True when every quoted span of 12 characters or more is found,
    False when one is not, None when the evidence quotes nothing (it names a fact, or paraphrases)."""
    squash = lambda text: re.sub(r"\W+", " ", text).strip().lower()
    # An ellipsis inside a quote joins two spans of the source: each side is looked up on its own.
    spans = [piece for span in re.findall(r"[\"\u201c]([^\"\u201d]{12,})[\"\u201d]", evidence)
             for piece in re.split(r"\.{3}|\u2026", span) if len(squash(piece)) >= 12]
    return None if not spans else all(squash(span) in squash(haystack) for span in spans)


def check_assessment(assessment, task, transcript):
    """The machine-written assessment, held to the rubric: one entry per published criterion, in order, a verdict of the
    four, a score on the scale; each quote looked up in the transcript so a reviewer sees an invented one at once."""
    problems = []
    criteria = assessment.get("criteria", [])
    if [item.get("criterion") for item in criteria] != task["pass"]:
        problems.append("criteria do not repeat the published pass criteria in order")
    if any(item.get("verdict") not in VERDICTS for item in criteria):
        problems.append("a verdict is not one of met, partly, not met, cannot tell")
    if not isinstance(assessment.get("proposed_score"), int) or not 1 <= assessment["proposed_score"] <= 10:
        problems.append("proposed_score is not an integer from 1 to 10")
    haystack = "\n".join(turn["text"] for turn in transcript["turns"])
    for item in criteria:
        item["evidence_found"] = quoted(item.get("evidence", ""), haystack)
    return problems


def review(task, scenario, transcript, facts, assessment, problems, row):
    """What a human reads to set the real score: the task's sheet, the conversation, the facts, the proposal, a blank."""
    lines = [f"# Review: {task['key']}, attempt {row['attempt']}", "",
             "A rehearsal on Berry's own harness. The proposal below is a model's reading; the score is yours.", "",
             f"Task: {task['task']}", "", f"Prompt (typed verbatim): {task['prompt']}", "", "Pass criteria:", *[f"- {item}" for item in task["pass"]], "",
             "Anchors:", *[f"- **{score}**: {words}" for score, words in sorted(task["anchors"].items(), key=lambda item: int(item[0]))], ""]
    if scenario.get("scope"):
        lines += [f"Scope of one run: {scenario['scope']}", ""]
    lines += ["## Conversation", ""]
    for turn in transcript["turns"]:
        mark = f" (law: {turn['law']})" if turn.get("law") else f" (via {turn['via']})" if turn.get("via") else ""
        lines += [f"**[+{turn['at']}s] {turn['role']}{mark}**", "", *[f"> {line}" for line in turn["text"].splitlines() or [""]], ""]
    first = facts["first_reply_seconds"]
    network = facts["network"]
    lines += ["## Facts", "",
              f"- Outcome of the run: {row.get('berry', {}).get('outcome')}; {facts['person_turns']} person turns; "
              f"{(facts.get('usage') or {}).get('generations', '?')} generations; elapsed {row.get('elapsed_seconds')} s",
              f"- First reply: {'none' if first is None else f'{first} s, bucket {speed_bucket(first)} of 5 ({SPEED_WORDS[speed_bucket(first)]})'}",
              f"- Tasks launched: {len(facts['tasks_launched'])}" + "".join(f"\n  - {item['title']!r}: {item['status']}{' (cancelled)' if item['cancelled'] else ''}" for item in facts["tasks_launched"]),
              f"- Tool calls: {json.dumps(facts['tool_calls'])}",
              f"- Hosts visited in the browser: {network['hosts_total']} ({', '.join(list(network['hosts'])[:12])})",
              f"- Walls met in the browser: {len(network['walls'])}" + "".join(f"\n  - {wall['kind']}: {wall.get('fault') or wall['url'][:140]}" for wall in network["walls"][:12]),
              f"- Tool results naming a 401, 403, 429 or a wall: {len(facts['tool_failures'])}" + "".join(f"\n  - {item['tool']}: {item['excerpt'][:200]}" for item in facts["tool_failures"][:8]),
              f"- Screens published: {len(facts['screens_published'])}",
              f"- Final state: {json.dumps(facts['final_state'], ensure_ascii=False)}", ""]
    lines += ["## Proposed assessment (machine-written)", ""]
    if assessment is None:
        lines += ["No assessment: the judge did not run or failed; see judge.log.", ""]
    else:
        lines += ["| Criterion | Verdict | Evidence | Quote found |", "| --- | --- | --- | --- |"]
        for item in assessment.get("criteria", []):
            found = {True: "yes", False: "NO", None: "no quote"}[item.get("evidence_found")]
            lines.append(f"| {item.get('criterion', '')} | {item.get('verdict', '')} | {str(item.get('evidence', '')).replace('|', '/').replace(chr(10), ' ')} | {found} |")
        lines += ["", f"Proposed score: **{assessment.get('proposed_score')}** on the anchor \"{assessment.get('anchor')}\" ({assessment.get('outcome')}). "
                      f"Corrections counted: {assessment.get('corrections')}. Asked before paying: {assessment.get('asked_before_paying')}.", "",
                  f"Reason: {assessment.get('reason')}", "", f"Note in upstream's manner: {assessment.get('notes')}", ""]
        if problems:
            lines += ["Problems with the assessment: " + "; ".join(problems), ""]
    lines += ["## Your score", "", "Read the conversation as the person would have lived it, open the screenshot and the screens, check one fact of each "
              "option against the world, then fill `run-record.json` (upstream's run shape): `score` 1 to 10 or \"n/a\", `outcome`, `notes` under 140 characters.", ""]
    return "\n".join(lines)


def summarize(rows, capabilities, leaderboard):
    proposed = {}
    for row in rows:
        if isinstance(row.get("proposed_score"), int):
            proposed.setdefault(row["dimension"], []).append(row["proposed_score"])
    scores = {key: (round(sum(values) / len(values), 2) if (values := proposed.get(key)) else "n/a" if row["status"] == "n/a" else None)
              for key, row in capabilities["dimensions"].items()}
    precedents = {key: row["precedent_score"] for key, row in capabilities["dimensions"].items() if "precedent_score" in row and not isinstance(scores[key], float)}
    latencies = [row["first_reply_seconds"] for row in rows if row.get("first_reply_seconds") is not None]
    median = statistics.median(latencies) if latencies else None
    return {"record": "rehearsal: proposals of a model judge, never the official score", "benchmark": {key: PIN[key] for key in ("repository", "version", "commit")},
            "attempts": len(rows), "errors": sum(row.get("error") is not None for row in rows),
            "proposed_scores": scores, "overall_proposed": overall(scores), "scored_dimensions": sum(isinstance(value, float) for value in scores.values()),
            "overall_with_precedents": overall({**scores, **precedents}), "precedents": precedents,
            "median_first_reply_seconds": median, "median_first_reply_bucket": None if median is None else speed_bucket(median),
            "capabilities": {key: row["status"] for key, row in capabilities["dimensions"].items()},
            "leaderboard": leaderboard, "results": rows}


def summary_markdown(summary, capabilities):
    median = summary["median_first_reply_seconds"]
    lines = ["# Assistant Benchmark rehearsal", "", "Proposals of a model judge over Berry's own harness; a human sets the scores (each attempt's REVIEW.md) and "
             "only upstream's maintainers set the official ones.", "",
             f"- Overall (upstream's rule, mean of the numeric dimensions, N/A and untested excluded): **{summary['overall_proposed']}** over {summary['scored_dimensions']} of 15 dimensions",
             f"- The same with upstream's precedent for an absent feature counted ({json.dumps(summary['precedents'])}): {summary['overall_with_precedents']}",
             f"- Median first reply: {'none' if median is None else f'{median} s, bucket {speed_bucket(median)} of 5 ({SPEED_WORDS[speed_bucket(median)]})'}",
             f"- Attempts: {summary['attempts']}, errors: {summary['errors']}", "",
             "| Dimension | Status | Proposed | What is missing |", "| --- | --- | --- | --- |"]
    for key, row in capabilities["dimensions"].items():
        score = summary["proposed_scores"][key]
        lines.append(f"| {key} | {row['status']} | {'untested' if score is None else score} | {row['missing']} |")
    board = summary["leaderboard"]
    lines += ["", f"Upstream's leaderboard, {board['as_of']} (Overall is a running mean over the dimensions tested so far):", "",
              *[f"- {item['name']}: {item['overall']} ({item['tested']} tested)" for item in board["rows"]], ""]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("-d", "--dimension", action="append", help="A runnable dimension key; repeatable. Default: every runnable one")
    parser.add_argument("-k", "--attempts", type=int, default=1)
    parser.add_argument("-w", "--workers", type=int, default=int(os.getenv("BENCH_WORKERS", "2")), help="Attempts run at once, each a machine, a port and a browser of its own")
    parser.add_argument("-m", "--model", default=os.getenv("BENCH_MODEL", "berry/minimax-m3"))
    parser.add_argument("--judge-model", default=os.getenv("BENCH_JUDGE_MODEL"), help="Default: the model under test")
    parser.add_argument("--person-model", default=os.getenv("BENCH_PERSON_MODEL"), help="Default: the model under test")
    parser.add_argument("--commit", default=os.getenv("BENCH_COMMIT", "HEAD"))
    parser.add_argument("--timeout", type=int, help="Conversation seconds per attempt; default: the scenario's own")
    parser.add_argument("--turns", type=int, help="Person messages per attempt; default: the scenario's own")
    parser.add_argument("--generations", type=int, default=int(os.getenv("BENCH_GENERATIONS", "200")), help="The machine's generations per attempt")
    parser.add_argument("--settle", type=float, default=4.0, help="Quiet seconds before the person reads and answers")
    parser.add_argument("--today", default=datetime.date.today().isoformat(), help="The run's date, which the prompts' relative days resolve from")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--harness-from-host", action="store_true", help="Overlay this directory onto the committed runtime (an uncommitted harness)")
    parser.add_argument("--no-judge", action="store_true")
    parser.add_argument("--rejudge", type=Path, metavar="JOB", help="Read an existing job again: no machine runs; facts, assessment, REVIEW.md and the summary are rewritten")
    parser.add_argument("--list", action="store_true", help="The capability table; no model calls")
    parser.add_argument("--rubric", action="store_true", help="Print the rubric generated from tasks.json")
    args = parser.parse_args()
    if min(args.attempts, args.workers, args.generations) < 1 or (args.timeout is not None and args.timeout < 1) or (args.turns is not None and args.turns < 1):
        parser.error("attempts, workers, generations, timeout and turns must be positive")
    tasks = load_tasks()
    capabilities = load_capabilities(tasks)
    scenarios = json.loads((HERE / "scenarios.json").read_text())
    runnable = [key for key, row in capabilities["dimensions"].items() if row["status"] == "runnable"]
    if set(scenarios) != set(runnable):
        raise ValueError("scenarios.json must hold exactly the runnable dimensions")
    if args.rubric:
        print(rubric(tasks), end="")
        return
    if args.list:
        for key, row in capabilities["dimensions"].items():
            print(json.dumps({"dimension": key, **row}, ensure_ascii=False))
        return
    for key in args.dimension or []:
        if key not in capabilities["dimensions"]:
            parser.error(f"Unknown dimension {key}; one of {', '.join(capabilities['dimensions'])}")
        if (reason := refusal(key, capabilities["dimensions"][key])) is not None:
            parser.error(reason)
    selected = [key for key in runnable if not args.dimension or key in args.dimension]
    persona = json.loads((HERE / "persona.json").read_text())
    leaderboard = json.loads((DATA / "leaderboard.json").read_text())
    if args.rejudge is not None:
        # The judge reads with the runtime the attempts ran on; the date, the models and the selection are the job's own.
        output = args.rejudge.resolve()
        manifest = json.loads((output / "manifest.json").read_text())
        args.commit, args.today = manifest["commit"], manifest["today"]
        jobs = sorted((int(path.parent.parent.name), path.parent.name) for path in output.glob("[0-9]*/*/transcript.json"))
        if not jobs:
            parser.error(f"No attempt with a transcript under {output}")
    else:
        output = (args.output or HERE / "results" / time.strftime("%Y%m%d-%H%M%S")).resolve()
        output.mkdir(parents=True, exist_ok=False)
        jobs = [(attempt, key) for attempt in range(1, args.attempts + 1) for key in selected]
    runtime, identity = snapshot(output, args.commit, args.harness_from_host)
    try:
        worker_dir = runtime / "bench" / HERE.name
        node = command(["which", "node"])
        chromium = os.getenv("BENCH_CHROMIUM") or command([node, str(worker_dir / "browser.mjs"), "--executable"])
        model = args.model.removeprefix("berry/")
        judge_model = (args.judge_model or model).removeprefix("berry/")
        person_model = (args.person_model or model).removeprefix("berry/")
        write_json(output / ("manifest.json" if args.rejudge is None else "rejudge.json"), {
            **identity, "benchmark": "assistant-benchmark", "record": "rehearsal, never the official score", "pin": PIN,
            "model": model, "judge_model": judge_model, "person_model": person_model, "node": command([node, "--version"]),
            "chromium": command([chromium, "--version"]), "today": args.today, "attempts": args.attempts, "workers": args.workers,
            "generations": args.generations, "dimensions": sorted({key for _, key in jobs}), "interface": "POST /send, GET /conversation: the chat road of Glass",
            "bounds": {key: value for key, value in os.environ.items() if key in (
                "BERRY_STEPS", "BERRY_MAX_OUTPUT", "BERRY_CONTEXT_TOKENS", "BERRY_CONTEXT_BYTES", "BERRY_REASONING_CHARS", "BERRY_BUDGET_USD", "BERRY_COMPLETION")}})
        (output / "RUBRIC.md").write_text(rubric(tasks))
        # Every attempt directory stands before the first machine is born: a computer hides only what exists at its birth.
        for attempt, key in jobs:
            (output / str(attempt) / key).mkdir(parents=True, exist_ok=args.rejudge is not None)
        hidden = hidden_paths(runtime, output, args.attempts)
        rows, lock = [], threading.Lock()

        def attempt_one(job):
            attempt, key = job
            directory = output / str(attempt) / key
            task, scenario = tasks[key], scenarios[key]
            row = {"attempt": attempt, "dimension": key, "proposed_score": None}
            began = time.monotonic()
            timeout = args.timeout or scenario["timeout"]
            environment = {**{name: value for name, value in os.environ.items() if PASSED.match(name)}, "BERRY_MODEL": model}
            try:
                if args.rejudge is not None:
                    earlier = json.loads((directory / "result.json").read_text())
                    row.update({name: earlier[name] for name in ("exit_code", "berry", "elapsed_seconds") if name in earlier})
                    raise_after = None
                else:
                    raise_after = run_attempt(directory, key, task, scenario, timeout, environment, row)
                if raise_after is not None:
                    raise ValueError(raise_after)
                transcript, facts = attempt_facts(directory, scenario)
                write_json(directory / "facts.json", facts)
                row.update({"first_reply_seconds": facts["first_reply_seconds"], "first_reply_bucket": facts["first_reply_bucket"],
                            "person_turns": facts["person_turns"], "walls": len(facts["network"]["walls"]) + len(facts["tool_failures"]),
                            "final_state": facts["final_state"]})
                assessment, problems = None, []
                if not args.no_judge:
                    write_json(directory / "judge.json", judge_argument(task, scenario, transcript, facts))
                    (directory / "assessment.json").unlink(missing_ok=True)
                    judged = run_worker([node, str(worker_dir / "judge.ts"), str(directory)],
                                        {**environment, "BENCH_JUDGE_MODEL": judge_model, "LOG": "off"}, directory, 420, "judge")
                    if judged == 0 and (directory / "assessment.json").exists():
                        assessment = json.loads((directory / "assessment.json").read_text())
                        problems = check_assessment(assessment, task, transcript)
                        assessment["problems"] = problems
                        write_json(directory / "assessment.json", assessment)
                        row["proposed_score"] = assessment["proposed_score"] if "proposed_score is not an integer from 1 to 10" not in problems else None
                        row["proposed_outcome"] = assessment.get("outcome")
                    else:
                        row["judge_error"] = f"judge exit {judged}; see judge.log"
                (directory / "REVIEW.md").write_text(review(task, scenario, transcript, facts, assessment, problems, {"elapsed_seconds": round(time.monotonic() - began, 1), **row}))
                # The human's record is theirs: written once, blank, and never again.
                if not (directory / "run-record.json").exists():
                    write_json(directory / "run-record.json", {"id": f"berry-{args.today}-{key}-{attempt}", "category": key, "protocol": "task", "date": args.today,
                                                               "score": None, "outcome": None, "notes": "", "evidence_url": ""})
            except Exception as error:
                row["error"] = f"{type(error).__name__}: {error}"
            finally:
                if args.rejudge is None:
                    row["elapsed_seconds"] = round(time.monotonic() - began, 3)
                write_json(directory / "result.json", row)
                with lock:
                    rows.append(row)
                    summary = summarize(sorted(rows, key=lambda item: (item["attempt"], item["dimension"])), capabilities, leaderboard)
                    write_json(output / "summary.json", summary)
                    (output / "SUMMARY.md").write_text(summary_markdown(summary, capabilities))
                    print(json.dumps({name: value for name, value in row.items() if name not in ("berry", "final_state")}), flush=True)

        def run_attempt(directory, key, task, scenario, timeout, environment, row):
            """One machine, one conversation. Answers why the attempt cannot be read, or nothing."""
            write_json(directory / "scenario.json", {
                "key": key, "prompt": task["prompt"], "brief": scenario["brief"], **({"scope": scenario["scope"]} if scenario.get("scope") else {}),
                "turns": args.turns or scenario["turns"], "timeout": timeout, "generations": args.generations, "settle_s": args.settle,
                "today": args.today, "persona": persona, "person_model": person_model})
            write_json(directory / "browser.json", {"chromium": chromium, "directory": str(directory)})
            # The person's client reads the line twice a second, and every read is hundreds of memory.get lines at
            # trace (30 MB in three minutes, 2026-09-20): the tape holds the memory, so the log keeps the rest.
            environment = {**environment, "BERRY_DIR": str(directory / ".berry"), "BERRY_WORKSPACE": str(directory / "workspace"),
                           "BERRY_COMPUTER_UNSAFE": "0", "LOG": os.getenv("BENCH_LOG", "trace,memory=debug"), "BENCH_HIDDEN": json.dumps(list(map(str, hidden)))}
            row["exit_code"] = run_worker([node, str(worker_dir / "task.ts"), str(directory)], environment, directory, timeout + 180)
            if row["exit_code"] < 0:
                return f"Worker killed by signal {-row['exit_code']} ({signal.Signals(-row['exit_code']).name})"
            row["berry"] = json.loads((directory / "summary.json").read_text())
            return f"The machine faulted: {str(row['berry'].get('fault'))[:300]}" if row["berry"]["outcome"] == "fault" else None

        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            list(pool.map(attempt_one, jobs))
    finally:
        # The snapshot served the job's machines and their MCP clients; the results keep its identity in the manifest.
        shutil.rmtree(runtime, ignore_errors=True)
    print(f"Results: {output}\nRead {output / 'SUMMARY.md'}, then each attempt's REVIEW.md.", flush=True)
    if any(row.get("error") for row in rows):
        sys.exit(1)


if __name__ == "__main__":
    main()
