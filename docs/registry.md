# The Registry — Types, Payloads, Actors

*The living companion of [block.md](block.md). The wire format is frozen
there; what grows — the set of block types, their payload conventions, the
reserved actors — lives here, additively, the way protocol numbers live in
a registry and not in the packet spec. A reader that meets an entry it does
not know applies block.md §5: carry it, verify it, never act on it.*

## Block types

| Type | Payload | Meaning |
|---|---|---|
| `user` | the text (a string), or `{ head }` — a QUOTING message: the envelope line rides the block, the content is the merge's second parent, materialized by every projection | Addressed to the line's owner: outside words, a call's args seeding a callee branch, the core's fault report, a delivery, the port's report. Authorship is in `by`. A string is literal words, never quoted. Core-authored envelope heads: `[<name>]` (a closed line's reply); `[<name> — a word back reaches it only through sys_out(to: "<name>")]` (a live process's settled answer or streamed chunk — protocol.ts `chunkHead`: the head names the channel back, because a reply laid on the reader's own line is a note the process never hears); `[<name> — N calls faulted this turn; the line WAITS: it acts again only when input lands on it]` (an alive stepped line's turn reply — protocol.ts `deliveryHead`); `[process X done/fault/ended] …` (a process's exit — protocol.ts `exitEnvelope`, whose plain-string forms land unquoted). |
| `assistant` | the text (a string) | What a model produced — or a process's settled output chunk, landing on its own line (concept §10). Authorship is in `by`. |
| `call` | `{ id, name, args }` — `args` is the raw string the caller emitted | A tool invocation — the call site on the caller's line. |
| `result` | `{ id, name, output?, fault? }` — `fault: true` marks a refused or failed act; `output` ABSENT on a clean merge means the callee's tip speaks through the second parent (the quote rule) | What the invocation returned; two parents when it merges a callee's branch. Inline `output` is words that exist nowhere else: systool returns, faults, a degraded call's ack, a multi-chunk stream whose tip alone would lose its head. Core-authored variants: a run's exit certificate lands on its own line with `id` = the RUN's name (`fault: true` a death, fault-less an act's ending — resume() re-reads it); a proof's verdict lands as `{ id: "proof", output }`, no `name` — the proof is the machine's own act, not a tool's. |
| `set` | `{ key, value?, at? }` — no value and no address clears the key; `at` is an address kept as written; the merge's second parent pins what it resolved to at the act | A cell: the image folds from these (concept §5). |
| `ref` | `{ name, at }` — a birth ref (its `at` a call site) carries the merge's second parent as its set-time pin: what the spawn's address resolved to at the birth | A durable name bound to a block; replayed at load — a name is never unbound, re-binding is its only amendment. The pin is bornTo's answer when the address never resolves on the tape (a peripheral path ingested at the spawn). |
| `data` | `{ blob, size, media?, name?, from? }` — `blob` is the full sha256 (lowercase hex) of the raw bytes in the container's blob store; `from` is the peripheral address an ingest read the bytes at | Raw bytes on the tape by reference; enters a window as its text head, the bytes stay beside the tape. `from` is provenance the revision seam re-reads: an act that runs or arms these bytes (sys_spawn, sys_set with an address) compares the source's current bytes and states a divergence in its ack. |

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

`user` is the default name for the outside actor at a single-user port —
configuration, not protocol. `berry` is the FIXED name of the root line —
the reset vector (concept §8): the seed's own cell key (`system/berry`)
speaks it, so it is wiring, not a knob. Any other name is free. An actor
name is never a LINE's name: a spawn asking for `core`, `port` or `user`
is qualified with its site, the way a living line's name is — a block
authored by an actor and a block landing on a line of the same name must
never be confusable. Binding a name to a key, and signing
blocks, are conventions layered above: a signature is detached (over the
address), never a field.
