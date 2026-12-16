import copy
import importlib.util
import inspect
import json
import os
import sys
import traceback

# Reserve stdout strictly for Runner Protocol NDJSON frames; redirect authored
# print() calls to stderr so logs never corrupt protocol framing.
_protocol_out = sys.stdout
sys.stdout = sys.stderr


def _send(obj):
    _protocol_out.write(json.dumps(obj) + "\n")
    _protocol_out.flush()


def _recv():
    line = sys.stdin.readline()
    if not line:
        raise EOFError("Runner Protocol stream closed")
    return json.loads(line)


class _Suspend(BaseException):
    """Internal control-flow signal yielding a durable kernel Suspension."""
    def __init__(self, op_id, wait):
        self.op_id = op_id
        self.wait = wait


class CallHandle:
    def __init__(self, ctx, call_id):
        self.id = call_id
        self._ctx = ctx

    def wait(self):
        return self._ctx._wait_call(self.id)

    def read(self):
        return self._ctx._read_call(self.id)


class RuntimeContext:
    def __init__(self, req, replay_done=None):
        self.session_id = req["sessionId"]
        self.thread_id = req["threadId"]
        self.call_id = req["callId"]
        self.root_dir = req["rootDir"]
        self.value_bytes = req["valueBytes"]
        self.remaining_calls = req["budget"]["remainingCalls"]
        self.remaining_time_ms = req["budget"]["remainingTimeMs"]
        self.continuation = None if replay_done is not None else req.get("continuation")
        self.resumption = None if replay_done is not None else req.get("resumption")
        self._seq = 0
        self._replay_done = replay_done
        self._op_seq = 0

    def _rpc(self, op, **fields):
        self._seq += 1
        req_id = self._seq
        _send({"id": req_id, "op": op, **fields})
        reply = _recv()
        if reply.get("id") != req_id:
            raise RuntimeError("Out-of-order Runner Protocol reply")
        if not reply.get("ok"):
            raise RuntimeError(reply.get("error", "Runtime operation failed"))
        return reply.get("value")

    def _durable(self, wait):
        op_id = self._op_seq
        self._op_seq += 1
        if op_id < len(self._replay_done):
            record = self._replay_done[op_id]
            if record["id"] != op_id:
                raise RuntimeError("Routine did not reach the recorded operation")
            if "value" not in record:
                return self._rpc("replay.read", index=op_id)
            return copy.deepcopy(record["value"])
        raise _Suspend(op_id, wait)

    def _wait_call(self, call_id):
        if self._replay_done is not None:
            return self._durable({"operation": "call.wait", "calls": [{"id": call_id}]})
        return self._rpc("call.wait", callId=call_id)

    def _read_call(self, call_id):
        if self._replay_done is not None:
            return self._durable({"operation": "call.read", "id": call_id})
        return self._rpc("call.read", callId=call_id)

    def start_call(self, target, input=None, access=None):
        if self._replay_done is not None:
            wait = {"operation": "call.start", "binding": target, "input": input}
            if access is not None:
                wait["access"] = access
            res = self._durable(wait)
            return CallHandle(self, res["id"])
        payload = {"target": target, "input": input}
        if access is not None:
            payload["access"] = access
        result = self._rpc("call", **payload)
        return CallHandle(self, result["callId"])

    def call(self, target, input=None, access=None):
        return self.start_call(target, input, access).wait()

    def write(self, value):
        if self._replay_done is not None:
            self._durable({"operation": "io.write", "value": value})
            return None
        return self._rpc("io.write", value=value)

    def read(self):
        if self._replay_done is not None:
            return self._durable({"operation": "io.read"})
        return self._rpc("io.read")

    def delay(self, ms):
        if self._replay_done is not None:
            self._durable({"operation": "timer.delay", "ms": ms})
            return None
        return self._rpc("timer.delay", ms=ms)


def _annotation_to_schema(ann):
    if ann is inspect.Parameter.empty or ann is None:
        return {}
    if ann is str:
        return {"type": "string"}
    if ann is int:
        return {"type": "integer"}
    if ann is float:
        return {"type": "number"}
    if ann is bool:
        return {"type": "boolean"}
    if ann is list:
        return {"type": "array"}
    if ann is dict:
        return {"type": "object"}
    return {}


def _load_module(root_dir, rel_file):
    abs_path = os.path.abspath(os.path.join(root_dir, rel_file))
    if root_dir not in sys.path:
        sys.path.insert(0, root_dir)
    spec = importlib.util.spec_from_file_location("berry_pkg_module", abs_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load Python module: {rel_file}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _resolve_fn(mod, export_name, rel_file):
    if export_name == "default":
        fn = getattr(mod, "main", None) or getattr(mod, "run", None)
    else:
        fn = getattr(mod, export_name, None)
    if not callable(fn):
        raise RuntimeError(f"Export '{export_name}' not found or not callable in {rel_file}")
    return fn


def _parameters(fn):
    params = inspect.signature(fn).parameters.values()
    fields = [p for p in params if p.name not in ("ctx", "context")]
    schema = getattr(fn, "input_schema", None)
    raw = len(fields) == 1 and (isinstance(schema, dict) or (
        fields[0].name in ("input", "args", "data") and fields[0].annotation in (inspect.Parameter.empty, dict)
    ))
    return params, fields, raw, schema


def _describe_fn(fn, export_name, rel_file):
    name = os.path.splitext(os.path.basename(rel_file))[0] if export_name == "default" else export_name
    _, fields, raw, schema = _parameters(fn)
    if not isinstance(schema, dict):
        schema = {} if raw else {"type": "object"}
        if fields and not raw:
            schema["properties"] = {p.name: _annotation_to_schema(p.annotation) for p in fields}
            required = [p.name for p in fields if p.default is inspect.Parameter.empty]
            if required:
                schema["required"] = required
    return {"id": name, "description": inspect.getdoc(fn) or "", "input": schema, "output": {}}


def _invoke_entry(fn, inp, ctx):
    params, fields, raw, _ = _parameters(fn)
    kwargs = {fields[0].name: inp} if raw else dict(inp) if fields else {}
    args = []
    for p in params:
        if p.name in ("ctx", "context"):
            kwargs[p.name] = ctx
        if p.kind == inspect.Parameter.POSITIONAL_ONLY:
            args.append(kwargs.pop(p.name, p.default))
    return fn(*args, **kwargs)


def main():
    req = _recv()
    op = req.get("op")
    root_dir = req["rootDir"]
    rel_file = req["file"]
    try:
        mod = _load_module(root_dir, rel_file)
        if op == "describe":
            operations = [_describe_fn(_resolve_fn(mod, name, rel_file), name, rel_file) for name in req["exports"]]
            _send({"op": "describe.result", "operations": operations})
            return
        if op == "exec":
            export_name = req["exportName"]
            cont = req.get("continuation")
            if cont is not None and cont.get("position") != "__replay__":
                ctx = RuntimeContext(req, replay_done=None)
                fn = _resolve_fn(mod, cont["position"], rel_file)
                step = dict(req.get("resumption") or {})
                step["input"] = req.get("input")
                step["state"] = cont.get("state")
                sig = inspect.signature(fn)
                raw = fn(step, ctx) if len(sig.parameters) >= 2 else fn(step)
            else:
                ctx = RuntimeContext(req, replay_done=cont["state"]["done"])
                fn = _resolve_fn(mod, export_name, rel_file)
                try:
                    raw = _invoke_entry(fn, req.get("input"), ctx)
                    if ctx._op_seq < len(ctx._replay_done):
                        raise RuntimeError("Routine ended before replay completed")
                except _Suspend as suspended:
                    _send({
                        "op": "suspend",
                        "continuation": {"position": "__replay__", "state": {"consuming": suspended.op_id}},
                        "wait": suspended.wait,
                    })
                    return
            if isinstance(raw, dict) and "resume" in raw and "wait" in raw and callable(raw["resume"]):
                pos = raw["resume"].__name__
                if getattr(mod, pos, None) is not raw["resume"]:
                    raise RuntimeError(f"Suspension resume handler '{pos}' must be a top-level function in {rel_file}")
                _send({
                    "op": "suspend",
                    "continuation": {"position": pos, "state": raw.get("state")},
                    "wait": raw["wait"],
                })
                return
            _send({"op": "return", "outcome": {"status": "completed", "value": raw}})
            return
        raise RuntimeError(f"Unknown Runner Protocol op: {op}")
    except Exception as exc:
        if op == "exec":
            _send({"op": "return", "outcome": {"status": "failed", "value": f"{type(exc).__name__}: {exc}"}})
        else:
            traceback.print_exc(file=sys.stderr)
            sys.exit(1)


if __name__ == "__main__":
    main()
