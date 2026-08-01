# berry

A language computer. Its processor is a model, its memory is a tape of
immutable blocks, and its only instruction is a step. Everything else — the
classical computer, the network, the screen — is peripheral hardware.

It boots into a single agent with five gates and a four-tool inventory —
`bash` plus the file tools over the peripheral computer. Every other tool it
will ever have, you grow from the chat.

See [docs/concept.md](docs/concept.md) for the architecture, and
[docs/manifesto.md](docs/manifesto.md) for the canon it serves.

## Run

```bash
npm run setup     # once: installs kernel and client dependencies
npm run dev       # frees the ports, starts the kernel and the Expo client
npm run dev:fresh # the same, but wipes the tape first — a machine born again
```

It prints where to reach the machine:

```
  berry is up
    chat   http://localhost:8081      ← open in a browser (press w)
    phone  exp://<lan-ip>:8081        ← Expo Go, same network
    kernel ws://localhost:7777        · http://localhost:7777/state
```

`.env` must contain `OPENROUTER_API_KEY`. The model defaults to
`minimax/minimax-m3` and is overridden with `BERRY_MODEL`.

The client finds the kernel on its own — from the page host on web, from the
Expo dev host on a device. Override with `EXPO_PUBLIC_BERRY_URL` (needed when
the device cannot route to the dev machine, e.g. across WSL's virtual network).

Other entry points: `npm run server` (kernel alone), `npm run app` (client
alone), `npm run cli` (a terminal chat over the port — needs a running
kernel).

## The machine

```
src/core/       the machine itself — pure logic, no platform APIs (ports to Rust as-is)
  block.ts        the data model: blocks, and the first-parent rule
  tape.ts         the tape (a Merkle DAG) and Branch — the mutable ref over it
  image.ts        the image: prompt + descriptor table, folded along a branch
  view.ts         the view: window budget, clipping, transcripts
  kernel.ts       the five gates, dispatch, the calling convention, the step loop
  genesis.ts      the seed: the machine's system prompt, and the first thing it can rewrite
  ports.ts        the interfaces the core needs filled: Model, Peripheral, BlockStore
src/adapters/   what fills the ports on Node
  openrouter.ts   the provider driver: plugs a model into the Model port (swap to change provider)
  shell.ts        the peripheral classical computer
  jsonl-store.ts  the tape on disk; blobs.ts, refs.ts, sha256.ts, env.ts
src/wiring.ts   the composition root: which adapter fills which port
src/server.ts   the port: clients watch the tape and append to it
src/main.ts     a terminal chat, no client needed
app/            the chat client (Expo / React Native) — a compositor of
                screens: every line of the tape has one, and a message that
                IS an interface draws by itself (docs/screen.md)
```

Tool calls in one model response fan out in parallel: each call site lands on
the caller's line, the callee steps on a branch forked there, and its result
merges back as a block with two parents — the caller's line first, the
callee's tip second. The call stack is the topology of the DAG.

## The five gates

Everything the machine can do, it reaches through these — plus naming a tool,
which *is* the call.

| Gate | What it answers |
|---|---|
| `ref(name, at?)` | How is anything kept? A name that outlives the context window. |
| `read(addr, depth?, from?)` | How is anything recovered? Any block by durable name, by the name of a mounted tool — that is how the machine inspects its own program — or by hash. Long content comes in pages. |
| `mount(region, key, value)` | How does the machine change itself? Define a tool in the `tools` region, or add standing instructions in the `system` region. |
| `put(file, name?, media?)` | How do bytes get onto the tape? A peripheral file's bytes move to a content-addressed blob store beside the tape — never through the model. |
| `export(addr, file)` | How do bytes leave the tape? Written back to a peripheral file. |

The window is bounded: a step sees the newest blocks that fit in a character
budget, with oversized blocks clipped and a pointer to `read` the whole thing.
Nothing is lost — only unseen.

A tool's body decides which processor runs it: a body starting with `#!` is
code and runs on the classical computer; any other body is a prompt and runs on
the language processor. A tool is callable on the very next step after it is
mounted — creation is installation.

The tape is `tape.jsonl`. Delete it to boot a fresh machine. One kernel owns
a tape at a time (a `.lock` file beside it enforces this); every other
process — the app, the CLI — talks through the port.
