# ratchet machine

A minimal machine that IS the processor — the model is rented per burst, the
machine computes. The user shapes prompts, skills,
tools, code, and agents out of it like clay — the toolset is self-sufficient
for any agentic task, and there is nothing else.

## The base

Four lines. None derives from the others, none can be removed:

```
M            the messages — the machine's working memory
llm          llm : M -> token
micro-tick   M <- M · llm(M)
stop         message boundary (the model ends the burst itself)
```

Without M there is no state, without llm no transformation, without append no
time, without stop no steps. "Input message", "output message", "an llm call"
are not separate operations — they are three readings of one growing context,
marked by stop moments.

## Why "ratchet"

A ratchet turns one way only: each click forward locks by construction, and
reverse motion doesn't need to be forbidden — it doesn't exist. That is the
machine's one axiom as mechanics. The context's past is immutable not by
convention but because the machine has no operation that moves backward. Every
micro-tick is one click: a token, once appended, sits locked under the pawl.

M is finite and nothing clears it — the context fills toward its limit. That is
the base's CAPACITY tension, and resolving it is the job of the floors above.
The base carries a second one, POROSITY: M is one tape, so the world's text is
indistinguishable from a command — resolving that is the job of the immune
system woven through the floors (the percept seal and the trust axis, the
reflex riders, the no-silent-loss laws; CANON §11 names why it exists).

## The floors

Each floor is forced by the tension the previous one leaves behind, and built
from base materials only.

1. **compact** — the checkpoint behind the live cursor. When M fills, the departing
   prefix crosses the seam: the far past as a summary (past tense, no orders),
   the near past verbatim. The agent stays one continuous life; behind its
   cursor a checkpoint advances.
2. **memory + recall** — the reachable past. Completed prefixes become episodes,
   addressed by meaning (an embedder maps text to a point in meaning-space).
   `recall(query)` asks by describing what's missing and gets the whole episode
   back. Three reflexes ride each request ephemerally, never landing on M: the
   pin (the incoming line's nearest memory — hit, miss, or unsearchable, all
   three speak), the sentry (a credential in the line is never echoed or
   recorded), and the crossing note (what the last compaction dropped).
3. **the port** — the world. RX is the one surface the world writes on, sampled
   at burst boundaries; TX is the world observing M as it grows. When idle the
   machine parks on the port and wakes on arrival.
4. **the registry** — names over the log. `record(name, body)` binds a skill,
   persona, tool, or media by name; `lookup(name)` fetches it exactly. Versions
   are immutable, rebinding is iteration. Bodies with a `#!` first line are code
   for the computer.
5. **the agent table** — many lives, one world. `spawn` births a sibling that
   shares the same append-only logs. Agents never contend for the model (one
   is conjured per burst) and never exit — a parked agent is data at rest.

Two more organs sit alongside the floors:

- **the archive** — durability as a journal of the same appends; boot replays it,
  so memory, the registry and every parked agent survive power-off (`store-fs`:
  one JSONL journal plus a content-addressed blob directory; `store-pg`:
  Postgres, with optional signing and shredding decorators). The dialect only
  grows: a journal written by any released version replays in every later one,
  and every retired dialect is byte-pinned in the eternity suite.
- **the computer** — a second, deterministic executor outside the model.
  `exec(command)` runs a shell line or a bound `#!` tool as a host subprocess
  (scratch cwd, cleared env, time and output fuses). `connect(name)` stands a
  recorded `#!` body resident as an MCP server over stdio — `connect(name, url)`
  attaches a remote one — its tools become callable as `name/tool` and its
  notifications arrive as mail.

## Run

TypeScript, run straight from source — no build step. Node ≥ 23.6 (or ≥ 22.6
with `--experimental-strip-types`) strips the types on the fly, so `node
cmd/index.ts` just works. `npm run typecheck` (`tsc --noEmit`) checks types
separately; the frontend in `app/` is its own Expo TypeScript project.

```bash
npm install
# ANTHROPIC_API_KEY (or OPENROUTER_API_KEY for vendor/model ids) from your shell

# the base: seed M, run one burst, print the whole context
node cmd/index.ts "2+2="

# full-screen window (ink): the focused agent's conversation, the machine trace,
# and the live agent table. /fg N moves focus, /file attaches an image/pdf/text
npm run tui

# the dev trio: the machine as an HTTP server (:9420 — POST /input,
# GET /stream, /metrics, /healthz), the chat app (:8081, Expo web) and
# the auth service (:8788, Better Auth). STORE defaults to the dev
# Postgres (npm run pg:up); npm run reset wipes it
npm run dev
```

### Berry — the desktop app (macOS, Linux, Windows)

The product face of this machine is **Berry**: a downloadable desktop
app (`desktop/` — Electron shell, built by the `berry-desktop` CI
workflow into dmg / AppImage+deb / NSIS exe). First run asks for the
API key and installs the whole backend as OS services through the same
installer described below; the window is just glass — closing it stops
nothing. See `desktop/README.md`.

### Install from the checkout (Linux, macOS, Windows)

The whole composition — the machine, the identity service (accounts)
and the web app — takes residence on the host under its own supervisor:
systemd (user units) on Linux, launchd (LaunchAgents) on macOS, the
task scheduler (per-user S4U tasks) on Windows.

```bash
npm run service               # two steps: read the decisions, paste the key
npm run service -- --advanced # every knob opens as a wizard step
npm run service -- status     # the supervisors' own report
npm run service -- restart    # after editing the env file
npm run service -- uninstall  # removes the services, NEVER the archive
```

The default walk asks ONE question — the API key (keys already in your
shell or the repo's `.env` surface as adoptable defaults, provenance
named; `sk-ant-*` aims the Anthropic wire by itself). Everything else
is decided by probing the world and SHOWN before anything happens:
docker found means the real embedder, the postgres archive, accounts
(Better Auth on :8788) and the web app (a static Expo export served on
:8080, the machine's address baked in); docker absent means the lite
machine — stub embedder, file journal, token login — that still works.
A service already answering its port is reused, never restarted into a
conflict; a foreign squatter is hopped over (ports scan forward) or
named with a remedy. Writes happen only after the summary is confirmed;
`:b` goes back, `:q` / Ctrl-C quits having touched nothing; the install
ends by waiting for every service to actually answer. `--advanced`
opens the full wizard (tokens, bind, wire, model, embedder, archive,
accounts, app, computer, keyring, webhooks); `--defaults` (or non-TTY)
asks nothing; `--dry` prints the plan and touches nothing. Rerunning is
reconfiguration: current choices are the defaults, unmanaged env keys
survive verbatim.

The operator surface is one env file (`~/.config/ratchet/env` on Linux,
`~/Library/Application Support/ratchet/env` on macOS); the archive and
the planes land in the platform's data dir (`~/.local/share/ratchet` /
`~/Library/Application Support/ratchet`). The platform contract lives
in `cmd/platform.ts` — supporting a new OS is one more entry in its
registry (a layout, per-service definitions, six command sets); the
questions and the auto-decisions live in `cmd/wizard.ts` and never
learn platform names. `infra/deploy` remains the containerized twin
for a server.

### Knobs (env)

| var | meaning | default |
|---|---|---|
| `MODEL` | model id; `vendor/model` routes via OpenRouter, plain ids via Anthropic | `minimax/minimax-m3` |
| `BURST_BUDGET` | max tokens per burst (a cost fuse, not the power dial) | `8192` |
| `TEMPERATURE` | `0` = deterministic; `>0` re-enables sampling | `0` |
| `COMPACT_THRESHOLD` | low watermark, in tokens: past it the context compacts | derived: `(window − 2·budget)/2`, floored at `window/4` |
| `CONTEXT_WINDOW` | the stand-in for the model's window (primary watermark) | `131072` |
| `BURSTS` | bursts per run — the time budget | `4` |
| `STORE` | a `postgres://` URL or a JSONL journal path; without it the machine is volatile | none |
| `COMPUTER` | `off` detaches the second executor | mounted |
| `INIT` | the boot agent's entire system prompt | helpful assistant |
| `PREEMPT` | `1` = an arrival cuts the running burst between micro-ticks | queue |

## Layout

```
machine/          the assembled machine (machine.ts) and its organs:
                  driver.ts (the actor loop), doors.ts + door-*.ts (the
                  operation set), compact.ts/compacting.ts (the compaction skill
                  and its transport), pin.ts (the reflex riders), crossing.ts
                  (the percept seal — how the world writes into a context),
                  mail.ts, residents.ts (MCP servers), views.ts (the machine's
                  own listings), restore.ts (resurrection)
core/             M (messages), agent, memory, recall, registry, board, store,
                  blob, computer, mcp, secret, ...
adapters/         the hardware ports: model, embed-http, store-fs/pg (+ sign,
                  shred), computer-host/docker, mcp-sdk, auth-better, ...
actors/           the served machine: server.ts, session.ts, scheduler.ts, ...
cmd/              entry points: index.ts (base), tui.ts, serve.ts (HTTP),
                  auth.ts, ledger.ts, verify.ts, retain.ts, move.ts,
                  install.ts + platform.ts + wizard.ts (the residence:
                  systemd / launchd, a two-step wizard), app.ts (the
                  exported web app's static stand)
app/              the chat UI (Expo / React Native, TypeScript) — one app
                  for any machine: it asks /auth-config how to sign in
                  (accounts or tokens) and adapts
eval/             the eval harness — measures production 1:1
docs/             CONCEPT.md, ARTICLE.md, COMPUTER.md, CANON.md, CONFIG.md,
                  TRANSPORT.md
```

See `SECURITY.md` for the threat model (model-authored code runs on your
machine) and `docs/CONFIG.md` for every knob on one page.
