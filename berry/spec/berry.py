#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import pathlib
import re
import struct
import sys
from dataclasses import dataclass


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


def main(args: list[str]) -> int:
    if not args or args[0] != "check":
        print("usage: python3 spec/berry.py check [spec/kit]", file=sys.stderr)
        return 2
    Contract().check(pathlib.Path(args[1] if len(args) > 1 else "spec/kit"))
    print("spec: canonical block identity holds")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
