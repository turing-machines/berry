# Berry Memory interoperability contract

This directory pins the byte identity shared by independent Berry
implementations. Runtime behavior is governed by `ARCHITECTURE.md`.

An address is exactly 32 bytes and is written as 64 lowercase hexadecimal
digits at boundaries. It is SHA-256 of the complete canonical Block bytes.

A Block is uninterpreted finite `data` plus a finite mathematical set of edge
addresses. Its canonical bytes are:

```text
u32be edge-count
32-byte edges sorted by unsigned byte value
data bytes
```

Duplicate or out-of-order edges are invalid. The encoding has no domain tag,
type tag, magic, version, data length, or repeated address. EOF bounds `data`.

Run the independent witness with:

```sh
python3 spec/berry.py check spec/kit
```
