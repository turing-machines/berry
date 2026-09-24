# Structure

This document sets out the layout of the new machine. The folders follow the
machine's own entities, named in the vocabulary of the language era. The rings
around the center are described in [MANIFESTO.md](MANIFESTO.md).

## Entities

| Entity | Meaning |
|---|---|
| **agent** | A named assembly of a machine, the way a game is built on an engine. It is what a person talks to. Each running copy is an **instance** with its own history, which grows for years. One assembly can have millions of instances. Every agent is a machine. |
| **machine** | What every agent is made of: control, history, components, routines. |
| **control** | The heart: it decides what has become real. |
| **history** | The truth of what happened. |
| **turn** | The only way anything changes. |
| **message, call, result** | What arrives, what is requested, and the one result of each request. |
| **session** | A line of computation. A sub-agent is a child session. |
| **context** | What one model is shown in one step, produced by compilation. |
| **component** | A building block. Its kinds are model, tool and channel. A model is identified by its endpoint ([machine/components/MODELS.md](machine/components/MODELS.md)); everything a model can call is a tool, with one tool definition ([machine/components/TOOLS.md](machine/components/TOOLS.md)). |
| **model** | A component of one class: generator, classifier, reranker, embedder, transcriber, speaker, realtime or recognizer. A provider serves it through an endpoint. Described in [machine/components/MODELS.md](machine/components/MODELS.md). |
| **tool** | A component that acts on the world. |
| **channel** | The world's input and output: chat, voice, mail, camera, notifications. A person stands behind a channel. |
| **adapter** | The binding of an interface to one counterpart outside the machine: a vendor, a protocol, or a host facility. The interface can be a component kind, a history store, a key store or a host port. |
| **routine** | A piece of text with a name and a description. It is used in one of three ways. **Loaded**, it arrives as a tool result in the current context. **Called** or **started**, it becomes the system prompt of a new session, and only then do its `input` and model selection apply. Described in [routines/FORMAT.md](routines/FORMAT.md). |
| **eval** | A tool's evals, and acceptance when a model is swapped. |
| **bundle** | An installable capability made of routines, tools and evals. |
| **assembly** | The declaration of one concrete machine: components, routes, bundles and policies. |

## Layout

```
berry/                        repository root
├── MANIFESTO.md
├── STRUCTURE.md
│
├── machine/                  what every component lives in; neutral, no vendors, no domain words
│   ├── history/              the truth: a graph of blocks, a commit spine, named heads, segments and packs (see history/LAWS.md)
│   ├── control/              the heart: turns, calls, results, permissions, budgets, recovery
│   ├── compile/              history + owner state → vendor-neutral context
│   ├── components/           the tool definition of everything a model can call (TOOLS.md), model classes and endpoints (MODELS.md), the registry
│   ├── builtins/             neutral built-in tools: router over a classifier, gather, timer, state documents
│   └── assembly/             the declared machine and its reconciliation, and the strict YAML reader declarations are written in
│
├── adapters/                 the one node that touches the outside world
│   ├── anthropic/ openai/ google/ typesafe/ deepgram/ openrouter/ …   vendors: one folder per vendor, one file per interface it implements, plus its target-format compilation
│   ├── mcp/ computer/ browser/ web/ files/                            tool counterparts
│   ├── mail/ voice/ telegram/ camera/ glass/                          channel counterparts
│   ├── claude-code/ codex/ hermes/ openclaw/ …                        foreign harnesses: hosted as one component each, or imported (memories, skills, sessions)
│   ├── stores/                                                        history stores: memory, file, sql
│   ├── clock/                                                         the host's time
│   └── secrets/                                                       key stores
│
├── routines/                 the routine format (routines/FORMAT.md), its uses (call, start, and load as the plain read of the history), and the owner that runs a routine with a model
├── evals/                    tool evals, model evals per class, acceptance of per-model variants
├── bundles/                  capabilities: conversation/ voice/ tasks/ memory/ reflection/ prospection/ mail/ recordings/ screens/
├── agents/
│   └── assistant/            the first machine: its assembly and bundles
│
├── apps/                     where people meet a machine: glass/, desktop/, cli/
├── scripts/                  repository tooling, such as the dependency walls check
└── berry/                    the current version, kept as reference
```

**How adapters are organized.** Each folder under `adapters/` is one counterpart
on the other side of the boundary. Inside it there is one file per interface that
counterpart implements. For example, `openai/` holds `generator.ts`,
`transcriber.ts`, `speaker.ts`, `embedder.ts`, `realtime.ts` and `compile.ts`.
A vendor's client, authentication, retries, rate limits and error mapping are
written once, in its folder.

## Dependencies

Everything leans toward `machine/`, and nothing goes around it.

- **`machine/`** is pure. It never imports `adapters/`. `machine/control` knows
  only the generic component interface, never a model, a vendor or a bundle.
- **`adapters/`** implement interfaces from `machine/components` and ports from
  `machine/history` and `machine/control`. They are the only code that may import
  vendor SDKs, the network, the file system or processes. Keys are injected here.
- **`routines/`** builds on `machine/`.
- **`evals/`** builds on `routines/` and `machine/components`.
- **`bundles/`** is data and handlers on top of `routines/` and
  `machine/builtins`.
- **`agents/`** is assemblies plus bundles. An assembly names adapters by
  provider; it never imports them.
- **`apps/`** compose a machine with the adapters they choose, and otherwise talk
  to it only through its public door.
- No domain word (chat, task, reflection) appears under `machine/` or
  `adapters/`.
- The walls are enforced by a check in `scripts/`.

Third-party adapters may later live outside this repository as packages that
implement the same interfaces.

## Code form

The code is a hybrid of object-oriented and procedural code. Where there is a real
abstraction, we use classes, inheritance and polymorphism. Where there is none, we
write plain functions. Decomposition and composition must be exactly sufficient.

- **Decomposition is sufficient** when every responsibility has exactly one owner,
  and nothing can be removed or merged without losing an invariant boundary.
- **Composition is sufficient** when the root composes everything explicitly
  through constructors, and every act has exactly one path.

**Rules:**

- **A class earns its existence.** It holds an invariant or state, or it is one of
  several interchangeable implementations. Otherwise the code is a plain exported
  function. Codecs, canonical encoding, compile steps and schema checks are
  functions, never classes wrapped around them.
- **Inheritance is for a genuine is-a relation with shared behavior.** Examples:
  the component interface, extended by the model interface, extended by a class
  interface such as generator; a vendor's base client, extended by that vendor's
  adapters.
- **Composition assembles behavior.** A machine is composed from components, and
  an agent from an assembly.
- **Values are immutable.** Their constructors validate, so an invalid value cannot
  exist.
- **Entities and aggregates own their invariants.** Behavior lives with the state
  it guards.
- **Dependencies are explicit constructor arguments.** There are no ambient
  services and no locators.
- **Interfaces exist at ring boundaries** (ports and tool definitions) and where an
  abstraction has several implementations. None is speculative.
- **One concept per file.** A file holds one class or one cohesive set of
  functions, and is named after the concept.

## The center

```
machine/control/
├── LAWS.md          the laws of control
│
│   values: immutable, with validating constructors
├── call-id.ts       CallId: call identity (turn, slot)
├── outcome.ts       Outcome: how a call ended, with a status of completed, failed, cancelled, timed_out or unknown
├── permissions.ts   Permissions: what a session may call and which destructive calls are approved; narrows, never widens (allows, approves, narrow)
├── budget.ts        Budget: limits per unit; a child is born with what its parent has left (refuses, remaining)
├── deadline.ts      Deadline: only narrows down the tree (narrow, expired)
├── events.ts        Origin, Message, Turn, Result: the four history events, each canonical in a Block
│
│   entities: derived from the history
├── session.ts       Session: one line derived from its head: inbox, open calls, spending, ending
├── sessions.ts      Sessions: index of every session, a disposable cache, never the truth
│
│   behavior
├── transaction.ts   Transaction: the only write path; one atomic change over several session lines (turns, results, deliveries), then its actions
├── admission.ts     admit: permissions, approvals, budgets over the lineage, deadline, the callee's tool definition → admitted, or a refusal as a result
├── dispatcher.ts    Dispatcher: acts after commit under the call's key, with cancellation; late answers still land
├── scheduler.ts     due: derives what is due from the sessions: turns to offer, expired deadlines, the next wake
├── control.ts       Control: composition root and public face: open, deliver, cancel, stop, settled, close
│
│   ports: interfaces at the ring boundary
└── ports.ts         Owner, Executor, Components (resolves a call target), Clock
```

**Why nothing else is needed:**

- **There is no recovery class.** The scheduler is level-triggered: it always
  derives due work from the history. Recovery is the normal loop starting from an
  empty memory. For an open call with nothing in flight, the dispatcher follows
  the executor's delivery mode:
  - `at-least-once` is retried with the same key;
  - `at-most-once` gets `unknown`.
- **There are no separate deliver or settle classes.** Delivery and settlement are
  writes through the same `Transaction`.
- **There is no history port and no secrets port.** Control uses the history ring
  directly, and secrets reach adapters through the assembly.

## A bundle and an agent

```
bundles/<name>/
├── bundle.md       manifest: name, version, interfaces required and provided, permissions requested
├── routines/       *.md routines: frontmatter and instruction
├── handlers/       *.ts code components for exact logic, run sandboxed
├── kinds/          *.schema.json object kinds the bundle adds to a machine
└── evals/          evals of the tools the bundle provides

agents/<name>/
└── assembly.yaml   components with labels and their adapters, routes, bundles, policies
```

**Declarations are strict.** Every declaration is validated strictly:

- an assembly;
- a routine's frontmatter;
- a bundle manifest;
- a model descriptor.

An unknown or misspelled field is refused, never ignored. A whole assembly,
including its permissions and policies, can be validated before it starts.

**A foreign harness is one component.** Its adapter translates the harness's
native output into history events, so its work is visible in the machine's history.
Control's guarantees end at its edge (see the control laws).

## Open naming decisions

| Place | Options | Current choice |
|---|---|---|
| The truth | history / trajectory / session log | **history.** A trajectory belongs to one agent; the history belongs to the whole machine. |
| The heart | control / harness | **control.** In common use a harness is the loop around a model, which the heart is not. |
| Capabilities | bundles / plugins | **bundles.** The history's own export format is called an **export**, so the word bundle has one meaning. |
| A concrete machine | agents / machines | **agents.** The agent is the machine. |
