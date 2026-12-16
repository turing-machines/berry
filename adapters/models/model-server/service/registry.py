"""Explicit backend registry inside the service; no dynamic module installation."""
from dataclasses import dataclass
from pool import Pool


@dataclass(frozen=True)
class Backend:
    revision: str
    operation: str
    schema: dict
    decode: object
    infer: object
    result: object
    size: object


class ParakeetBackend(Backend):
    def __init__(self, options):
        from backends.parakeet import Parakeet
        from operations import transcription
        if not isinstance(options, dict) or set(options) != {"directory", "weights_sha256", "tokenizer_sha256", "device", "threads", "quantize"}:
            raise ValueError("invalid_parakeet_configuration")
        model = Parakeet(**options)
        super().__init__(model.identity, "transcription", transcription.SCHEMA, transcription.decode,
                         model.transcribe, transcription.result, len)


class Model:
    def __init__(self, identifier, backend, capacity):
        self.id, self.backend = identifier, backend
        self.pool = Pool(backend.infer, capacity["slots"], capacity["batch"], capacity["queue"], capacity["gather_ms"] / 1000, backend.size)

    def describe(self):
        pool = self.pool
        return {"id": self.id, "revision": self.backend.revision, "ready": not pool.closed,
                "operations": [{"name": self.backend.operation, "input": self.backend.schema}],
                "capacity": {"slots": pool.slots, "batch": pool.batch, "queue": pool.queue,
                             "active": pool.active, "queued": len(pool.waiting), "served": pool.served, "batches": pool.batches}}


class Registry:
    def __init__(self, configuration, backends=None):
        backends = {"parakeet": ParakeetBackend} if backends is None else backends
        if not isinstance(configuration, dict) or set(configuration) != {"models"} or not isinstance(configuration["models"], list) or not 1 <= len(configuration["models"]) <= 32:
            raise ValueError("invalid_inference_configuration")
        ids = set()
        for item in configuration["models"]:
            if not isinstance(item, dict) or set(item) != {"id", "backend", "options", "capacity"} or not isinstance(item["id"], str) or not 1 <= len(item["id"]) <= 128 or item["id"] in ids or item["backend"] not in backends:
                raise ValueError("invalid_model_configuration")
            ids.add(item["id"])
            capacity = item["capacity"]
            if not isinstance(capacity, dict) or set(capacity) != {"slots", "batch", "queue", "gather_ms"} or any(type(capacity[key]) is not int for key in capacity):
                raise ValueError("invalid_inference_capacity")
            if not 1 <= capacity["slots"] <= 64 or not 1 <= capacity["batch"] <= 64 or not 0 <= capacity["queue"] <= 4096 or not 0 <= capacity["gather_ms"] <= 1000:
                raise ValueError("invalid_inference_capacity")
            if not isinstance(item["options"], dict):
                raise ValueError("invalid_model_options")
            if item["backend"] == "parakeet" and item["options"].get("device") == "cuda" and capacity["slots"] != 1:
                raise ValueError("cuda_requires_one_batch_slot")
        self.models, self.failures = {}, {}
        for item in configuration["models"]:
            try:
                self.models[item["id"]] = Model(item["id"], backends[item["backend"]](item["options"]), item["capacity"])
            except Exception as error:
                # Failure is scoped to this model. Do not expose paths, credentials
                # or arbitrary third-party exception bodies in the public catalog.
                self.failures[item["id"]] = type(error).__name__

    def catalog(self):
        return [model.describe() for model in self.models.values()] + [
            {"id": identifier, "ready": False, "error": "model_unavailable", "failureType": failure}
            for identifier, failure in self.failures.items()]

    async def close(self):
        for model in self.models.values():
            await model.pool.close()
