# berry

A language computer. Its processor is a model, its memory is a tape of
immutable blocks, and its only instruction is a step. Everything else — the
classical computer, the network, the screen — is peripheral hardware.

It boots into a single agent with six systools and a small instrument set —
`bash` plus the file tools over the peripheral computer. Every other tool it
will ever have, you grow from the chat.

See [docs/concept.md](docs/concept.md) for the architecture, and
[docs/manifesto.md](docs/manifesto.md) for the canon it serves.

## Run

```bash
npm run setup     # once: installs core and client dependencies
npm run dev       # frees the ports, starts the core and the Expo client
npm run dev:fresh # the same, but wipes the tape first — a machine born again
```

It prints where to reach the machine:

```
  berry is up
    chat   http://localhost:8081      ← open in a browser (press w)
    phone  exp://<lan-ip>:8081        ← Expo Go, same network
    core ws://localhost:7777        · http://localhost:7777/state
```

`.env` must contain `OPENROUTER_API_KEY`. The model is overridden with
`BERRY_MODEL`; a voice model attaches with `GEMINI_API_KEY`.

The client finds the core on its own — from the page host on web, from the
Expo dev host on a device. Override with `EXPO_PUBLIC_BERRY_URL` (needed when
the device cannot route to the dev machine, e.g. across WSL's virtual network).

Other entry points: `npm run server` (core alone), `npm run app` (client
alone), `npm run cli` (a terminal chat over the port — needs a running
core), `npm run smoke` (the offline spec: the machine on a scripted model).

## The machine

```
core/       the machine itself — pure logic, no platform APIs (ports to Rust as-is)
  block.ts        the data model: blocks, and the first-parent rule
  tape.ts         the tape (a Merkle DAG) and Branch — the mutable ref over it
  image.ts        the image: cells folded along a line; the interpretation readers
  aci/            the ACI — the codec between tape-state and model dialogue (docs/aci.md):
                  window.ts + focus.ts (what a step sees), readers.ts (what a model's
                  words mean), protocol.ts (what the machine says), vocabulary.ts
                  (the systool manual)
  machine.ts      the reactive law, dispatch, the calling convention, the step loop
  genesis.ts      boot: only the systools live in code — the rest lands from the seed, put/ref/set
  ports.ts        the interfaces the core needs filled: Model, Peripheral, BlockStore
adapters/   what fills the ports on Node
  openrouter.ts   the provider driver: renders the context into the wire, like a chat template
  shell.ts        the peripheral classical computer
  seed.ts         the seed on disk: stock files copied into the machine's home, read for boot
  reset.ts        the operator's hard reset: truncate the tape, derive the rest
  jsonl-store.ts  the tape on disk; blobs.ts, registers.ts, sha256.ts, env.ts, lock.ts
seed/           the stock seed: the system prompt and the instruments, as plain editable files
wiring.ts   the composition root: which adapter fills which port
server.ts   the port: clients watch the tape and append to it
main.ts     a terminal chat, no client needed
app/            the chat client (Expo / React Native) — a compositor of
                screens: every line of the tape has one, and a message that
                IS an interface draws by itself (docs/screen.md)
```

Tool calls in one model response fan out in parallel: each call site lands on
the caller's line, the callee steps on a branch forked there, and its result
merges back as a block with two parents — the caller's line first, the
callee's tip second. The call stack is the topology of the DAG.

## The six systools

Everything the machine can do, it reaches through these — plus naming a tool,
which *is* the call. The `sys_` prefix marks them apart from every tool the
machine builds for itself.

| Systool | What it answers |
|---|---|
| `sys_ref(name, at?)` | How is anything kept? A durable name that outlives the context window. Names follow their ref; hashes pin. |
| `sys_read(at, depth?, from?)` | How is anything recovered? Any block by name or hash, paged. |
| `sys_set(key, value?, at?)` | How does the machine change itself? One cell: `tools/<name>` declares a tool (the value is the schema a caller sees, `at` attaches the text that runs), `system/<key>` is standing text. No value clears the key. |
| `sys_spawn(at, args?, name?, deliver?)` | How does work detach? Any durable name or hash runs from the disk on its own named branch; the reply arrives as a message. |
| `sys_put(from, media?)` | How do bytes get onto the tape? The bytes at a peripheral address move to a content-addressed blob store beside the tape — never through the model. |
| `sys_export(at, to)` | How do bytes leave the tape? Written back out to a peripheral address. |

The context is bounded: a step sees the newest blocks that fit a character
budget, oversized blocks clipped with a pointer to `sys_read` the whole.
Nothing is lost — only unseen.

Everything that runs is text on a block. The text alone picks its processor
at the moment it runs: text opening with `#!` — bare, or as the first
`#!`-fenced block of a chat message — runs on the classical computer; any
other text runs on the language processor with the call's args as its opening
message. A tool is callable on the very next step after its cell is set —
creation is installation.

One directory is one machine: the home (`.berry/`, or `BERRY_HOME`) holds
the tape (`tape.jsonl` and its sidecars — blobs, registers, the recall
index), the seed (the machine's editable firmware) and the workshop its
tools work in. Copy the home and you have moved the machine; delete it and
a stock one boots. Reset to any block from the tape view — everything
after it (blocks, names, blobs) is derived away, like `git reset --hard`.
One core owns a tape at a time (a `.lock` file beside it enforces this);
every other process — the app, the CLI, the recall indexer — talks through
the port or reads the tape.
