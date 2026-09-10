"""Deterministic attribution witnesses; no provider or archived runtime is required."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


def module(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(f"{name}.py"))
    held = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(held)
    return held


class Folds(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.trial = Path(self.temporary.name) / "fixture__trial"
        self.berry = self.trial / "agent/berry"
        self.blocks = self.berry / ".berry/blocks"
        self.blocks.mkdir(parents=True)
        (self.trial / "result.json").write_text(json.dumps({"verifier_result": {"rewards": {"reward": 1}}, "agent_result": {"metadata": {"berry": {"monotonicMs": 1500}}}}))
        (self.berry / "instruction.md").write_text("Wall-clock budget for this whole task: 2 seconds")

    def block(self, value, edges=()):
        ordered = sorted(edges)
        raw = len(edges).to_bytes(4, "big") + b"".join(bytes.fromhex(edge) for edge in ordered) + json.dumps(value, separators=(",", ":"), sort_keys=True).encode()
        address = hashlib.sha256(raw).hexdigest()
        (self.blocks / address).write_bytes(raw)
        return address

    def log(self, rows):
        (self.berry / "berry.log").write_text("".join(json.dumps({"time": f"2026-09-10T00:00:{at:02d}.000Z", "event": event, "data": data}) + "\n" for at, event, data in rows))

    def test_compactions_join_frames_and_admission_heads_not_positions(self):
        request = self.block({"event": "output"})
        frame = self.block({"event": "frame", "request": 0, "slot": 0}, [request])
        launch = self.block({"event": "selection", "head": 0}, [frame])
        self.log([
            (0, "machine.model", {"head": "root", "request": "root", "remainingMs": 9000}),
            (1, "machine.compaction.start", {"head": launch, "request": launch, "pressure": "bytes"}),
            (2, "machine.model", {"head": "child-one", "request": f"{request}:0"}),
            (3, "machine.model", {"head": "sibling", "request": "other:0"}),
            (4, "machine.model.end", {"head": "sibling", "ms": 99999}),
            (5, "machine.model.end", {"head": "child-one", "ms": 1200}),
            (6, "machine.model", {"head": "child-two", "request": f"{request}:0"}),
            (7, "machine.model.end", {"head": "child-two", "ms": 800}),
            (8, "machine.compaction", {"base": "unrelated", "beforeBytes": 500, "afterBytes": 300}),
            (9, "machine.compaction", {"base": request, "beforeBytes": 1000, "afterBytes": 200}),
        ])
        row = module("compaction-folds").fold(str(self.trial))[0]
        self.assertEqual(row["compactor_gens"], 2)
        self.assertEqual(row["compactor_s"], 2)
        self.assertEqual(row["bytes"], "1000->200")
        self.assertEqual(row["wall_s"], 8)
        (self.blocks / launch).unlink()
        self.assertIsNone(module("compaction-folds").fold(str(self.trial))[0]["compactor_s"])

    def test_prefix_changes_are_per_computation_and_legacy_is_unknown(self):
        def window(request, messages, stable):
            return {**({} if request is None else {"request": request}), "messages": messages, "stable": stable, "bytes": {"system": 10}}
        self.log([(0, "machine.window", window(None, 3, 0)), (1, "machine.window", window("a", 3, 0)), (2, "machine.window", window("b", 9, 0)), (3, "machine.window", window("a", 4, 3))])
        row = module("instrument-folds").fold(str(self.trial))
        self.assertEqual(row["breaks"], 0)
        self.assertEqual(row["unattributed_windows"], 1)
        self.assertNotIn("messages_lost", row)

    def test_compaction_auto_failure_and_explicit_retry_are_both_counted_once(self):
        self.log([
            (0, "machine.model", {"head": "root", "request": "root", "remainingMs": 9000}),
            (1, "processor.output", {"address": "auto", "invocations": [{"name": "compact"}]}),
            (1, "processor.fork", {"selection": "launch", "request": "auto", "slot": 0}),
            (1, "machine.compaction.start", {"head": "launch", "pressure": "tokens"}),
            (2, "machine.model", {"head": "auto-child", "request": "auto:0"}),
            (3, "machine.model.end", {"head": "auto-child", "ms": 1000}),
            (3, "processor.result", {"request": "auto", "slot": 0, "value": "failure"}),
            (4, "processor.output", {"address": "retry", "invocations": [{"name": "store"}, {"name": "compact"}, {"name": "compact"}]}),
            (5, "machine.model", {"head": "child-one", "request": "retry:1"}),
            (5, "machine.model", {"head": "child-two", "request": "retry:2"}),
            (6, "machine.model.end", {"head": "child-two", "ms": 250}),
            (6, "processor.result", {"request": "retry", "slot": 2, "value": "unused"}),
            (7, "machine.model.end", {"head": "child-one", "ms": 500}),
            (7, "processor.result", {"request": "retry", "slot": 1, "value": "note"}),
            (8, "machine.compaction", {"base": "retry", "result": "note", "beforeBytes": 1000, "afterBytes": 100}),
        ])
        rows = module("compaction-folds").fold(str(self.trial))
        self.assertEqual([(r["invocation"], r["initiator"], r["adopted"]) for r in rows], [
            ("auto:0", "automatic", False), ("retry:1", "model", True), ("retry:2", "model", False),
        ])
        self.assertEqual([r["compactor_s"] for r in rows], [1, .5, .25])
        self.assertEqual(rows[1]["bytes"], "1000->100")

    def test_missing_model_completion_is_unknown_compaction_cost(self):
        self.log([
            (0, "processor.output", {"address": "request", "invocations": [{"name": "compact"}]}),
            (1, "machine.model", {"head": "child", "request": "request:0"}),
        ])
        self.assertIsNone(module("compaction-folds").fold(str(self.trial))[0]["compactor_s"])

    def test_cause_clock_and_mixed_batch_slot_accounting(self):
        argument = self.block({"path": "/work/a", "start_line": 1})
        self.log([
            (0, "machine.model", {"head": "root", "request": "root", "remainingMs": 2000}),
            (1, "processor.output", {"address": "batch", "invocations": [{"name": "bash"}, {"name": "store"}, {"name": "bash"}]}),
            (2, "computer.launch", {"tool": "bash", "process": "batch:0"}),
            (2, "computer.launch", {"tool": "bash", "process": "batch:2"}),
            (3, "computer.exit", {"process": "batch:0"}),
            (6, "computer.exit", {"process": "batch:2"}),
            (7, "processor.output", {"address": "read-one", "invocations": [{"name": "read_file", "argument": argument}, {"name": "bash"}]}),
            (8, "processor.output", {"address": "read-two", "invocations": [{"name": "read_file", "argument": argument}]}),
            (9, "model.stream.end", {"end": "reasoning_wall"}),
            (10, "model.stream.end", {"end": "generation_wall"}),
            (11, "model.stream.end", {"end": "broken"}),
            (50, "world.run.end", {}),
        ])
        row = module("trace-folds").fold(self.trial)
        self.assertEqual(row["overrun"], -0.5)
        self.assertEqual(row["reasoningWalls"], 1)
        self.assertEqual(row["generationWalls"], 1)
        self.assertEqual(row["idleWalls"], 0)
        self.assertEqual(row["spread"], 1.6)
        self.assertEqual(row["chain"], 1)

    def test_undelivered_exit_and_continuation_cost(self):
        self.log([
            (0, "world.run.begin", {}),
            (1, "computer.launch", {"tool": "spawn", "process": "child:0"}),
            (2, "computer.exit", {"process": "child:0"}),
            (3, "world.run.end", {}),
            (4, "world.run.begin", {}),
            (5, "machine.model", {"head": "look"}),
            (6, "processor.output", {"address": "look", "invocations": [{"name": "bash"}, {"name": "store"}]}),
            (7, "world.run.end", {}),
        ])
        row = module("trace-folds").fold(self.trial)
        self.assertEqual(row["undelivered"], 1)
        self.assertEqual(row["blind"], 5)
        self.assertEqual(row["lookSeconds"], 3)
        self.assertEqual(row["lookGens"], 1)
        self.assertEqual(row["lookCalls"], 2)
        self.assertEqual(row["lookBash"], 1)
        self.assertEqual(row["lookWrites"], 0)


if __name__ == "__main__":
    unittest.main()
