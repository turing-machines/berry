# Berry Reference Implementation

A from-scratch reference implementation of the Berry-1 canonical language
machine, written against `ARCHITECTURE.md` (First Draft, normative). The
document defines the machine; the code tests it.

The machine is bare by design: one tape, one chain, one register file, one
ALU. Processes, spawning and inter-context messaging are the monitor's
concern (§13) — a future layer of data and programs over the same tape,
never atoms of the machine.

## Layout

- `ARCHITECTURE.md` — the canon: five organs, four corrections, the laws,
  the contract (§11), conformance (§12), the monitor roadmap (§13)
- `tape/` — addresses and the one serializer; the append-only tape (memory
  and file); the record format with its laws (referential closure, the one parent
  rule); the closure — the unit of exchange as a graph over records (the
  reach, its commit order, a bundle's one root, the tape edges); the
  bundle — the closure's one byte form (record lines, an empty line, the
  payloads led by their addresses), streamed through the endpoint and kept
  as a file alike
- `processor/` — the processor: the register file (`registers.ts` — head,
  base, tag, frame; the spine — the one chain walk; restore), the window
  (`compile.ts` — the tape into the model's context: the declaration the
  frame names, the argument that stands first, the spine from base to
  head, the zipper, the collapse, the address table), the address
  (`address.ts` — `#` and twelve hex, the one operand), decode
  (`parse.ts` — the output against the step's tools and the visible set,
  written addresses as designations), the record (`record.ts`), the step
  (`step.ts` — compile → infer → parse → append → commit), the loop
  (`loop.ts` — run = unfold step; the processor's own words declared and
  served there: `load`, `store`, `set` (the register write: `base`, a ratchet; `env`, the executor's environment), `call` (the
  activation record: `system` an address, `input` the argument); other
  words through the handler table), replay and restore (`replay.ts`),
  permissions and the handler ABI (`tools.ts`), the exception classes
  (`exceptions.ts`), limits and the policy seam
- `monitor/` — the next layer over the processor (§13): the services
  (switch, attach, send), the return program, the scheduler, the eviction
  program and the process table. NOT IN THIS TREE YET: the processor was
  rebuilt from scratch on its derived foundation, and the monitor is
  rebuilt next over it; until it stands the page's process table is empty
- `model/` — the compute organ interface, a scripted model for tests,
  the model catalog reader
- `adapters/` — dialect adapters (§4): vendor notations die here; the trap
  table projects as wire tools; `openai` and `openrouter` ride their
  official libraries; storage media (memory, file) live here too
- `catalog/` — the model catalog: providers and model entries in YAML; keys
  stay in the environment variables the catalog names; an entry may pin the
  upstream hosts a router runs it on (a host that drops tool calls reads as a
  model that halts mid-task)
- `world/` — ports: the world writing onto the tape — the bundle in (the import law), the port's boot block, the clock;
  peers (identity, the roster, the message that names its sender, the far
  road of `send`)
- `server/` — the endpoint (§8): plain JSON HTTP for reads and writes, one
  WebSocket for notifications that carry no data (a write commits, the client
  re-reads); `wire.ts` is the protocol's one statement with zero imports
- `clients/app/` — ONE universal Expo codebase: web, iOS and Android from
  the same sources (desktop hosts the web export); the machine is the only
  truth — the client renders the tape and speaks through ports
- `tests/` — conformance: the §12 tests plus every law pinned during
  hardening, the adapter tests and the endpoint tests (no network — a
  fake wire)

## Conformance

```sh
npx tsc -p tsconfig.json          # types are part of the laws
npx tsx --test tests/*.test.ts    # the tests
```

## Live

```sh
npx tsx live.ts <catalog-model> "<prompt>"    # one real model, one settled trace
```

## Memory and the world: closures in and out

The machine has no disk. Its memory is the tape — a Merkle DAG of
records — and the one unit of exchange between that memory and the world
is the CLOSURE: a root with everything it reaches. In: the import door
(`POST /closure`, a bundle verified by its own hashes and appended whole
or not at all) and the fold at power-on; out: a root's bundle
(`GET /closure?root=…`), a checkout into a directory, a root handed to a
peer. The same idea as the classical machine's memory against its I/O —
the world's files, pages, messages enter as records and leave as records.

THE START takes a closure, optionally, and the start parameters — nothing
else. `seed/` is a directory OUTSIDE the machine; `run dev` is the
bootloader: it folds the seed into a bundle with the shell utility
(`scripts/bundle.ts fold seed --out <file>`; `scripts/directory.ts` is
the converter — the tree form of `tape/tree.ts`, a data record whose json
`{ tree: { name: address } }` names its children, each child also a typed
block part; a small UTF-8 file a text record, anything else a payload
whose leaves travel in the bundle, mapped onto the files and never held)
and hands the machine the file (`BERRY_IMAGE`), which the composition root
opens as a stream. A closure STREAMS, in and out, always — the bundle has
one form and two ends, `bundleOf` out and `openBundle` in, no whole-in-memory
twin: the machine takes the stream into its tape by the import law
(`world/bundle.ts`, verify ∘ append, whole or nothing — the same law as the
door) — that closure is the IMAGE the machine starts from; identical
records collapse, so an unchanged seed costs nothing at the next power-on
and a changed file costs its path to the root; nothing of the seed is
copied into the machine's directory — the machine holds the tape, its
leaves and the durable root, and nothing else, and knows no directory, no
seed, no file. Without an image the machine starts from the BARE genesis:
an empty declaration, no name under it, the processor's own words alone.
The genesis is the boot block (`world/port.ts`, one layout): the
declaration — what the image's root names `system.md`, the one boot
convention — and, as block parts, the image's root — and on a rebirth the
previous head — so the root stands in the system text as an address:
`load` it to see the tree — the names beside their addresses — and `load` a
record's address to read it; the address is the one operand that reaches
the tape (no name, no path: every hop is a load). Power-on is one fixed
rule, the reset vector: a root restores its line; no root loads the boot
block; a root whose line was born under another image loads it again (a
changed image is a boot, not a resume; the monitor's spawn will switch
processes instead). The model is never called at power-on: the write is
the activation.

## The computer's sandbox

NOT IN THE LIVE COMPOSITION: the computer (`world/computer.ts`, the
program-running peripheral) stands from the previous core and is not wired
into the v2 machine; the machine has no disk — a computer, when it returns,
is a peripheral device beside the tape.

A program runs sandboxed: an empty manifest at the boundary, an environment
minus every handle the machine itself consumes, its own session and
process group, and — through bubblewrap — a filesystem in which the
machine's own directory (tape, blob store, private key, roster) does not
exist; the partition is bound back in as the program's one window, the
host's tools and caches stay as they are. `apt install bubblewrap` (or
a `bwrap` on PATH); without it the machine starts, runs programs
unsandboxed and says so in the log; `BERRY_SANDBOX=off` refuses the sandbox
knowingly.

## Time

The processor is timeless: the compile is a function of the tape and the
registers, and the register file is configuration, never a clock. The time
of day is a device of the world (`world/clock.ts`, driven by the host's
clock in `adapters/host-clock.ts`, configured by the composition) and enters
the machine as content alone: every message the world speaks leads with
`{ at: "<RFC 3339>" }` — the moment it was spoken, by its sender's clock
(the endpoint timestamps the operator's words, a machine timestamps its own before
they travel, the session manager timestamps a program's frames); `date` reads
the time now as the tool call's result; a wake at an absolute moment is a
spawned program sleeping to its target. A machine without a clock timestamps
nothing and is lawful — the spec kit and the tests run on fixed
readings.

## Closures

The unit of exchange is the closure (§8): a message is a closure with one
root, a routine or document tree is a closure whose root is a tree record.
Committing is quiet and idempotent. A closure travels as a BUNDLE — its one
byte form: record lines (leaves before roots), an empty line, then the
payloads led by their addresses — the body of `POST /closure`, the
answer of `GET /closure?root=`, and a file you can carry.

```sh
npx tsx scripts/bundle.ts fold ./seed --out image.bundle      # directory -> a bundle file (the image a machine starts from)
npx tsx scripts/bundle.ts commit ./research --send          # directory -> a running machine's memory, root to the processor
npx tsx scripts/bundle.ts read sha256:… ./out               # a root's bundle -> directory (text leaves and payloads)
```

## Peers

NOT IN THE LIVE COMPOSITION: the federation organs (`world/peer.ts`,
`peer.ts`, the `deliver` word, the roster, the far road of `send`) stand
from the previous core and are not wired into the v2 machine yet; the text
below describes them as they were built and will be rebuilt over the v2
core (the closure as the unit of exchange holds for them too — a peer's
message enters by the import law).

A machine's directory holds its identity (`peer.key`, assigned at first
power-on — the public name `ed25519:<64 hex>` is the machine's name
among machines) and its ROSTER (`peers.json` — the machines it knows,
by name, with the place of each endpoint when known). The roster is the
operator's act, and the file is read live — `peer.ts add` takes effect
at once: its names admit a signed bundle at the endpoint, and it commits as
the `peers` partition so the
model can `load peers` and `deliver { to: <name>, input, blocks? }` —
the port's own act on another machine's tape, a world tool (the
monitor's `send` mails a process here; nothing of it is this); `blocks`
carries a file, a folder or a record along — its reach commits there under
the same addresses, payloads across the blob store, and a named one appears
in the far workspace at `uploads/<name>`. A peer's message commits as an input leading with `{ peer: <its name> }` — the
name the endpoint verified against the signing key, readable where the
words stand (the compile carries content, never provenance).

```sh
npx tsx peer.ts id                                     # this machine's name — hand it to the other side
npx tsx peer.ts add ed25519:… --url http://host:8787   # know a machine and its endpoint — admitted at once
npx tsx peer.ts add ed25519:… --via ed25519:…          # a machine behind a wall: reached through that relay's mail
npx tsx peer.ts send ed25519:… "hello"                 # one signed message onto its tape, from the shell
npx tsx peer.ts commit ed25519:… sha256:…                # carry a closure (payloads included) onto its tape
```

A machine's message is answered by construction: a turn it woke that idles
without delivering is returned to it by the machine (the return program
over the federation edge — the last words, with every address they
write attached as a named file), and a return wakes no return. A machine
behind a wall (a phone, a laptop behind NAT) has a name and no place: its
roster names a relay (`peer.ts add <name> --via <relay>`) whose endpoint
holds mail for it (`POST /mail?to=`, a bundle left by a known key, the
relay's machine never woken); it opens the socket to the relay itself
and pulls its messages into its own endpoint — `deliver` and the return take
that road when the roster says `via`.

## Server and client

The endpoint speaks plain JSON; one WebSocket carries notifications that hold no data
(the tape moved — re-read your endpoints); `GET /stream` streams the cycle
in flight as server-sent events — the pass's start, the model's words as they
form, the volume of its reasoning, the call it writes (the tool's name and
the size of its arguments so far), the loop's word when a pass cannot run —
provisional by definition: the client folds it with the page into one
activity (waiting for the model · thinking · answering · calling a tool ·
running the trap's tools · retrying) and replaces the ghost with the record the tape
notification brings. Every model streams (one road); the record is
what the adapter's fold assembled, never what was watched.

```sh
npm run dev          # the endpoint + the Expo web client in one terminal
npm run dev:fresh    # same, erasing the tape first
BERRY_WEB=off npm run dev   # the endpoint alone (the web client is a dial)
npm start            # just the endpoint (http://127.0.0.1:8787)
npm run desktop      # Windows desktop build -> commits at C:\Berry (WSL builds, Windows runs)
npm run check        # typecheck (machine + client) and every test
npm run arch         # the dependency rules as one executable fact (runs before test/desktop/dev anyway)
```

The client also runs per platform: `cd clients/app && npx expo start`
(web, iOS, Android from one codebase).

## Addresses

The model's window is addressed memory: every message begins with its
record's address in brackets — the column — and every record named
inside a message shows as an address (`#` and twelve hex of the record's
hash; the window shows no raw `sha256:`). The address is the one operand
that reaches the tape: `load` reads a record by it, `set { base }` moves the
window to it (forward only), a written address is a citation — an edge of
the record that wrote it, so the named record stays reachable after the
window moves on. Only a visible address may be written: one the window
rendered or delivered (the visible set); any other token is refused
(`address_not_found`), never looked up. A STRUCTURE is a stored note that
names records by address — one name and its address per line (a list, a
queue, a table of results), a symbol and one address (a cell of a chain):
every written address is an edge, and loading the note brings every named
record back into the window — `store` is the one write, the structure is
the note's form (as a struct of pointers is words in memory). A tree
(`{ tree: { name: address } }`, the tape's convention of named children
the shell utility's fold composes for the image) reads as its names beside
their addresses; every hop is a load. Provenance records who admitted a value,
not whether it is true. Bundles and peer messages carry full `sha256:`
hashes; the short address is the window's spelling, relocated by the
step's table.

`BERRY_MODEL` picks the catalog model (a `vendor/model` notation rides
OpenRouter ad hoc); `BERRY_DIR` places the tape; `BERRY_BIND=0.0.0.0`
opens the LAN for phones — the client's server field is editable and
persisted.

Keys come from the environment (a repo-root `.env` is read as a fallback,
never printed).

## Status

Rebuilt to naked bedrock: the head/process ontology was cut from the core
(it returns as the monitor layer, §13), the record format shrank to four
fields, the instruction set to six tool calls (movement, naming and
privilege — each axis closed by one word), and the register file became
what it is in silicon — the processor's own volatile state. Every surviving
law is pinned by a test.
