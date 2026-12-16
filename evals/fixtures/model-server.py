"""Run the real inference API and PCM codec with a deterministic recognition backend."""
import asyncio
import os
import socket
import uvicorn
from app import App
from operations import transcription
from registry import Backend, Registry


def infer(batch):
    if batch != [bytes([17, 0, 29, 0])]:
        raise ValueError("unexpected_pcm_samples")
    return [{"model": "pinned", "samples": 2, "text": "two samples"}]


async def serve():
    backend = Backend("pinned", "transcription", transcription.SCHEMA, transcription.decode, infer, transcription.result, len)
    registry = Registry({"models": [{"id": "speech", "backend": "fixture", "options": {},
                                    "capacity": {"slots": 1, "batch": 1, "queue": 1, "gather_ms": 0}}]},
                        {"fixture": lambda _: backend})
    app = App(registry, os.environ["INFERENCE_KEY"])

    async def observed(scope, receive, send):
        print(scope["method"], scope["path"], flush=True)
        await app(scope, receive, send)

    try:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            print(listener.getsockname()[1], flush=True)
            config = uvicorn.Config(observed, lifespan="off", access_log=False, log_level="error")
            await uvicorn.Server(config).serve(sockets=[listener])
    finally:
        await registry.close()


asyncio.run(serve())
