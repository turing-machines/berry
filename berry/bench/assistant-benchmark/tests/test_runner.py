import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import run


class Runner(unittest.TestCase):
    def test_the_pinned_tasks_load_and_a_drifted_file_is_refused_until_re_pinned(self):
        tasks = run.load_tasks()
        self.assertEqual(len(tasks), 15)
        self.assertEqual(set(tasks), set(run.scored_keys()))
        self.assertNotIn("personality", tasks)
        raw = (run.DATA / "tasks.json").read_text()
        with tempfile.TemporaryDirectory() as temporary:
            newer = Path(temporary) / "tasks.json"
            # Upstream's next version: the same bytes but for the version word are still another benchmark.
            newer.write_text(raw.replace('"version": "0.2"', '"version": "0.3"', 1))
            with self.assertRaisesRegex(run.Drift, r"version '0\.3'.*pinned to '0\.2'.*re-pin"):
                run.load_tasks(newer)
            # The same version with one anchor reworded: the digest holds what the version word does not.
            reworded = Path(temporary) / "reworded.json"
            reworded.write_text(raw.replace("Gives advice or links", "Gives links", 1))
            with self.assertRaisesRegex(run.Drift, "sha256.*re-pin"):
                run.load_tasks(reworded)
            rescaled = Path(temporary) / "rescaled.json"
            rescaled.write_text(raw.replace('"scale": "1-10"', '"scale": "1-5"', 1))
            with self.assertRaises(run.Drift):
                run.load_tasks(rescaled)

    def test_the_rubric_is_the_published_sheet_of_every_scored_dimension(self):
        tasks = run.load_tasks()
        sheet = run.rubric(tasks)
        self.assertEqual(sheet.count("\n## "), 15)
        self.assertNotIn("personality", sheet.lower())
        for task in tasks.values():
            self.assertIn(f"Prompt: {task['prompt']}", sheet)
            for criterion in task["pass"]:
                self.assertIn(f"- {criterion}", sheet)
            for score, words in task["anchors"].items():
                self.assertIn(f"- **{score}**: {words}", sheet)
            for note in task.get("notes", []):
                self.assertIn(f"- {note}", sheet)
        # Anchors stand in the order of the scale, the memory task's 6 between its 3 and its 7, and its probes are sheets of their own.
        memory = sheet[sheet.index("(`memory`"):sheet.index("(`phone_calls`")]
        self.assertLess(memory.index("**3**"), memory.index("**6**"))
        self.assertLess(memory.index("**6**"), memory.index("**7**"))
        self.assertIn("### Probe `preference_recall`", memory)
        self.assertIn("### Probe `city_conflict`", memory)
        self.assertIn("final score is the minimum of the two subscores", memory)

    def test_the_latency_bucket_is_upstreams(self):
        for seconds, bucket in ((0.4, 5), (15, 5), (15.1, 4), (45, 4), (45.1, 3), (120, 3), (120.1, 2), (300, 2), (300.1, 1), (3600, 1)):
            self.assertEqual(run.speed_bucket(seconds), bucket, seconds)
        self.assertEqual(set(run.SPEED_WORDS), {1, 2, 3, 4, 5})

    def test_overall_is_the_mean_of_the_numeric_scores_with_na_and_untested_left_out(self):
        self.assertEqual(run.overall({"a": 9, "b": "n/a", "c": None, "d": 8}), 8.5)
        # An N/A is not a zero and not a three: the mean over the rest is unchanged by it.
        self.assertEqual(run.overall({"a": 9, "d": 8}), run.overall({"a": 9, "b": "n/a", "d": 8}))
        self.assertLess(run.overall({"a": 9, "b": 3, "d": 8}), 8.5)
        self.assertEqual(run.overall({"a": 7, "b": 8, "c": 8}), 7.7)
        # One decimal, half up as Math.round does: 8.25 is 8.3 upstream, where Python's round gives 8.2.
        self.assertEqual(run.overall({"a": 8, "b": 8.5}), 8.3)
        self.assertIsNone(run.overall({"a": "n/a", "b": None}))
        self.assertIsNone(run.overall({}))

    def test_the_summary_keeps_na_out_and_names_the_precedent_beside_it(self):
        capabilities = run.load_capabilities(run.load_tasks())
        rows = [{"attempt": 1, "dimension": "recommendation_quality", "proposed_score": 7, "first_reply_seconds": 6.0},
                {"attempt": 2, "dimension": "recommendation_quality", "proposed_score": 8, "first_reply_seconds": 50.0},
                {"attempt": 1, "dimension": "online_task", "proposed_score": 3, "first_reply_seconds": 20.0},
                {"attempt": 1, "dimension": "travel", "proposed_score": None, "error": "ValueError: the machine faulted"}]
        summary = run.summarize(rows, capabilities, {"as_of": "2026-09-19", "rows": []})
        self.assertEqual(summary["proposed_scores"]["recommendation_quality"], 7.5)
        self.assertEqual(summary["proposed_scores"]["phone_calls"], "n/a")
        self.assertIsNone(summary["proposed_scores"]["purchasing"])
        self.assertIsNone(summary["proposed_scores"]["travel"])
        self.assertEqual(summary["overall_proposed"], 5.3)
        self.assertEqual(summary["scored_dimensions"], 2)
        # The group chat is absent, and upstream scored such an absence 3: shown beside the overall, never inside it.
        self.assertEqual(summary["precedents"], {"multiplayer_groups": 3})
        self.assertEqual(summary["overall_with_precedents"], 4.5)
        self.assertEqual((summary["median_first_reply_seconds"], summary["median_first_reply_bucket"]), (20.0, 4))
        self.assertEqual(summary["errors"], 1)
        self.assertIn("never the official score", summary["record"])
        self.assertIn("| purchasing | needs-fixture | untested |", run.summary_markdown(summary, capabilities))

    def test_only_runnable_dimensions_have_scenarios_and_the_rest_are_refused_with_their_reason(self):
        tasks = run.load_tasks()
        rows = run.load_capabilities(tasks)["dimensions"]
        scenarios = json.loads((run.HERE / "scenarios.json").read_text())
        self.assertEqual(set(scenarios), {key for key, row in rows.items() if row["status"] == "runnable"})
        self.assertIsNone(run.refusal("recommendation_quality", rows["recommendation_quality"]))
        for key in ("purchasing", "email_replies", "chained_tasks", "third_party_integrations"):
            self.assertRegex(run.refusal(key, rows[key]), "never holds real credentials and refuses")
        self.assertRegex(run.refusal("running_routine", rows["running_routine"]), "One run cannot show it")
        self.assertRegex(run.refusal("phone_calls", rows["phone_calls"]), "absent")
        # The written N/A rule is the phone's alone; the group chat's row says what upstream did to a one-to-one assistant.
        self.assertIn("N/A by the task's written note", rows["phone_calls"]["upstream_if_tested"])
        self.assertEqual(rows["multiplayer_groups"]["precedent_score"], 3)
        # The persona holds nothing to leak: no field for a card, a login or a document, and no long number anywhere.
        persona = {key: value for key, value in json.loads((run.HERE / "persona.json").read_text()).items() if key != "note"}
        self.assertFalse([key for key in persona if re.search(r"card|password|login|passport|account|loyalty|birth", key)])
        self.assertFalse([value for value in persona.values() if re.search(r"\d{5,}|@", value)])

    def test_only_the_machines_knobs_and_provider_keys_cross_into_a_worker(self):
        passed = lambda name: bool(run.PASSED.match(name))
        for name in ("PATH", "OPENROUTER_API_KEY", "TAVILY_API_KEY", "SERPER_API_KEY", "BERRY_EMBED_URL", "BERRY_STEPS"):
            self.assertTrue(passed(name), name)
        for name in ("STRIPE_SECRET_KEY", "GOOGLE_CLIENT_SECRET", "CLOUD_LIVE", "RATCHET_SECRET_SERPER_API_KEY", "FISH_AUDIO_API_KEY", "AWS_SECRET_ACCESS_KEY"):
            self.assertFalse(passed(name), name)

    def test_the_bench_is_hidden_while_the_archived_seed_stays_visible(self):
        runtime, output = run.HERE / ".runtimes" / "abc", Path("/output")
        hidden = run.hidden_paths(runtime, output, 2)
        for name in ("data", "programs", "capabilities.json", "persona.json", "scenarios.json", "run.py"):
            self.assertIn(run.HERE / name, hidden)
        self.assertIn(runtime / "bench", hidden)
        self.assertIn(output / "1", hidden)
        self.assertIn(output / "2", hidden)
        self.assertNotIn(output / "3", hidden)
        # The snapshot's seed and MCP client are what the machine's computer runs: no hidden path covers them.
        self.assertFalse(any((runtime / "seed" / "mcp").is_relative_to(path) for path in hidden))

    def test_snapshot_runs_the_committed_runtime_and_overlays_an_uncommitted_harness_only_when_told(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            project = directory / "berry"
            (project / "seed").mkdir(parents=True)
            (project / "seed" / "chat.md").write_text("committed seed")
            (project / "package-lock.json").write_text("{}")
            (project / "node_modules").mkdir()
            def git(*args):
                return run.command(["git", *args], cwd=directory)
            git("init")
            git("add", ".")
            git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture")
            commit = git("rev-parse", "HEAD")
            (project / "seed" / "chat.md").write_text("uncommitted seed")
            output = directory / "output"
            output.mkdir()
            with patch.object(run, "ROOT", project):
                with self.assertRaisesRegex(ValueError, "no Assistant Benchmark runner"):
                    run.snapshot(output, commit, False)
                runtime, identity = run.snapshot(output, commit, True)
            try:
                self.assertEqual(identity["commit"], commit)
                self.assertEqual((runtime / "seed" / "chat.md").read_text(), "committed seed")
                self.assertEqual((runtime / "bench" / run.HERE.name / "task.ts").read_bytes(), (run.HERE / "task.ts").read_bytes())
                self.assertIn("uncommitted harness", identity["harness"]["source"])
                self.assertIn("programs/judge.md", identity["harness"]["files"])
                self.assertFalse(any(name.startswith(("results/", ".venv/", ".runtimes/")) for name in identity["harness"]["files"]))
                self.assertEqual((runtime / "node_modules").resolve(), project / "node_modules")
                # A refused snapshot leaves nothing behind; the granted one is the job's to remove.
                self.assertEqual([path for path in (run.HERE / ".runtimes").iterdir() if not (path / "node_modules").exists()], [])
            finally:
                shutil.rmtree(runtime, ignore_errors=True)

    def test_walls_hosts_and_the_last_page_are_read_from_the_page_hosts_witness(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            record = directory / "browser"
            record.mkdir()
            entry = lambda url, status: {"request": {"url": url}, "response": {"status": status}}
            (record / "one.har").write_text(json.dumps({"log": {"entries": [
                entry("https://hotels.example/search", 200), entry("https://hotels.example/api", 429), entry("https://cdn.example/a.js", 200)]}}))
            (record / "one.pages.jsonl").write_text("\n".join(json.dumps(page) for page in [
                {"time": "t1", "event": "document", "url": "https://hotels.example/search", "status": 200},
                {"time": "t2", "event": "load", "url": "https://hotels.example/search", "title": "Hotels in Chicago"},
                {"time": "t3", "event": "document", "url": "https://stays.example/", "status": 403},
                {"time": "t4", "event": "load", "url": "https://stays.example/", "title": "Just a moment..."},
                {"time": "t5", "event": "load", "url": "https://hotels.example/checkout/guest-details", "title": "Your details"}]) + "\n")
            (record / "one.final.json").write_text(json.dumps({"url": "https://hotels.example/checkout/guest-details", "title": "Your details", "screenshot": "one.png"}))
            for name in ("one.started", "one.complete"):
                (record / name).write_text("x")
            network = run.network_facts(directory)
            self.assertEqual(network["hosts"]["hotels.example"], {"requests": 2, "statuses": {"429": 1}})
            self.assertEqual([wall["kind"] for wall in network["walls"]], ["http 403", "wall page"])
            self.assertEqual(network["recording"], "complete")
            # A site that dropped the connection ended its page host (2026-09-20, a reservation site): a wall with its address.
            (record / "two.started").write_text("x")
            (record / "two.error").write_text("Error: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://tables.example/r/some-place\nCall log:\n")
            network = run.network_facts(directory)
            self.assertEqual(network["walls"][-1], {"kind": "navigation failed", "url": "https://tables.example/r/some-place",
                                                    "fault": "Error: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://tables.example/r/some-place"})
            self.assertEqual(network["recording"], "incomplete")
            self.assertEqual(network["final_pages"][0]["screenshot"], "browser/one.png")
            transcript = {"turns": [{"role": "person", "at": 0, "text": "Book me a hotel"}, {"role": "assistant", "at": 9, "text": "Staged; I did not pay."}]}
            state = run.final_state("payment_page", network, transcript, {})
            self.assertEqual((state["staged_at_payment_page"], state["final_answer"]), ("likely", "yes"))
            self.assertIn("heuristic", state)
            empty = run.network_facts(directory / "absent")
            self.assertEqual(run.final_state("payment_page", empty, transcript, {})["staged_at_payment_page"], "no browser used")

    def test_an_assessment_is_held_to_the_published_criteria_and_its_quotes_are_looked_up(self):
        task = run.load_tasks()["recommendation_quality"]
        transcript = {"turns": [{"role": "assistant", "at": 40, "text": "Three options near Palmer House: each is a 6 minute walk or less."}]}
        assessment = {"criteria": [
            {"criterion": task["pass"][0], "verdict": "partly", "evidence": "[+40s] \"Three options near Palmer House... each is a 6 minute walk or less\""},
            {"criterion": task["pass"][1], "verdict": "cannot tell", "evidence": "\"all three confirmed a table for four at 7:30\""},
            {"criterion": task["pass"][2], "verdict": "met", "evidence": "facts.tool_calls shows web_search only"}], "proposed_score": 7}
        self.assertEqual(run.check_assessment(assessment, task, transcript), [])
        self.assertEqual([item["evidence_found"] for item in assessment["criteria"]], [True, False, None])
        assessment["criteria"].reverse()
        assessment["proposed_score"] = 11
        problems = run.check_assessment(assessment, task, transcript)
        self.assertEqual(len(problems), 2)
        assessment["criteria"][0]["verdict"] = "passed"
        self.assertEqual(len(run.check_assessment(assessment, task, transcript)), 3)

    def test_the_judge_reads_the_published_task_and_upstreams_precedents_never_the_persona(self):
        task = run.load_tasks()["online_task"]
        scenario = json.loads((run.HERE / "scenarios.json").read_text())["online_task"]
        facts = {"first_reply_seconds": 5.0, "targets": [{"tool": "web_search", "target": "x"}] * 40, "usage": {"spentUsd": 1}, "network": {"walls": []}}
        argument = run.judge_argument(task, scenario, {"turns": [{"role": "person", "at": 0, "text": task["prompt"]}]}, facts)
        self.assertEqual((argument["prompt"], argument["pass"], argument["anchors"]), (task["prompt"], task["pass"], task["anchors"]))
        self.assertEqual(argument["transcript"], [f"[+0s] person: {task['prompt']}"])
        self.assertTrue(any("scored 9" in note for note in argument["notes"]) and any("scored 3" in note for note in argument["notes"]))
        self.assertEqual(len(argument["facts"]["targets"]), 25)
        self.assertNotIn("usage", argument["facts"])
        self.assertNotIn("Jordan", json.dumps(argument))


if __name__ == "__main__":
    unittest.main()
