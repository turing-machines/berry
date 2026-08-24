#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import pathlib
import re
import sys
from dataclasses import dataclass
from typing import Any


class CanonicalCodec:
    def encode(self, value: Any) -> bytes:
        return json.dumps(
            value,
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")

    def decode(self, value: bytes) -> Any:
        decoded = json.loads(value.decode("utf-8"))
        if self.encode(decoded) != value:
            raise ValueError("value is not canonical")
        return decoded


@dataclass(frozen=True)
class Address:
    value: str

    PATTERN = re.compile(r"^sha256:[0-9a-f]{64}$")

    def __post_init__(self) -> None:
        if self.PATTERN.fullmatch(self.value) is None:
            raise ValueError("invalid address")

    @classmethod
    def derive(cls, domain: str, payload: bytes) -> "Address":
        prefix = b"\x01" if domain == "record" else b"\x00" if domain == "leaf" else None
        if prefix is None:
            raise ValueError("unknown address domain")
        return cls("sha256:" + hashlib.sha256(prefix + payload).hexdigest())


class Contract:
    def check(self, directory: pathlib.Path) -> None:
        fixture = json.loads((directory / "record.json").read_text(encoding="utf-8"))
        canonical = fixture["canonical"].encode("utf-8")
        CanonicalCodec().decode(canonical)
        actual = Address.derive("record", canonical)
        if actual.value != fixture["address"]:
            raise AssertionError(f"address mismatch: {actual.value}")
        if Address.derive("leaf", canonical) == actual:
            raise AssertionError("record and leaf domains collided")


class Command:
    def run(self, args: list[str]) -> int:
        if not args or args[0] != "check":
            print("usage: python3 spec/berry.py check [spec/kit]", file=sys.stderr)
            return 2
        directory = pathlib.Path(args[1] if len(args) > 1 else "spec/kit")
        Contract().check(directory)
        print("spec: canonical record identity holds")
        return 0


if __name__ == "__main__":
    raise SystemExit(Command().run(sys.argv[1:]))
