# The Registry — Types, Payloads, Actors

*The living companion of [block.md](block.md). The wire format is frozen
there; what grows — the set of block types, their payload conventions, the
reserved actors — lives here, additively, the way protocol numbers live in
a registry and not in the packet spec. A reader that meets an entry it does
not know applies block.md §5: carry it, verify it, never act on it.*

## Block types

| Type | Payload | Meaning |
|---|---|---|
| `user` | the text (a string), or `{ head }` — a QUOTING message: the envelope line rides the block, the content is the merge's second parent, materialized by every projection | Addressed to the line's owner: outside words, a call's args seeding a callee branch, the core's fault report, a job's delivery (`{ head: "[job X done — 2 calls, 1 faulted]" }` + the block that speaks the run's reply — the tip unless a standing challenge sits above it; the head tallies the run's calls and faults), the port's report. Authorship is in `by`. A string is literal words, never quoted. |
| `assistant` | the text (a string) | What a model produced. |
| `call` | `{ id, name, args }` — `args` is the raw string the caller emitted | A tool invocation — the call site on the caller's line. |
| `result` | `{ id, name, output?, fault? }` — `fault: true` marks a refused or failed act; `output` ABSENT on a clean merge means the callee's tip speaks through the second parent (the quote rule) | What the invocation returned; two parents when it merges a callee's branch. Inline `output` is words that exist nowhere else: code and systool returns, faults. |
| `set` | `{ key, value?, at? }` — no value and no address clears the key; `at` is an address kept as written; the merge's second parent pins what it resolved to at the act | A cell: the image folds from these (concept §5). |
| `ref` | `{ name, at }` | A durable name bound to a block; replayed at load — a name is never unbound, re-binding is its only amendment. |
| `data` | `{ blob, size, media?, name? }` — `blob` is the full sha256 (lowercase hex) of the raw bytes in the container's blob store | Raw bytes on the tape by reference; enters a window as its text head, the bytes stay beside the tape. |

Payload conventions are normative for core-authored blocks; readers apply
block.md §5 to everything else.

## Reserved actors

`by` is an opaque string. Two names belong to the machine and are
unassignable to the outside — provenance is stamped by the port from the
session it admitted, never read from the wire (concept §7):

| Actor | Meaning |
|---|---|
| `core` | The machine itself: boot's writes, fault traces, configuration. The reactive law and boot's sovereignty key on this name. |
| `port` | A port's own acts. |

`user` is the default name for the outside actor at a single-user port;
`berry` is the default main agent's name — both configuration, not
protocol. Any other name is free. Binding a name to a key, and signing
blocks, are conventions layered above: a signature is detached (over the
address), never a field.
