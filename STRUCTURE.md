# Structure

This document sets out the layout of the new machine. The folders follow the
machine's own entities, named by the LLM-era canon wherever the canon names the
thing (see [Names](#names)). The rings around the center are described in
[MANIFESTO.md](MANIFESTO.md).

## Entities

| Entity | Meaning |
|---|---|
| **assembly** | One concrete, named machine, the way a game is built on an engine: its components, routes, bundles and rules. It is what a person talks to. Each running copy is an **instance** with its own history, which grows for years. One assembly can have millions of instances. |
| **machine** | What every assembly is made of: the runner, the history, components and routines. |
| **runner** | The heart: it runs the loop and decides what has become real. |
| **history** | The truth of what happened. |
| **step** | The only way a session changes. |
| **message, call, result** | What arrives, what is requested, and the one result of each request. |
| **session** | A line of computation. A sub-agent is a child session. |
| **policy** | What decides the next step of a session: code, or a routine running on the model its frontmatter selects. A step returns a decision; handlers act on it after it is committed. |
| **context** | What one model is shown in one step, produced by compilation. |
| **component** | A building block. Its kinds are model, tool and channel. A model is identified by its endpoint ([machine/components/MODELS.md](machine/components/MODELS.md)); everything a model can call is a tool, with one tool definition ([machine/components/TOOLS.md](machine/components/TOOLS.md)). |
| **model** | A component of one class: generator, classifier, reranker, embedder, transcriber, speaker, realtime or recognizer. A provider serves it through an endpoint. Described in [machine/components/MODELS.md](machine/components/MODELS.md). |
| **tool** | Anything a model can call: code behind a handler, or a routine. |
| **handler** | The code that answers a call, with its declared effects: read-only, destructive, idempotent. |
| **channel** | The world's input and output: chat, voice, mail, camera, notifications. A person stands behind a channel. |
| **adapter** | The binding of an interface to one counterpart outside the machine: a vendor, a protocol, or a host facility. The interface can be a component kind, a history store, a key store or a host port. |
| **routine** | A piece of text with a name and a description. It is used in one of three ways. **Loaded**, it arrives as a tool result in the current context. **Called** or **started**, it becomes the system prompt of a new session, and only then do its `input_schema` and model selection apply. Described in [routines/FORMAT.md](routines/FORMAT.md). |
| **eval** | A tool's evals, and acceptance when a model is swapped. |
| **bundle** | An installable capability made of routines, tools and evals. |

## Layout

```
berry/                        repository root
├── MANIFESTO.md
├── STRUCTURE.md
│
├── machine/                  what every component lives in; neutral, no vendors, no domain words
│   ├── history/              the truth: a graph of blocks, a commit spine, named heads, segments and packs (see history/LAWS.md)
│   ├── runner/               the heart: steps, calls, results, permissions, budgets, recovery
│   ├── compile/              history + policy state → vendor-neutral context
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
├── routines/                 the routine format (routines/FORMAT.md), its uses (call, start, and load as the plain read of the history), and the policy that runs a routine on the model its frontmatter selects
├── evals/                    tool evals, model evals per class, acceptance of per-model variants
├── bundles/                  capabilities: conversation/ voice/ tasks/ memory/ reflection/ prospection/ mail/ recordings/ screens/
├── assemblies/
│   └── assistant/            the first machine: its assembly.yaml
│
├── clients/                  where people meet a machine: glass/, desktop/, cli/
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

- **`machine/`** is pure. It never imports `adapters/`. `machine/runner` knows
  only the generic component interface, never a model, a vendor or a bundle.
- **`adapters/`** implement interfaces from `machine/components` and ports from
  `machine/history` and `machine/runner`. They are the only code that may import
  vendor SDKs, the network, the file system or processes. Keys are injected here.
- **`routines/`** builds on `machine/`.
- **`evals/`** builds on `routines/` and `machine/components`.
- **`bundles/`** is data and handlers on top of `routines/` and
  `machine/builtins`.
- **`assemblies/`** is declarations. An assembly names providers; it never
  imports adapters.
- **`clients/`** compose a machine with the adapters they choose, and otherwise
  talk to it only through its public door.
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
  a routine's policy from the routine, its model and its tools.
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
machine/runner/
├── LAWS.md          the laws of the runner
│
│   values: immutable, with validating constructors
├── call-id.ts       CallId: call identity (step, slot)
├── outcome.ts       Outcome: how a call ended, with a status of completed, failed, cancelled, timed_out or unknown
├── permissions.ts   Permissions: what a session may call and which destructive calls are approved; narrows, never widens (allows, approves, narrow)
├── budget.ts        Budget: limits per unit; a child is born with what its parent has left (refuses, remaining)
├── deadline.ts      Deadline: only narrows down the tree (narrow, expired)
├── events.ts        Origin, Message, Step, Result: the four history events, each canonical in a Block
│
│   entities: derived from the history
├── session.ts       Session: one line derived from its head: inbox, open calls, spending, ending
├── sessions.ts      Sessions: index of every session, a disposable cache, never the truth
│
│   behavior
├── transaction.ts   Transaction: the only write path; one atomic change over several session lines (steps, results, deliveries), then its actions
├── admission.ts     admit: permissions, approvals, budgets over the lineage, deadline, the callee's tool definition → admitted, or a refusal as a result
├── dispatcher.ts    Dispatcher: acts after commit under the call's key, with cancellation; late answers still land
├── scheduler.ts     due: derives what is due from the sessions: steps to offer, expired deadlines, the next wake
├── runner.ts        Runner: composition root and public face: open, deliver, cancel, stop, settled, close
│
│   ports: interfaces at the ring boundary
└── ports.ts         Policy, Handler, Components (resolves a call target), Clock
```

**Why nothing else is needed:**

- **There is no recovery class.** The scheduler is level-triggered: it always
  derives due work from the history. Recovery is the normal loop starting from an
  empty memory. For an open call with nothing in flight:
  - a read-only or idempotent handler is performed again with the same key;
  - any other gets `unknown`.
- **There are no separate deliver or settle classes.** Delivery and settlement are
  writes through the same `Transaction`.
- **There is no history port and no secrets port.** The runner uses the history
  ring directly, and secrets reach adapters when the assembly is composed.

## A bundle and an assembly

```
bundles/<name>/
├── bundle.md       manifest: name, version, interfaces required and provided, permissions requested
├── routines/       *.md routines: frontmatter and instruction
├── handlers/       *.ts code components for exact logic, run sandboxed
├── kinds/          *.schema.json object kinds the bundle adds to a machine
└── evals/          evals of the tools the bundle provides

assemblies/<name>/
└── assembly.yaml   models by label and their providers, bundles, the root routine, rules
```

**Declarations are strict.** Every declaration is validated strictly:

- an assembly;
- a routine's frontmatter;
- a bundle manifest;
- a model descriptor.

An unknown or misspelled field is refused, never ignored. A whole assembly,
including its permissions and rules, can be validated before it starts.

**A foreign harness is one component.** Its adapter translates the harness's
native output into history events, so its work is visible in the machine's history.
The runner's guarantees end at its edge (see the runner laws).

## Names

Every name comes from the LLM-era canon, verified in its primary source. Only
where the canon has no name do we choose the closest meaning or the classic
computer-science term.

| Ours | Why |
|---|---|
| **tool**, **tool definition** | MCP `Tool`: "A tool definition includes…"; Anthropic "tool definition"; OpenAI "a function is a specific kind of tool". |
| **result** and its statuses | OpenAI `function_call_output` and response `status` (`completed`, `failed`, `cancelled`); MCP `CallToolResult` and task states; Temporal "Timed Out"; A2A's "unknown or indeterminate" state. |
| **history** | Temporal "Event History", "an append-only log of Events"; Anthropic Managed Agents "event history"; Google ADK "History (events)". |
| **runner** | Google ADK: the Runner "Manages the overall Event Loop… coordinates with Services to process and commit event actions"; OpenAI Agents SDK "You can run agents via the Runner class". The runtime is larger: it is the whole machine. |
| **step** | Temporal "A Workflow Task advances a Workflow Execution by one step"; Anthropic Agent SDK "Step"; LangGraph "super-step". The canon's "turn" means three different sizes. |
| **handler** | Anthropic Agent SDK "Handler: the async function that runs when Claude calls the tool"; OpenAI Agents API "Function tools need a handler". |
| **readOnly**, **destructive**, **idempotent** | MCP tool annotations `readOnlyHint`, `destructiveHint`, `idempotentHint`; here they are declared by the machine's own side, so they are facts, not hints. |
| **input_schema**, **output_schema** | Anthropic `input_schema`; Google ADK `input_schema` and `output_schema`; MCP `inputSchema` and `outputSchema`. |
| **permissions** | Anthropic permission rules and modes; OpenAI and Gemini `allowed_tools`. |
| usage units | OpenTelemetry GenAI `gen_ai.usage.*`: `input_tokens`, `output_tokens`, `cache_read.input_tokens`, `reasoning.output_tokens`. |
| **policy** | Reinforcement learning's canon: "a policy is a mapping from perceived states of the environment to actions to be taken when in those states" (Sutton and Barto). A session's policy maps what the session knows to its next calls; for a routine, the model is part of it. |
| **assembly**, **routine**, **bundle** | Kept by the user's decision on 2026-09-24. The canon would say app (ADK) for an assembly, agent (OpenAI, ADK, Anthropic) for a routine, and plugin (Claude Code) for a bundle. |
