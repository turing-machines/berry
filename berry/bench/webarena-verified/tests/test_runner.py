import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import run
from webarena_verified.types.task import WebArenaSite


class Runner(unittest.TestCase):
    def test_snapshot_runs_the_selected_subtree_even_after_worktree_changes(self):
        for prefix in ("", "berry"):
            with self.subTest(prefix=prefix), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                project = directory / prefix
                project.mkdir(exist_ok=True)
                worker = project / "bench/webarena-verified/task.ts"
                worker.parent.mkdir(parents=True)
                worker.write_text("pinned worker")
                for name in ("run.py", "pyproject.toml", "uv.lock"):
                    (worker.parent / name).write_bytes((run.HERE / name).read_bytes())
                (project / "package-lock.json").write_text("{}")
                (project / "node_modules").mkdir()
                def git(*args):
                    return run.command(["git", *args], cwd=directory)
                git("init")
                git("add", ".")
                git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture")
                commit = git("rev-parse", "HEAD")
                worker.write_text("uncommitted changes")
                output = directory / "output"
                output.mkdir()
                with patch.object(run, "ROOT", project):
                    runtime, identity = run.snapshot(output, commit)
                self.assertEqual(identity["commit"], commit)
                self.assertEqual((runtime / "bench/webarena-verified/task.ts").read_text(), "pinned worker")
                self.assertEqual((runtime / "node_modules").resolve(), project / "node_modules")

    def test_admin_url_keeps_its_path_and_header_login_carries_both_credentials(self):
        self.assertEqual(run.site_port("http://127.0.0.1:7780/admin"), 7780)
        for bad in ("https://127.0.0.1:7780", "http://localhost:7780", "http://127.0.0.1/admin", "http://127.0.0.1:7780/admin?x=1"):
            with self.assertRaises(ValueError):
                run.site_port(bad)
        config = run.WebArenaVerifiedConfig.from_file(run.HERE / "config.example.json")
        site = WebArenaSite.SHOPPING_ADMIN
        env = config.get_environment(site)
        self.assertEqual(config.render_url("__SHOPPING_ADMIN__", [site]), "http://127.0.0.1:7780/admin")
        # The network evaluator compares derendered URLs: the admin path belongs to the site, not to the request.
        self.assertEqual(env.derender_url("http://127.0.0.1:7780/admin/mui/index/render/?namespace=sales_order_grid", site),
                         "__SHOPPING_ADMIN__/mui/index/render/?namespace=sales_order_grid")
        benchmark = run.WebArenaVerified(config=config)
        self.assertEqual(run.auth_headers(benchmark, site, env), {benchmark.get_custom_auth_header_name(site): "admin:admin1234"})
        self.assertEqual(run.auth_headers(benchmark, WebArenaSite.REDDIT, config.get_environment(WebArenaSite.REDDIT)), {})

    def test_the_archived_adapter_is_hidden_while_the_archived_seed_stays_visible(self):
        config = run.WebArenaVerifiedConfig.from_file(run.HERE / "config.example.json")
        runtime, output = Path("/runtime"), Path("/output")
        hidden = run.hidden_paths(runtime, output, 2, config, run.HERE / "config.example.json")
        # The agent of one attempt read the archived config.example.json and signed in with its test account (2026-09-15).
        self.assertIn(runtime / "bench", hidden)
        self.assertNotIn(runtime / "seed", hidden)
        self.assertTrue(all(any(p.is_relative_to(h) for h in hidden) for p in (run.HERE / "config.example.json", config.test_data_file.resolve(), output / "1", output / "2")))
        self.assertNotIn(output / "3", hidden)

    def test_official_grader_requires_network_evidence_and_hides_expected_values(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            task = {"task_id": 0, "revision": 1, "sites": ["reddit"], "intent_template_id": 1,
                    "intent": "Save the form on __REDDIT__", "intent_template": "Save the form", "instantiation_dict": {},
                    "start_urls": ["__REDDIT__"], "eval": [
                        {"evaluator": "AgentResponseEvaluator", "results_schema": {"type": "array", "items": {"type": "string"}},
                         "expected": {"task_type": "MUTATE", "status": "SUCCESS", "retrieved_data": None}},
                        {"evaluator": "NetworkEventEvaluator", "expected": {"url": "__REDDIT__/submit", "http_method": "POST",
                         "response_status": 200, "post_data": {"name": "private expected value"}}}]}
            # The official data reader requires 812 task IDs. These are invented fixtures, not benchmark answers.
            dataset = []
            for task_id in range(812):
                held = copy.deepcopy(task)
                held["task_id"] = task_id
                dataset.append(held)
            run.write_json(directory / "dataset.json", dataset)
            config = run.WebArenaVerifiedConfig(test_data_file=directory / "dataset.json",
                                                environments={"reddit": {"urls": ["http://127.0.0.1:1234"]}})
            benchmark = run.WebArenaVerified(config=config)
            public = run.agent_input(benchmark.get_task(0), config)
            self.assertEqual(public["start_urls"], ["http://127.0.0.1:1234"])
            self.assertNotIn("expected", json.dumps(public))
            self.assertNotIn("MUTATE", json.dumps(public))
            response = run.parse_response('{"task_type":"MUTATE","status":"SUCCESS","retrieved_data":null}')
            har = {"log": {"version": "1.2", "creator": {"name": "fixture", "version": "1"}, "entries": [
                {"startedDateTime": "2026-01-01T00:00:00.000Z", "time": 1,
                 "request": {"url": "http://127.0.0.1:1234/submit", "method": "POST", "headers": [], "queryString": [],
                             "cookies": [], "httpVersion": "HTTP/1.1", "headersSize": -1, "bodySize": -1,
                             "postData": {"mimeType": "application/x-www-form-urlencoded", "text": "name=private+expected+value"}},
                 "response": {"status": 200, "statusText": "OK", "httpVersion": "HTTP/1.1", "headers": [], "cookies": [],
                              "content": {"size": 2, "mimeType": "text/plain", "text": "OK"}, "redirectURL": "", "headersSize": -1, "bodySize": 2},
                 "cache": {}, "timings": {"send": 0, "wait": 1, "receive": 0}}]}}
            run.write_json(directory / "network.har", har)
            self.assertEqual(benchmark.evaluate_task(task_id=0, agent_response=response, network_trace=directory / "network.har").score, 1)
            har["log"]["entries"][0]["request"]["postData"]["text"] = "name=wrong"
            run.write_json(directory / "network.har", har)
            self.assertEqual(benchmark.evaluate_task(task_id=0, agent_response=response, network_trace=directory / "network.har").score, 0)

    def test_recordings_merge_in_time_order_and_incomplete_har_is_an_error(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            for name, time in (("a", "2026-01-02"), ("b", "2026-01-01")):
                run.write_json(directory / f"{name}.har", {"log": {"pages": [{"id": "page"}],
                    "entries": [{"startedDateTime": time, "pageref": "page"}]}})
                (directory / f"{name}.complete").touch()
            merged = run.merge_hars(directory)["log"]
            self.assertEqual([entry["pageref"] for entry in merged["entries"]], ["b:page", "a:page"])
            (directory / "a.complete").unlink()
            with self.assertRaisesRegex(ValueError, "close cleanly"):
                run.merge_hars(directory)

    def test_malformed_answers_are_not_repaired_and_errors_stay_in_the_denominator(self):
        with self.assertRaises(ValueError):
            run.parse_response("Done! I think it worked.")
        with self.assertRaises(ValueError):
            run.parse_response('{"task_type":"NAVIGATE","status":"SUCCESS","retrieved_data":null} and that is all.')
        with self.assertRaises(ValueError):
            run.parse_response('_type":"RETRIEVE","status":"SUCCESS","retrieved_data":["Top"],"error_details":null}')
        expected = {"task_type": "NAVIGATE", "status": "SUCCESS", "retrieved_data": None, "error_details": None}
        # Narration before the object and a fence around it are refused by the machine's returns contract before they
        # reach the runner; the runner holds no second copy of that law.
        with self.assertRaises(ValueError):
            run.parse_response('I reached the page {as asked}.\n\n{"task_type":"NAVIGATE","status":"SUCCESS","retrieved_data":null}')
        with self.assertRaises(ValueError):
            run.parse_response('Done.\n```json\n{"task_type":"NAVIGATE","status":"SUCCESS","retrieved_data":null}\n```')
        with self.assertRaises(ValueError):
            run.parse_response('[{"task_type":"NAVIGATE","status":"SUCCESS","retrieved_data":null}]')
        self.assertEqual(run.parse_response(' {"task_type":"NAVIGATE","status":"SUCCESS","retrieved_data":null}\n'), expected)
        nested = run.parse_response('{"task_type":"RETRIEVE","status":"SUCCESS","retrieved_data":[{"name":"A {B}","count":1}]}')
        self.assertEqual(nested["retrieved_data"], [{"name": "A {B}", "count": 1}])
        summary = run.summarize([{"score": 1}, {"score": 0, "error": "browser failed"}])
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["success_rate"], 0.5)
        self.assertEqual(summary["errors"], 1)


if __name__ == "__main__":
    unittest.main()
