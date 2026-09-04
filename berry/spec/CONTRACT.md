# Berry interoperability contract

This directory pins Block, Bundle, and execution replay identity shared by
independent Berry implementations. Runtime behavior is governed by
`ARCHITECTURE.md`.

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

`replay.json` pins one closed-call graph containing an addressed argument, origin, request, frame,
child-head selections, result, and terminal output. The TypeScript runtime and
the independent Python witness construct it from semantic events and must derive
the same Addresses, register folds, and complete Bundle bytes.
