import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from berry_terminal_bench.report_retention import discard_artifacts
from berry_terminal_bench.run_storage import run_storage


class RetentionTests(unittest.TestCase):
    def test_finished_failure_keeps_reports_and_never_follows_task_links(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            trial = root / "trial"
            berry = trial / "agent/berry"
            berry.mkdir(parents=True)
            artifacts = trial / "artifacts"
            artifacts.mkdir()
            (artifacts / "link").symlink_to(root, target_is_directory=True)
            (artifacts / "output").touch()
            artifacts.chmod(0o500)
            (root / "outside").write_text("unrelated")
            (berry / "summary.json").write_text('{"calls": 3}')
            discard_artifacts(trial)
            self.assertTrue(artifacts.exists())
            (trial / "result.json").write_text('{"reward": 0}')
            discard_artifacts(trial)
            discard_artifacts(trial)
            self.assertEqual({p.name for p in berry.iterdir()}, {"summary.json"})
            self.assertFalse(artifacts.exists())
            self.assertEqual((root / "outside").read_text(), "unrelated")
            self.assertEqual(json.loads((trial / "result.json").read_text()), {"reward": 0})

    def test_concurrent_run_keeps_shared_resources_until_last_holder_exits(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict("os.environ", XDG_CACHE_HOME=directory), \
                patch("berry_terminal_bench.run_storage.docker", side_effect=lambda op, *args: "engine" if op == "info" else ""):
            # A second invocation may finish while a first invocation still has
            # a trial that needs the same image. It must not collect either run.
            with run_storage() as (first, _):
                with run_storage() as (second, _):
                    (second / "scratch").touch()
                self.assertTrue(first.exists())
                self.assertTrue((second / "scratch").exists())
            self.assertFalse(first.exists())
            self.assertFalse(second.exists())
