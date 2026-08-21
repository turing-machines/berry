#!/usr/bin/env python3
"""berry.py — a second implementation of the berry-1 contract (see CONTRACT.md).

Implements the frozen surface from the contract text alone: the canonical
serializer, addresses, the record grammar, the chain fold and the compile —
and checks itself against the conformance kit:

    python3 spec/berry.py check spec/kit

The check proves, byte for byte: every record on the kit tape re-serializes
to its own line (one serializer), the fold derives exactly the published
chain, and each published register file compiles to exactly the published
context. Green here means two independent implementations agree on the
medium — the contract holds outside its birth codebase.
"""

import json
import hashlib
import re
import sys

# \Z, never $: Python's $ also matches before a trailing newline, and a
# newline-tailed address must not read as an address (the reference refuses)
ADDRESS = re.compile(r"^sha256:[0-9a-f]{64}\Z")
PROVENANCES = ("model", "processor", "monitor", "world", "process")
STOPS = ("halt", "trap", "watchdog", "policy")


# --- the one serializer -------------------------------------------------

def _es_number(value: float) -> str:
    """The ECMAScript Number-to-String notation, which JCS (RFC 8785)
    requires: shortest round-trip digits in the ECMAScript fixed/exponent
    ranges. A native printer silently diverges at the thresholds (repr
    writes 1e+16 where ECMAScript writes 10000000000000000, 1e-05 where
    it writes 0.00001, e-07 where it writes e-7) — and one drifted byte
    is a fork of every address."""
    if value == 0.0:
        return "0"  # negative zero serializes as 0
    if value < 0.0:
        return "-" + _es_number(-value)
    if value.is_integer() and value < 1e21:
        return str(int(value))
    text = repr(value)  # shortest round-trip digits
    mantissa, _, exponent = text.partition("e")
    shift = int(exponent) if exponent else 0
    intpart, _, frac = mantissa.partition(".")
    if intpart != "0":
        digits = intpart + frac
        n = len(intpart) + shift
    else:
        lead = len(frac) - len(frac.lstrip("0"))
        digits = frac[lead:]
        n = shift - lead
    k = len(digits)
    if k <= n <= 21:
        return digits + "0" * (n - k)
    if 0 < n <= 21:
        return digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return "0." + "0" * (-n) + digits
    e = n - 1
    head = digits[0] + ("." + digits[1:] if k > 1 else "")
    return head + "e" + ("+" if e >= 0 else "-") + str(abs(e))


def canonical(value):
    """JCS (RFC 8785): sorted keys by UTF-16 code units, no whitespace,
    UTF-8; numbers finite in the ECMAScript notation. Byte-identical to
    the reference serializer — the check pins the RFC's appendix vector."""
    if value is None or value is True or value is False or isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("canonical: non-finite number")
        return _es_number(value)
    if isinstance(value, list):
        return "[" + ",".join(canonical(held) for held in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(
            json.dumps(key, ensure_ascii=False) + ":" + canonical(value[key])
            for key in sorted(value, key=lambda name: name.encode("utf-16-be"))
        ) + "}"
    raise ValueError("canonical: not a json value")


def address_of(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


# --- the record grammar -------------------------------------------------

def _is_number(value) -> bool:
    """A json number as the reference reads it: bool is a json literal,
    never a number (Python's bool subclasses int; JS typeof disagrees)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def is_content(value):
    if not isinstance(value, list):
        return False
    for part in value:
        if not isinstance(part, dict):
            return False
        kind = part.get("kind")
        if kind == "text":
            if not isinstance(part.get("text"), str):
                return False
        elif kind == "json":
            if "value" not in part:
                return False
        elif kind == "block":
            held = part.get("block")
            if not isinstance(held, str) or not ADDRESS.match(held):
                return False
        else:
            return False
    return True


def _spawn_ok(body) -> bool:
    """The context tag: absent, or a canonical address — present-and-null
    (or any non-address) refuses, the same reading as call/calls."""
    if "spawn" not in body:
        return True
    held = body["spawn"]
    return isinstance(held, str) and bool(ADDRESS.match(held))


def well_formed(body):
    kind = body.get("kind")
    if kind == "input":
        return _spawn_ok(body) and is_content(body.get("content"))
    if kind == "data":
        return is_content(body.get("content"))
    if kind == "output":
        if not _spawn_ok(body):
            return False
        completion = body.get("completion")
        if not isinstance(completion, dict):
            return False
        if completion.get("stop") not in STOPS:
            return False
        if not is_content(completion.get("content")):
            return False
        # present-and-null is not absent: the reference refuses "call": null
        if "call" in completion:
            call = completion["call"]
            if not (isinstance(call, dict) and isinstance(call.get("tool"), str)):
                return False
        if "calls" in completion:
            calls = completion["calls"]
            if not (isinstance(calls, list) and all(isinstance(held, dict) and isinstance(held.get("tool"), str) for held in calls)):
                return False
        return True
    if kind == "result":
        held = body.get("call")
        return (
            isinstance(held, str) and bool(ADDRESS.match(held)) and is_content(body.get("content"))
            and ("at" not in body or _is_number(body["at"]))
        )
    if kind == "bytes":
        blob = body.get("blob")
        return (
            isinstance(blob, str) and bool(ADDRESS.match(blob))
            and isinstance(body.get("mediaType"), str)
            and _is_number(body.get("size"))
        )
    return True  # unknown kinds are inert


def decode(record_id, line: str):
    try:
        value = json.loads(line)
    except ValueError:
        return None
    if not isinstance(value, dict):
        return None
    parents = value.get("parents")
    body = value.get("body")
    if not isinstance(parents, list) or not isinstance(body, dict):
        return None
    if value.get("provenance") not in PROVENANCES:
        return None
    if not isinstance(body.get("kind"), str) or not well_formed(body):
        return None
    for parent in parents:
        if not isinstance(parent, str) or not ADDRESS.match(parent):
            return None
    return {"id": record_id, "parents": parents, "body": body, "provenance": value["provenance"]}


def content_of(body):
    kind = body.get("kind")
    if kind in ("input", "data", "result"):
        return body.get("content", [])
    if kind == "output":
        return body.get("completion", {}).get("content", [])
    return []


# --- the tape and the fold ----------------------------------------------

def read_tape(path: str):
    """The log encoding: one record per line, the line being the record's
    canonical text — identity is the hash of those exact bytes."""
    order = []
    records = {}
    with open(path, "rb") as held:
        for raw in held.read().split(b"\n"):
            if raw == b"":
                continue
            record_id = address_of(raw)
            order.append((record_id, raw))
            try:
                line = raw.decode("utf-8")  # strict: bytes that are not UTF-8 are not a record
            except UnicodeDecodeError:
                continue
            decoded = decode(record_id, line)
            if decoded is not None:
                records[record_id] = decoded
    return order, records


def fold(order, records):
    read = records.get
    tip = None
    status = "open"
    inputs = []
    consumed = set()
    for record_id, _raw in order:
        block = read(record_id)
        if block is None:
            continue
        body = block["body"]
        kind = body.get("kind")
        if kind == "input":
            inputs.append(record_id)
            continue
        if kind in ("output", "result"):
            if tip is None:
                if kind != "output":
                    continue  # a result cannot start a chain
            elif not block["parents"] or block["parents"][0] != tip:
                continue
            tip = record_id
            if kind == "output":
                for parent in block["parents"]:
                    consumed.add(parent)
            if kind == "result":
                call = read(body.get("call"))
                tool = None
                if call is not None and call["body"].get("kind") == "output":
                    completion = call["body"].get("completion", {})
                    # the bundle's one reader: `calls`, else the lone `call`
                    bundle = completion.get("calls")
                    if not isinstance(bundle, list):
                        named = completion.get("call")
                        bundle = [named] if isinstance(named, dict) else []
                    slot = body.get("at")
                    index = int(slot) if isinstance(slot, (int, float)) else 0
                    named = bundle[index] if 0 <= index < len(bundle) else None
                    if isinstance(named, dict):
                        tool = named.get("tool")
                if tool == "close":
                    faulted = False
                    for part in body.get("content", []):
                        if part.get("kind") == "json":
                            held = part.get("value")
                            faulted = isinstance(held, dict) and "fault" in held
                            break
                    if not faulted:
                        status = "closed"
    chain = {"status": status, "inputQueue": [held for held in inputs if held not in consumed]}
    if tip is not None:
        chain["tip"] = tip
    return chain


# --- the compile ---------------------------------------------------------

def compile_context(records, chain, registers):
    read = records.get
    bindings = registers.get("bindings", {})
    system = []
    if registers.get("system") is not None:
        block = read(registers["system"])
        system.append(content_of(block["body"]) if block is not None else [])
    if bindings or any(registers.get(register) is not None for register in ("system", "model", "after", "tools")):
        region = {"processor": {"bindings": dict(bindings)}}
        for register in ("system", "model", "after"):
            if registers.get(register) is not None:
                region["processor"][register] = registers[register]
        if registers.get("tools") is not None:
            region["processor"]["tools"] = list(registers["tools"])
        system.append([{"kind": "json", "value": region}])

    # the address column: every window message wears its record's short id
    # (twelve hex of the digest) — the compiled context is addressed memory
    def column_of(address):
        return address[len("sha256:"):][:12]

    window = []
    cursor = chain.get("tip")
    while cursor is not None:
        if registers.get("after") is not None and cursor == registers["after"]:
            break
        block = read(cursor)
        if block is None:
            break
        body = block["body"]
        if body.get("kind") == "output":
            completion = body["completion"]
            message = {"id": column_of(cursor), "role": "assistant", "stop": completion["stop"], "content": completion["content"]}
            if completion.get("call") is not None:
                message["call"] = completion["call"]
            if completion.get("calls") is not None:
                message["calls"] = completion["calls"]
            window.append(message)
            nxt = None
            drawn = []
            for parent in block["parents"]:
                held = read(parent)
                if held is None:
                    continue
                held_kind = held["body"].get("kind")
                if nxt is None and held_kind in ("output", "result"):
                    nxt = parent
                elif held_kind == "input":
                    drawn.append(parent)
            for parent in reversed(drawn):
                held = read(parent)
                window.append({"id": column_of(parent), "role": "user", "content": content_of(held["body"]) if held else []})
            cursor = nxt
            continue
        if body.get("kind") == "result":
            message = {"id": column_of(cursor), "role": "result", "call": body["call"], "content": body["content"]}
            if body.get("at") is not None:
                message["at"] = body["at"]
            window.append(message)
            cursor = block["parents"][0] if block["parents"] else None
            continue
        break
    window.reverse()

    pending = []
    for held in chain.get("inputQueue", []):
        block = read(held)
        pending.append({"id": column_of(held), "role": "user", "content": content_of(block["body"]) if block else []})

    context = {"system": system, "messages": window + pending}
    if registers.get("tools") is not None:
        context["tools"] = list(registers["tools"])
    return context


# --- the check ------------------------------------------------------------

def check(kit_dir: str) -> int:
    failures = 0

    def report(name, ok, diagnostic=""):
        nonlocal failures
        print(("ok  " if ok else "FAIL") + " " + name + ("" if ok else " — " + diagnostic))
        if not ok:
            failures += 1

    order, records = read_tape(kit_dir + "/tape.log")

    # one serializer: every record's line IS its own canonical text
    stable = all(
        canonical(json.loads(raw.decode("utf-8"))) == raw.decode("utf-8")
        for record_id, raw in order
        if record_id in records
    )
    report("one serializer — every record re-serializes to its own line", stable,
           "a decodable line did not round-trip through the canonical serializer")

    # the serializer is JCS (RFC 8785): the appendix vector and the notation
    # thresholds pin the exact bytes a foreign printer must write
    tricky = "€$" + chr(0x0F) + "\n" + "A'B" + '"' + "\\" + "\\" + '"' + "/"
    vector = {"numbers": [333333333.33333329, 1e30, 4.5, 0.002, 1e-27], "string": tricky, "literals": [None, True, False]}
    expected = (
        '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$'
        + "\\u000f\\nA'B"
        + '\\"'
        + "\\\\\\\\"
        + '\\"'
        + '/"}'
    )
    thresholds = [(1e21, "1e+21"), (1e20, "100000000000000000000"), (1e16, "10000000000000000"),
                  (1e-6, "0.000001"), (1e-7, "1e-7"), (5e-324, "5e-324"), (-0.0, "0")]
    jcs = (canonical(vector) == expected
           and all(canonical(held) == text for held, text in thresholds)
           and canonical({"！": 1, "\U0001F600": 2}) == '{"\U0001F600":2,"！":1}')
    report("the serializer is JCS (RFC 8785) — the appendix vector serializes byte-identically", jcs,
           "the canonical notation diverged from the RFC's")

    # the record grammar's refusals, pinned against the reference: JSON null
    # where a field is optional, a boolean where a number is, a newline
    # riding inside an address — each is NOT a record there, so it must not
    # be one here (a record that decodes on one side alone forks the fold)
    zeros = "sha256:" + "0" * 64
    refused = [
        '{"body":{"kind":"output","completion":{"call":null,"content":[],"stop":"halt"}},"parents":[],"provenance":"model"}',
        '{"body":{"kind":"output","completion":{"calls":null,"content":[],"stop":"halt"}},"parents":[],"provenance":"model"}',
        '{"body":{"at":true,"call":"' + zeros + '","content":[],"kind":"result"},"parents":[],"provenance":"processor"}',
        '{"body":{"blob":"' + zeros + '","kind":"bytes","mediaType":"text/plain","size":true},"parents":[],"provenance":"world"}',
        '{"body":{"content":[],"kind":"input"},"parents":["' + zeros + '\\n"],"provenance":"world"}',
        '{"body":{"content":[],"kind":"input","spawn":null},"parents":[],"provenance":"world"}',
        '{"body":{"completion":{"content":[],"stop":"halt"},"kind":"output","spawn":"junk"},"parents":[],"provenance":"model"}',
    ]
    admitted = '{"body":{"kind":"output","completion":{"content":[],"stop":"halt"}},"parents":[],"provenance":"model"}'
    tagged = '{"body":{"completion":{"content":[],"stop":"halt"},"kind":"output","spawn":"' + zeros + '"},"parents":["' + zeros + '"],"provenance":"model"}'
    grammar = all(decode(zeros, line) is None for line in refused) and decode(zeros, admitted) is not None and decode(zeros, tagged) is not None
    report("the record grammar — null, boolean-as-number and a newline-tailed address are not records", grammar,
           "a line the reference refuses decoded here (or the control line did not)")

    with open(kit_dir + "/chain.json", "r", encoding="utf-8") as held:
        published_chain = held.read().rstrip("\n")
    derived = fold(order, records)
    report("the fold — the chain derives byte-identically", canonical(derived) == published_chain,
           "derived " + canonical(derived))

    with open(kit_dir + "/compiles.json", "r", encoding="utf-8") as held:
        published_compiles = held.read().rstrip("\n")
    cases = json.loads(published_compiles)
    rebuilt = []
    for case in cases:
        context = compile_context(records, derived, case["registers"])
        rebuilt.append({"context": context, "registers": case["registers"]})
    report("the compile — every register file compiles byte-identically", canonical(rebuilt) == published_compiles,
           "a compiled context diverged from the published one")

    if failures == 0:
        print("conformant: two implementations agree on the medium")
    return 1 if failures else 0


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "check":
        sys.exit(check(sys.argv[2]))
    print("usage: berry.py check <kit-dir>")
    sys.exit(2)
