# Berry

Berry is a language machine whose durable state is an append-only Merkle
graph. One model generation is one native compute pass. Operator input,
model output, tool requests, tool results, payload descriptors, returns,
faults, and watchdogs are all immutable blocks in the same Memory.

The implementation contract is [ARCHITECTURE.md](./ARCHITECTURE.md).

## Shape

```text
                         Model
                           ↑
                           │ Request / Response
                           ↓
World → Machine → Processor ↔ Memory → ByteStorage
  ↑          │          │
  │          └── Tools ─┘
  │                 │
  │          ComputerSessions → Computer
  │                 │ process input
  └─────────────────┘
  │
BerryServer ← Glass / console / peer
```

- `memory/` — Address, canonical codec, Block, Memory, graph closure,
  Bundle, Payload
- `processor/` — register restoration, context compilation, instruction
  semantics, model-cycle commit
- `model/` — Model port, stream observations, model catalog
- `machine.ts` — one configured language machine and its durable root
- `world/` — the outside door, Tools, Computer contract, processes, peer
- `adapters/` — file storage, provider wire, command execution, web and
  search implementations
- `server/` — JSON, WebSocket, and event-stream transport
- `indexer/` — disposable address projections over the public machine doors;
  semantic vectors never enter Memory
- `clients/app/` — the universal Expo glass
- `main.ts` — the only composition root

Runtime services are OOP objects with constructor-injected dependencies.
Readonly blocks, content, and wire envelopes remain immutable data.

## Start

Berry requires Node 24 or newer. Select a model and provide its provider
key:

```sh
export BERRY_MODEL=gpt-4o-mini
export OPENROUTER_API_KEY=...
npm start
```

The standard first start reads `seed/` through `FileGraph` as one optional
Bundle and imports its namespace Tree. Machine can also start without a Bundle. It composes a
Processor that commits a tag
that links the namespace root, current tool table, and either the namespace's
`system.md` or one canonical empty system block.
Every later start restores `.berry/head`; it neither reads a new start Bundle
nor creates a new lineage.

The full development stack is:

```sh
npm run dev
npm run dev:fresh
```

`dev:fresh` removes only the selected `BERRY_DIR` after rejecting unsafe
targets.

## Configuration

- `BERRY_MODEL` — catalog name; default `gpt-4o-mini`
- `BERRY_DIR` — durable Memory and head; default `.berry`
- `BERRY_WORKSPACE` — the Computer's working filesystem root; default is the
  machine directory's `workspace` (`.berry/workspace`)
- `BERRY_PORT` — HTTP port; default `8787`
- `BERRY_BIND` — listen address; default `127.0.0.1`
- `BERRY_ORIGINS` — comma-separated additional browser origins
- `BERRY_BUDGET` — model cycles per run; default `256`. Crossing the half,
  measure-refine, and convergence boundaries records a `monitor` input with
  the exact remaining cycle count; exhaustion records the terminal watchdog.
- `BERRY_HTTP_MS` — `web_fetch` timeout; default `30000`
- `BERRY_MODEL_ATTEMPTS` — finite model-wire attempts per generation; default `3`
- `BERRY_MODEL_TIMEOUT_MS` — absolute deadline for one model-wire attempt,
  including consumption of its streaming body; default `600000`
- `BERRY_MODEL_IDLE_MS` — silence deadline for one model-wire attempt: the
  attempt aborts when no stream event arrives for this long, and every
  arriving event resets it; default `60000`
- `BERRY_MODEL_RETRY_MS` — abortable delay between transient wire attempts; default `1000`
- `BERRY_INLINE_LIMIT` — maximum fetched bytes returned inline; default
  `65536`
- `BERRY_WEB_MAX` — maximum fetched response; default `16777216`
- `BERRY_COMPUTER_UNSAFE=1` — explicitly disable Computer's bubblewrap
  workspace boundary; absent means the boundary is required
- `BERRY_BLOB_MAX` — maximum HTTP payload upload; default `67108864`
- `BERRY_RECALL_PORT` — connect the `recall` Tool and run the local semantic
  index on this port; absent or `off` leaves the layer disconnected (`npm run
  dev` supplies `7787` unless either recall dial was set explicitly)
- `BERRY_RECALL_URL` — connect the `recall` Tool to an externally managed
  index instead; mutually exclusive with `BERRY_RECALL_PORT`
- `BERRY_EMBED_URL` — optional Text Embeddings Inference endpoint for the
  local index; absent uses the deterministic trigram projection
- `SERPER_API_KEY` — connect `web_search`
- `LOG` — diagnostic threshold (`trace`, `info`, `warn`, `fault`, `off`) with
  optional per-channel overrides such as `info,model=trace`; development
  defaults to `info`. Channels: `machine`, `world`, `model`, `server`,
  `session` (process sessions and live routes: `session=trace` accounts for
  every delivery, probe and wait), `indexer`; `server=trace` adds the route
  door's `route_request` line per request the glass was served
- `LOG_FILE` — optional second destination for the exact same structured
  lines; development defaults to `.berry/berry.log` while stderr remains live

`.env` one directory above this package is admitted only as fallback;
explicit environment values win and secrets are never printed.
The connected tool table is sealed into `tag` at first start. After changing
tool composition, start a new `BERRY_DIR` (or deliberately use `dev:fresh`);
an existing directory is refused rather than silently reconfigured.

## Endpoint

- `GET /trace` — the feed projected from the closure at current `head`
- `GET /compile` — the exact next model context
- `POST /send` — commit operator text and payload references as one input
- `POST /interrupt` — supersede the current generation
- `POST /blob`, `GET /blob?descriptor=...` — immutable payloads, including
  byte ranges
- `GET /memory?address=...` — one immutable Block or payload leaf by address
- `GET /bundle?root=...`, `POST /bundle` — deterministic closure transfer
- `GET /stream` — provisional model events
- `WS /events` — head-change and heartbeat notifications

The glass does not maintain a second feed. A notification tells it to
read `/trace` again; the same committed input is therefore rendered and
compiled identically.

## Commands

```sh
npm run check
npm run typecheck
npm run arch
npm test
npm run eval:core
npm run eval:processor -- minimax-m3
npm run console
node scripts/task.ts --prompt "your task"
node scripts/bundle.ts fold ./directory --out ./directory.memory
node scripts/bundle.ts unfold ./directory.memory --out ./restored
```

`eval:core` deterministically attacks Memory, Bundle, linker, frame, window,
visibility, and ordered-join invariants without a provider. `eval:processor`
runs that suite first and then uses live models for `store/load/call`, inherited
and isolated windows, runtime-created systems, five-deep calls, nested fan-out,
address discovery through loaded edges, a shared subgraph, and a final artifact
whose edges retain closed-call results. Pass several catalog names to compare
models. Set `BERRY_EVAL_TRACE=1` to print every structured Memory and Processor
transition; failures always include the last 80 core trace events.
Use `--scenario NAME` after the model names to run one live case in isolation.

`npm run dev` checks the local TEI service declared by
`infra/docker-compose.yml`: it reuses a ready or busy service, raises an
absent one, restarts only a wedged one, and waits at most 60 seconds. If Docker
is unavailable it keeps the same index path with the deterministic trigram
projector. Set `BERRY_EMBED_URL=` explicitly to select that projector even
when Docker is present, or `BERRY_RECALL_PORT=off` to disconnect recall.

Run a fresh machine with an explicit local semantic port:

```sh
BERRY_RECALL_PORT=7787 npm run dev:fresh
```

Or run the projection as a separate process and point a machine at it:

```sh
BERRY_DOOR=http://127.0.0.1:8787 BERRY_INDEX_DIR=.berry-index npm run indexer
BERRY_RECALL_URL=http://127.0.0.1:7787 npm run dev:fresh
```

Recall returns ranked previews and canonical Block addresses. Exact content
still comes from `load`; deleting an index directory loses only rebuild time.

`npm run check` is the verification gate: backend and glass typechecks,
dependency walls, and all law witnesses.
