# Berry v2

The v2 directory is a standalone implementation of the architecture contract.
Legacy Berry code is not used by this package.

## Check the machine and server

```sh
npm run check
```

Run the configured live model eval:

```sh
npm run eval
```

The suite covers native tool creation against the real Computer and external
result grounding. Individual cases are available as `npm run
eval:tool-creation` and `npm run eval:grounding`.

## Boot image

New Machines boot from `v2/seed/`:

```text
seed/
  identity.md
  instructions/**/*.md
  skills/<name>/SKILL.md
  tools/<name>/schema.json
  tools/<name>/main
```

`identity.md` becomes the root identity message. Instruction paths become
`prefix/<relative path>` bindings. A base `SKILL.md` becomes
`prefix/skills/<name>` and is therefore active from boot. A tool directory
becomes one immutable implementation block plus one ordinary `tools/<name>`
binding; the directory name is the tool name and is not repeated in
`schema.json`. The JSON contains only `description` and `input`; `main` is the
fixed entry point.

The loader rejects unknown files, malformed descriptors, duplicate derived
keys and empty implementations. Files and directories are read in canonical
UTF-8 order. Set `BERRY_SEED` to boot from another image.

The HTTP contract tests use a loopback listener. Sandboxes that forbid local
listeners skip those two cases; run the server contract directly in a normal
environment to exercise them:

```sh
node --test --experimental-strip-types tests/contracts/server.test.ts
```

## Run the server

For local development, put `OPENROUTER_API_KEY` and `BERRY_MODEL` in `v2/.env`,
then start the server and Expo together from `v2/`:

```sh
npm run dev
```

To discard the machine state in `BERRY_DATA` before starting:

```sh
npm run dev:fresh
```

Both commands stop the server, Expo and their child processes together on
`Ctrl+C`. `dev:fresh` removes only `BERRY_DATA` (default: `v2/.berry`); an
explicit `BERRY_WORKSPACE` outside that directory is left intact. Set
`EXPO_PUBLIC_BERRY_URL` when a physical device must reach the server over LAN.
Values exported by the shell override values from `.env`.

The runner prints the API and app URLs, starts the web target at
`http://localhost:8081`, and keeps the Expo Go QR available for native devices.

To run only the server:

```sh
npm run server
```

The default listener is `127.0.0.1:8787`. Computer execution is enabled by
default. Disable it explicitly with `BERRY_COMPUTER=0`; its workspace defaults
to `.berry/workspace` and is separate from records and blobs.

With Computer execution enabled, the root Head receives the ordinary user
tools `read_file`, `write_file`, `edit_file`, `import_file` and `bash`.
`read_file` provides a bounded text view; `import_file` captures exact file
bytes as an immutable blob block. Tool implementations are immutable Berry
blocks bound under `tools/*`, while the files they operate on remain mutable
Computer-workspace state. On reopen, changed files revise still Machine-owned
seed bindings through normal `sys_bind` records. A binding changed or cleared
by the LLM is preserved.

Binding to a non-loopback address requires `BERRY_TOKEN`:

```sh
BERRY_HOST=0.0.0.0 BERRY_TOKEN=development-token npm run server
```

The public API provides Head sync, transient events, message/blob admission,
interrupt, block reads and blob reads under `/v1`.

| Method | Path | Meaning |
|---|---|---|
| `GET` | `/health` | Process health |
| `GET` | `/v1/heads` | Current Head states |
| `GET` | `/v1/heads/:name/sync` | Initial or incremental committed trajectory sync |
| `GET` | `/v1/heads/:name/events` | Ephemeral LLM event long-poll |
| `POST` | `/v1/heads/:name/messages` | Atomically admit and enqueue message parts |
| `POST` | `/v1/heads/:name/blobs` | Persist bytes, admit their descriptor and enqueue it |
| `POST` | `/v1/heads/:name/interrupt` | Fence current work |
| `GET` | `/v1/blocks/:id` | Read one immutable block |
| `GET` | `/v1/blobs/:id` | Read immutable bytes |

## Run the Expo app

```sh
cd app
cp .env.example .env.local
npm run typecheck
npm start
```

For a physical device, set `EXPO_PUBLIC_BERRY_URL` to the server's LAN address
and configure the same development token. `EXPO_PUBLIC_*` values are embedded
in the application bundle, so this token mechanism is only the initial
development transport. Production authentication must use per-user credentials
issued by the deployed server.
