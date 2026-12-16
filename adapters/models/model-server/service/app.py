"""Authenticated finite inference API shared by explicitly supported operations."""
import asyncio
import hmac
import json
import sys
from time import monotonic
from pool import Capacity
from registry import Registry


class App:
    def __init__(self, registry, key):
        if not key:
            raise ValueError("inference_key_required")
        self.registry, self.key = registry, ("Bearer " + key).encode()

    async def __call__(self, scope, receive, send):
        async def reply(status, value, maximum_bytes=None):
            body = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
            if maximum_bytes is not None and len(body) > maximum_bytes:
                raise ValueError("inference_result_exceeds_limit")
            await send({"type": "http.response.start", "status": status, "headers": [
                (b"content-type", b"application/json"), (b"cache-control", b"no-store"), (b"content-length", str(len(body)).encode())]})
            await send({"type": "http.response.body", "body": body})

        if scope["type"] != "http":
            return
        headers = dict(scope["headers"])
        if not hmac.compare_digest(headers.get(b"authorization", b""), self.key):
            return await reply(401, {"error": "unauthorized"})
        if scope["path"] == "/ready" and scope["method"] == "GET":
            return await reply(200, {"ready": True, "models": len(self.registry.models)})
        if scope["path"] == "/v1/models" and scope["method"] == "GET":
            return await reply(200, {"models": self.registry.catalog()})
        if scope["path"] != "/v1/infer" or scope["method"] != "POST":
            return await reply(404, {"error": "not_found"})
        if headers.get(b"content-type", b"").split(b";")[0] != b"application/json" or b"content-encoding" in headers:
            return await reply(415, {"error": "json_body_required"})
        future = disconnected = model = None
        started = monotonic()
        try:
            body = bytearray()
            try:
                async with asyncio.timeout(5):
                    while True:
                        event = await receive()
                        if event["type"] == "http.disconnect":
                            return
                        body.extend(event.get("body", b""))
                        if len(body) > 1048576:
                            return await reply(413, {"error": "audio_too_large"})
                        if not event.get("more_body", False):
                            break
            except TimeoutError:
                return await reply(408, {"error": "body_timeout"})
            try:
                value = json.loads(body)
                if not isinstance(value, dict) or set(value) != {"model", "revision", "operation", "input"} or any(not isinstance(value[key], str) for key in ("model", "revision", "operation")):
                    raise ValueError()
                model = self.registry.models.get(value["model"])
                if model is None:
                    return await reply(409, {"error": "model_unavailable"})
                backend = model.backend
                if value["revision"] != backend.revision or value["operation"] != backend.operation:
                    return await reply(409, {"error": "model_contract_changed"})
                decoded = backend.decode(value["input"])
            except (ValueError, TypeError):
                return await reply(400, {"error": "invalid_inference_input"})
            try:
                future = model.pool.submit(decoded)
            except Capacity:
                return await reply(429, {"error": "inference_at_capacity"})
            disconnected = asyncio.create_task(receive())
            done, _ = await asyncio.wait((future, disconnected), timeout=30, return_when=asyncio.FIRST_COMPLETED)
            if disconnected in done:
                return
            if future not in done:
                return await reply(504, {"error": "inference_deadline"})
            result = backend.result(future.result(), decoded, backend.revision)
            return await reply(200, {"model": model.id, "revision": backend.revision,
                "operation": backend.operation, **result}, maximum_bytes=131072)
        except Exception as error:
            sys.stderr.write(json.dumps({"event": "inference_failed", "model": model.id if model else None,
                "errorType": type(error).__name__, "durationMs": round((monotonic() - started) * 1000, 3)}) + "\n")
            return await reply(503, {"error": "inference_failed"})
        finally:
            if future is not None:
                if future.done() and not future.cancelled():
                    future.exception()
                future.cancel()
                model.pool.prune()
            if disconnected is not None:
                disconnected.cancel()
                await asyncio.gather(disconnected, return_exceptions=True)


class ModelServer:
    def __init__(self, configuration, key):
        if not key:
            raise ValueError("inference_key_required")
        self.configuration, self.key, self.worker = configuration, key, None

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            while True:
                event = await receive()
                if event["type"] == "lifespan.startup":
                    try:
                        registry = await asyncio.to_thread(Registry, self.configuration)
                        self.worker = App(registry, self.key)
                        await send({"type": "lifespan.startup.complete"})
                    except Exception as error:
                        sys.stderr.write(f"inference_startup_failed: {type(error).__name__}\n")
                        await send({"type": "lifespan.startup.failed", "message": "inference_startup_failed"})
                        return
                elif event["type"] == "lifespan.shutdown":
                    if self.worker:
                        await self.worker.registry.close()
                    await send({"type": "lifespan.shutdown.complete"})
                    return
        elif self.worker:
            await self.worker(scope, receive, send)
