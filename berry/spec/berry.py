#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import pathlib
import re
import struct
import sys
from dataclasses import dataclass
from typing import Any, Callable


ADDRESS = re.compile(r"^[0-9a-f]{64}$")


@dataclass(frozen=True)
class Block:
    data: bytes
    edges: tuple[str, ...]

    def __post_init__(self) -> None:
        if any(ADDRESS.fullmatch(edge) is None for edge in self.edges):
            raise ValueError("invalid edge address")
        if tuple(sorted(set(self.edges))) != self.edges:
            raise ValueError("edges are not a canonical set")

    def encode(self) -> bytes:
        return struct.pack(">I", len(self.edges)) + b"".join(bytes.fromhex(edge) for edge in self.edges) + self.data

    @property
    def address(self) -> str:
        return hashlib.sha256(self.encode()).hexdigest()

    @classmethod
    def decode(cls, encoded: bytes) -> "Block":
        if len(encoded) < 4:
            raise ValueError("block is truncated")
        count = struct.unpack(">I", encoded[:4])[0]
        boundary = 4 + count * 32
        if boundary > len(encoded):
            raise ValueError("block edge table is truncated")
        edges = tuple(encoded[offset:offset + 32].hex() for offset in range(4, boundary, 32))
        return cls(encoded[boundary:], edges)


class Memory:
    def __init__(self) -> None:
        self.blocks: dict[str, Block] = {}
        self.events: dict[str, dict[str, Any]] = {}

    def append(self, data: bytes, edges: tuple[str, ...]) -> str:
        block = Block(data, tuple(sorted(set(edges))))
        if any(edge not in self.blocks for edge in block.edges):
            raise ValueError("edge does not stand")
        self.blocks.setdefault(block.address, block)
        return block.address

    def event(self, edges: tuple[str, ...], semantic: dict[str, Any], encoded: dict[str, object]) -> str:
        ordered = tuple(sorted(set(edges)))
        address = self.append(json.dumps(encoded, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode(), ordered)
        self.events[address] = semantic
        return address

    def bundle(self, root: str) -> bytes:
        seen: set[str] = set()
        ordered: list[Block] = []

        def visit(address: str) -> None:
            if address in seen:
                return
            seen.add(address)
            block = self.blocks[address]
            for edge in block.edges:
                visit(edge)
            ordered.append(block)

        visit(root)
        return b"".join(struct.pack(">I", len(block.encode())) + block.encode() for block in ordered)

    def line(self, head: str) -> tuple[str, ...]:
        reverse: list[str] = []
        cursor: str | None = head
        while cursor is not None:
            reverse.append(cursor)
            event = self.events[cursor]
            if event["event"] == "origin":
                cursor = None
            elif event["event"] == "frame":
                request = self.events[event["request"]]
                cursor = request["predecessor"]
            else:
                cursor = event["predecessor"]
        return tuple(reversed(reverse))

    def registers(self, head: str) -> dict[str, str]:
        state: dict[str, str] = {}
        for address in self.line(head):
            event = self.events[address]
            if event["event"] == "origin":
                state = {"head": address, "base": address, "tag": address}
            elif event["event"] == "frame":
                request = self.events[event["request"]]
                call = request["call"]
                base = address if call["base"] == "head" else state["base"]
                state = {"head": address, "base": base, "tag": state["tag"], "frame": address}
            else:
                state["head"] = address
        return state


def replay() -> tuple[dict[str, str], bytes, dict[str, str], dict[str, str]]:
    memory = Memory()
    root = memory.append(b"root", ())
    child = memory.append(b"child", ())
    argument = memory.append(b"argument", ())

    def record(edges: tuple[str, ...], semantic: dict[str, Any], body: Callable[[dict[str, int]], dict[str, object]]) -> str:
        ordered = tuple(sorted(set(edges)))
        indices = {address: at for at, address in enumerate(ordered)}
        return memory.event(ordered, semantic, body(indices))

    origin = record((root, argument), {"event": "origin", "target": root, "argument": argument}, lambda edge: {"event": "origin", "target": edge[root], "argument": edge[argument]})
    call = {"kind": "call", "target": child, "base": "head", "argument": argument}
    request = record(
        (origin, child, argument),
        {"event": "output", "predecessor": origin, "call": call},
        lambda edge: {"event": "output", "finishReason": "tool", "items": [{"argument": edge[argument], "base": "head", "call": edge[child]}], "predecessor": edge[origin]},
    )
    frame = record((request,), {"event": "frame", "request": request, "slot": 0}, lambda edge: {"event": "frame", "request": edge[request], "slot": 0})
    selected = record((request, frame), {"event": "selection", "predecessor": request, "head": frame}, lambda edge: {"event": "selection", "head": edge[frame], "predecessor": edge[request]})
    returned = record((frame,), {"event": "output", "predecessor": frame}, lambda edge: {"event": "output", "finishReason": "stop", "items": [{"text": "child:done"}], "predecessor": edge[frame]})
    advanced = record((selected, returned), {"event": "selection", "predecessor": selected, "head": returned}, lambda edge: {"event": "selection", "head": edge[returned], "predecessor": edge[selected]})
    result = record((advanced, request, returned), {"event": "result", "predecessor": advanced, "request": request, "slot": 0, "value": returned}, lambda edge: {"event": "result", "predecessor": edge[advanced], "request": edge[request], "slot": 0, "value": edge[returned]})
    final = record((result,), {"event": "output", "predecessor": result}, lambda edge: {"event": "output", "finishReason": "stop", "items": [{"text": "root:done"}], "predecessor": edge[result]})
    addresses = {"root": root, "child": child, "argument": argument, "origin": origin, "request": request, "frame": frame, "selected": selected, "returned": returned, "advanced": advanced, "result": result, "final": final}
    return addresses, memory.bundle(final), memory.registers(final), memory.registers(returned)


class Contract:
    def check(self, directory: pathlib.Path) -> None:
        fixture = json.loads((directory / "block.json").read_text(encoding="utf-8"))
        block = Block(bytes.fromhex(fixture["data"]), tuple(fixture["edges"]))
        encoded = block.encode()
        if encoded.hex() != fixture["encoded"]:
            raise AssertionError("block encoding mismatch")
        if block.address != fixture["address"]:
            raise AssertionError("block address mismatch")
        if Block.decode(encoded) != block:
            raise AssertionError("block round trip mismatch")

        for invalid in (
            encoded[:3],
            struct.pack(">I", 1),
            struct.pack(">I", 2) + bytes.fromhex(fixture["edges"][1]) + bytes.fromhex(fixture["edges"][0]) + block.data,
            struct.pack(">I", 2) + bytes.fromhex(fixture["edges"][0]) * 2 + block.data,
        ):
            try:
                Block.decode(invalid)
            except ValueError:
                continue
            raise AssertionError("invalid block encoding was accepted")

        replay_fixture = json.loads((directory / "replay.json").read_text(encoding="utf-8"))
        addresses, bundle, final_registers, child_registers = replay()
        if addresses != replay_fixture["addresses"]:
            raise AssertionError("execution address replay mismatch")
        if bundle.hex() != replay_fixture["bundle"]:
            raise AssertionError("execution Bundle replay mismatch")
        if final_registers != {"head": addresses["final"], "base": addresses["origin"], "tag": addresses["origin"]}:
            raise AssertionError("root register replay mismatch")
        if child_registers != {"head": addresses["returned"], "base": addresses["frame"], "tag": addresses["origin"], "frame": addresses["frame"]}:
            raise AssertionError("child register replay mismatch")


def main(args: list[str]) -> int:
    if not args or args[0] != "check":
        print("usage: python3 spec/berry.py check [spec/kit]", file=sys.stderr)
        return 2
    Contract().check(pathlib.Path(args[1] if len(args) > 1 else "spec/kit"))
    print("spec: canonical block, Bundle, and execution replay hold")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
