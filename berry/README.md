# Berry Reference Implementation

A from-scratch reference implementation of the Berry-1 canonical language
machine, written against `ARCHITECTURE.md` (First Draft, normative). The
document defines the machine; the code witnesses it.

## Layout

- `ARCHITECTURE.md` — the canon: five organs, four corrections, the laws,
  the contract (§11), conformance (§12)
- `tape/` — addresses and the one serializer; the append-only tape (memory
  and file); the record format with its laws (exposure, the one parent rule)
- `machine/` — the fold (head state derived from the tape), the compiler
  (microcode), the trap table (instructions), the machine (commit gate,
  step, loop)
- `model/` — the compute organ interface, a scripted model for witnesses,
  the model catalog reader, and the model abstraction layer (a catalog name
  becomes a seated compute organ)
- `adapters/` — dialect adapters (§4): vendor spellings die here; the trap
  table projects as wire tools; `openai-chat` covers every OpenAI-compatible
  endpoint (OpenAI, OpenRouter, …)
- `catalog/` — the model catalog: providers and model entries in YAML; keys
  stay in the environment variables the catalog names
- `world/` — ports: the world writing onto the tape
- `server/` — the door (§8): plain JSON HTTP for reads and writes, one
  WebSocket for notices that carry no data (a write lands, the head is
  named, the client re-reads); `wire.ts` is the protocol's one spelling
  with zero imports, shared with every client
- `clients/app/` — ONE universal Expo codebase: web, iOS and Android from
  the same sources (desktop hosts the web export); the machine is the only
  truth — the client renders the tape and speaks through ports
- `tests/` — conformance: the §12 witnesses plus every law pinned during
  hardening, the adapter witnesses and the door witnesses (no network — a
  fake wire)

## Conformance

```sh
npx tsc -p tsconfig.json                      # types are part of the laws
npx tsx --test tests/conformance.test.ts tests/adapter.test.ts   # 36 witnesses
```

## Live

```sh
npx tsx live.ts <catalog-model> "<prompt>"    # one real model, one settled trace
```

## The seed disk

`seed/` is the machine's boot disk: power-on lands its closure onto the
tape (disk into memory — the MBR read) and on a virgin tape boots `main`
from its pins — `system.md` becomes the standing declaration, the whole
tree stands bound as `seed`. An unchanged disk costs nothing (identical
records collapse); a moved disk lands as a new closure while the head
keeps the pins it was born with.

User tools live at `seed/tools/*.json` — one wire definition per tool
(name, description, parameters), landing with the seed closure so the
model can read its own instruments off the tape. The definition is data;
the capability is a service the composition seats by name (the first:
`web-search` over Serper, keyed by `SERPER_API_KEY`) — a definition
without its capability is not projected, and the diary says why.

## Closures

The unit of exchange is the closure (§8): a message is a closure with one
root, a boot is the closure of its boot block, a routine or document tree is
a closure whose root is a tree record. Landing is quiet and idempotent.

```sh
npx tsx closure.ts land ./routines/research --send main   # directory -> tape, root to a head
npx tsx closure.ts read sha256:… ./out                    # reach of a root -> directory
```

## Server and client

```sh
npm run dev          # the door + the Expo web client in one terminal
npm run dev:fresh    # same, erasing the tape first
BERRY_WEB=off npm run dev   # the door alone (the web client is a dial)
npm start            # just the door (http://127.0.0.1:8787)
npm run desktop      # Windows desktop build -> lands at C:\Berry (WSL builds, Windows runs)
npm run check        # typecheck (machine + client) and every witness
npm run arch         # the dependency walls as one executable fact (runs before test/desktop/dev anyway)
```

The client also runs per platform: `cd clients/app && npx expo start`
(web, iOS, Android from one codebase).

`BERRY_MODEL` picks the catalog model (a `vendor/model` spelling rides
OpenRouter ad hoc); `BERRY_DIR` places the tape; `BERRY_BIND=0.0.0.0`
opens the LAN for phones — the client's server field is editable and
persisted.

Keys come from the environment (a repo-root `.env` is read as a fallback,
never printed). The trap loop and multi-head boot run against real models —
one shared finite control, many heads over one tape.

## Status

Freeze candidate. Compressed to bedrock and hardened across nine audit
passes; every invariant that survived is pinned by a witness — an audit
pass that finds nothing is the freeze signal, and the ninth found nothing.
