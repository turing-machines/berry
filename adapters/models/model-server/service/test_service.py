"""Controlled protocol and capacity witnesses; these do not measure ASR quality."""
import asyncio
import base64
import json
import hashlib
import io
import os
from contextlib import redirect_stderr
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace
import threading
import unittest
from app import App, ModelServer
from pool import Capacity, Pool
from registry import Backend, Registry
from operations import transcription


def configuration(*names):
    return {"models": [{"id": name, "backend": "fixture", "options": {"id": name},
        "capacity": {"slots": 1, "batch": 2, "queue": 2, "gather_ms": 0}} for name in names]}


async def request(app, method, path, value=None, authorized=True):
    body = json.dumps(value).encode() if value is not None else b""
    messages = asyncio.Queue()
    await messages.put({"type": "http.request", "body": body, "more_body": False})
    output = []
    async def send(event):
        output.append(event)
    await app({"type": "http", "method": method, "path": path,
        "headers": [(b"authorization", b"Bearer fixture" if authorized else b"Bearer wrong"), (b"content-type", b"application/json")]}, messages.get, send)
    return output[0]["status"], json.loads(output[1]["body"])


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    @unittest.skipUnless(os.environ.get("BERRY_TEST_MODEL_DIRECTORY"), "Exact local model artifacts are not selected")
    async def test_real_parakeet_lifecycle_and_finite_computation(self):
        directory = Path(os.environ["BERRY_TEST_MODEL_DIRECTORY"])
        artifacts = json.loads(Path(__file__).with_name("models.json").read_text())
        config = {"models": [{"id": "speech", "backend": "parakeet", "options": {
            "directory": str(directory), "weights_sha256": artifacts["parakeet.nemo"]["sha256"],
            "tokenizer_sha256": hashlib.sha256((directory / "tokenizer.model").read_bytes()).hexdigest(),
            "device": "cpu", "threads": 2, "quantize": "none"},
            "capacity": {"slots": 1, "batch": 2, "queue": 2, "gather_ms": 0}}]}
        app = ModelServer(config, "fixture")
        incoming, outgoing = asyncio.Queue(), asyncio.Queue()
        lifetime = asyncio.create_task(app({"type": "lifespan"}, incoming.get, outgoing.put))
        try:
            await incoming.put({"type": "lifespan.startup"})
            self.assertEqual((await asyncio.wait_for(outgoing.get(), 180))["type"], "lifespan.startup.complete")
            self.assertEqual(app.worker.registry.failures, {})
            status, catalog = await request(app, "GET", "/v1/models")
            self.assertEqual(status, 200)
            revision = catalog["models"][0]["revision"]
            status, result = await request(app, "POST", "/v1/infer", {"model": "speech", "revision": revision,
                "operation": "transcription", "input": {"pcm16": base64.b64encode(bytes(32000)).decode()}})
            self.assertEqual(status, 200)
            self.assertEqual(result["output"]["samples"], 16000)
            self.assertEqual(result["usage"]["audioSeconds"], 1)
            self.assertIsInstance(result["output"]["text"], str)
            print(json.dumps({"model": "speech", "revision": revision, "samples": 16000,
                "meaning": "Real CPU loading and finite computation; silence does not measure recognition quality"}))
        finally:
            if not lifetime.done():
                await incoming.put({"type": "lifespan.shutdown"})
            await asyncio.wait_for(lifetime, 180)

    async def test_catalog_multiple_operations_and_model_failure_are_independent(self):
        calls = []
        def factory(options):
            identifier = options["id"]
            if identifier == "broken":
                raise RuntimeError("private path and credentials")
            operation = "transcription" if identifier == "speech" else "embedding"
            def infer(values):
                calls.append((identifier, values))
                return values
            return Backend(identifier + "-v1", operation, {}, lambda value: value, infer,
                lambda output, original, revision: {"output": output, "usage": {}}, lambda value: 1)
        registry = Registry(configuration("speech", "vectors", "broken"), {"fixture": factory})
        self.addAsyncCleanup(registry.close)
        app = App(registry, "fixture")
        status, catalog = await request(app, "GET", "/v1/models")
        self.assertEqual(status, 200)
        self.assertEqual([item["ready"] for item in catalog["models"]], [True, True, False])
        self.assertNotIn("private", json.dumps(catalog))
        for model, operation in [("speech", "transcription"), ("vectors", "embedding")]:
            status, result = await request(app, "POST", "/v1/infer", {"model": model, "revision": model + "-v1", "operation": operation, "input": [1, 2]})
            self.assertEqual((status, result["output"], result["operation"]), (200, [1, 2], operation))
        self.assertEqual(len(calls), 2)
        for revision, operation in [("latest", "transcription"), ("speech-v1", "embedding")]:
            status, _ = await request(app, "POST", "/v1/infer", {"model": "speech", "revision": revision, "operation": operation, "input": {}})
            self.assertEqual(status, 409)
        self.assertEqual((await request(app, "GET", "/v1/models", authorized=False))[0], 401)
        self.assertEqual(len(calls), 2, "Rejected requests did not execute")

    async def test_cancelled_running_computation_keeps_capacity_until_backend_finishes(self):
        entered, release = threading.Event(), threading.Event()
        def infer(values):
            entered.set()
            release.wait(5)
            return values
        pool = Pool(infer, 1, 1, 0, 0)
        self.addAsyncCleanup(pool.close)
        running = pool.submit("first")
        self.assertTrue(await asyncio.to_thread(entered.wait, 2))
        running.cancel()
        with self.assertRaises(Capacity):
            pool.submit("second")
        release.set()
        async with asyncio.timeout(2):
            while pool.active:
                await asyncio.sleep(0.001)
        self.assertEqual(await pool.submit("third"), "third")
        self.assertEqual(pool.served, 2)

    async def test_inference_failures_keep_their_cause_and_release_capacity(self):
        failure = None
        def infer(values):
            if isinstance(failure, Exception):
                raise failure
            return values if failure is None else failure
        backend = Backend("exact", "transcription", {}, lambda value: value, infer,
            lambda output, original, revision: {"output": output, "usage": {}}, lambda value: 1)
        registry = Registry(configuration("speech"), {"fixture": lambda options: backend})
        self.addAsyncCleanup(registry.close)
        app = App(registry, "fixture")
        value = {"model": "speech", "revision": "exact", "operation": "transcription", "input": "private input"}
        for failure in [MemoryError("private backend details"), TimeoutError("private backend details"), []]:
            with self.subTest(failure=type(failure).__name__), redirect_stderr(io.StringIO()) as diagnostic:
                status, result = await request(app, "POST", "/v1/infer", value)
                self.assertEqual((status, result), (503, {"error": "inference_failed"}))
                event = json.loads(diagnostic.getvalue())
                self.assertEqual(event["event"], "inference_failed")
                self.assertEqual(event["model"], "speech")
                self.assertEqual(event["errorType"], type(failure).__name__ if isinstance(failure, Exception) else "RuntimeError")
                self.assertGreaterEqual(event["durationMs"], 0)
                self.assertNotIn("private", diagnostic.getvalue())
        failure = None
        self.assertEqual((await request(app, "POST", "/v1/infer", value))[0], 200)
        for text, expected_status in [("\u6f22" * 21830, 200), ("\u6f22" * 21831, 503)]:
            with redirect_stderr(io.StringIO()):
                status, result = await request(app, "POST", "/v1/infer", {**value, "input": text})
            self.assertEqual(status, expected_status)
            self.assertEqual(result["output"] if status == 200 else result,
                text if status == 200 else {"error": "inference_failed"})
        self.assertEqual(registry.models["speech"].pool.active, 0)

    async def test_queued_cancellation_does_not_execute_or_reserve_future_capacity(self):
        calls = []
        pool = Pool(lambda values: calls.append(values) or values, 1, 2, 0, 0.05)
        self.addAsyncCleanup(pool.close)
        waiting = pool.submit("cancelled")
        waiting.cancel()
        self.assertEqual(await pool.submit("accepted"), "accepted")
        self.assertEqual(calls, [["accepted"]])

    async def test_transcription_codec_preserves_original_sample_count_and_exact_revision(self):
        pcm = b"\x00\x01" * 100
        self.assertEqual(transcription.decode({"pcm16": base64.b64encode(pcm).decode()}), pcm)
        result = transcription.result({"model": "exact", "samples": 100, "text": "Hello"}, pcm, "exact")
        self.assertEqual(result, {"output": {"samples": 100, "text": "Hello"}, "usage": {"audioSeconds": 100 / 16000}})
        for invalid in [{"pcm16": "AA=="}, {"pcm16": ""}, {"pcm16": "a" * 640004}]:
            with self.assertRaises(ValueError):
                transcription.decode(invalid)
        with self.assertRaises(ValueError):
            transcription.result({"model": "replacement", "samples": 100, "text": "Hello"}, pcm, "exact")

    async def test_invalid_transcript_does_not_reject_its_batch_neighbor(self):
        if find_spec("torch") is None or find_spec("numpy") is None:
            self.skipTest("The model server's tensor dependencies are not installed")
        import torch
        from backends.parakeet import Parakeet
        decoder = Parakeet.__new__(Parakeet)
        decoder.torch, decoder.device, decoder.identity = torch, torch.device("cpu"), "exact"
        decoder.model = SimpleNamespace(preprocessor=lambda audio: torch.zeros(1, 1, 1),
            sp=SimpleNamespace(DecodeIds=lambda ids: ["valid", "\u00e9" * 32769][ids[0]]))
        decoder.encode = lambda features, lengths: (features, lengths)
        decoder.decode = lambda encoded, lengths: [[index] for index in range(len(lengths))]
        backend = Backend("exact", "transcription", transcription.SCHEMA, transcription.decode,
            decoder.transcribe, transcription.result, len)
        config = configuration("speech")
        config["models"][0]["capacity"]["gather_ms"] = 1000
        registry = Registry(config, {"fixture": lambda options: backend})
        self.addAsyncCleanup(registry.close)
        app = App(registry, "fixture")
        with redirect_stderr(io.StringIO()):
            results = await asyncio.gather(*(request(app, "POST", "/v1/infer",
                {"model": "speech", "revision": "exact", "operation": "transcription",
                 "input": {"pcm16": base64.b64encode(bytes(samples * 2)).decode()}}) for samples in (1, 2)))
        self.assertEqual(results[0], (200, {"model": "speech", "revision": "exact", "operation": "transcription",
            "output": {"samples": 1, "text": "valid"}, "usage": {"audioSeconds": 1 / 16000}}))
        self.assertEqual(results[1], (503, {"error": "inference_failed"}))
        self.assertEqual(registry.models["speech"].pool.batches, 1)
        self.assertEqual(registry.models["speech"].pool.active, 0)


if __name__ == "__main__":
    unittest.main()
