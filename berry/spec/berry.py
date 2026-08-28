#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import math
import pathlib
import re
import struct
import sys
from dataclasses import dataclass
from typing import Any


class CanonicalCodec:
    def encode(self, value: Any) -> bytes:
        return self._stringify(value).encode("utf-8")

    def decode(self, value: bytes) -> Any:
        decoded = json.loads(
            value.decode("utf-8"),
            parse_int=float,
            parse_float=float,
            parse_constant=lambda held: (_ for _ in ()).throw(ValueError(f"invalid number {held}")),
        )
        if self.encode(decoded) != value:
            raise ValueError("value is not canonical")
        return decoded

    def _stringify(self, value: Any) -> str:
        if value is None:
            return "null"
        if value is True:
            return "true"
        if value is False:
            return "false"
        if isinstance(value, str):
            self._scalar(value)
            return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            held = float(value)
            if isinstance(value, int) and int(held) != value:
                raise ValueError("integer is not exactly representable as binary64")
            return self._number(held)
        if isinstance(value, list):
            return "[" + ",".join(self._stringify(held) for held in value) + "]"
        if isinstance(value, dict) and all(isinstance(key, str) for key in value):
            keys = sorted(value.keys(), key=lambda key: tuple(ord(char) for char in key))
            return "{" + ",".join(self._stringify(key) + ":" + self._stringify(value[key]) for key in keys) + "}"
        raise ValueError("canonical codec refuses a non-JSON value")

    @staticmethod
    def _scalar(value: str) -> None:
        if any(0xD800 <= ord(char) <= 0xDFFF for char in value):
            raise ValueError("canonical codec refuses an unpaired surrogate")

    @staticmethod
    def _number(value: float) -> str:
        if not math.isfinite(value):
            raise ValueError("canonical codec refuses a non-finite number")
        if value == 0:
            return "0"
        bits = struct.unpack(">Q", struct.pack(">d", abs(value)))[0]
        exponent = (bits >> 52) & 0x7FF
        fraction = bits & ((1 << 52) - 1)
        coefficient = fraction if exponent == 0 else (1 << 52) | fraction
        binary_exponent = -1074 if exponent == 0 else exponent - 1023 - 52
        if binary_exponent >= 0:
            spelling = str(coefficient << binary_exponent)
        else:
            scale = -binary_exponent
            decimal = coefficient * (5 ** scale)
            while scale > 0 and decimal % 10 == 0:
                decimal //= 10
                scale -= 1
            digits = str(decimal)
            if scale == 0:
                spelling = digits
            elif len(digits) > scale:
                spelling = digits[:-scale] + "." + digits[-scale:]
            else:
                spelling = "0." + ("0" * (scale - len(digits))) + digits
        return "-" + spelling if value < 0 else spelling


@dataclass(frozen=True)
class Address:
    value: str

    PATTERN = re.compile(r"^sha256:[0-9a-f]{64}$")

    def __post_init__(self) -> None:
        if self.PATTERN.fullmatch(self.value) is None:
            raise ValueError("invalid address")

    @classmethod
    def derive(cls, domain: str, payload: bytes) -> "Address":
        prefix = b"\x01" if domain == "block" else b"\x00" if domain == "blob" else None
        if prefix is None:
            raise ValueError("unknown address domain")
        return cls("sha256:" + hashlib.sha256(prefix + payload).hexdigest())


class Contract:
    def check(self, directory: pathlib.Path) -> None:
        fixture = json.loads((directory / "block.json").read_text(encoding="utf-8"))
        canonical = fixture["canonical"].encode("utf-8")
        CanonicalCodec().decode(canonical)
        actual = Address.derive("block", canonical)
        if actual.value != fixture["address"]:
            raise AssertionError(f"address mismatch: {actual.value}")
        if Address.derive("blob", canonical) == actual:
            raise AssertionError("block and blob domains collided")
        vectors = json.loads((directory / "canonical.json").read_text(encoding="utf-8"))
        codec = CanonicalCodec()
        for vector in vectors:
            held = json.loads(vector["value"], parse_int=float, parse_float=float)
            actual_spelling = codec.encode(held).decode("utf-8")
            if actual_spelling != vector["canonical"]:
                raise AssertionError(f"canonical mismatch: {actual_spelling}")
            codec.decode(actual_spelling.encode("utf-8"))


class Command:
    def run(self, args: list[str]) -> int:
        if not args or args[0] != "check":
            print("usage: python3 spec/berry.py check [spec/kit]", file=sys.stderr)
            return 2
        directory = pathlib.Path(args[1] if len(args) > 1 else "spec/kit")
        Contract().check(directory)
        print("spec: canonical block identity holds")
        return 0


if __name__ == "__main__":
    raise SystemExit(Command().run(sys.argv[1:]))
