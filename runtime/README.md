# Berry Runtime

Berry executes routines that combine models, code and tools. A session owns its
threads and calls. Durable sessions record accepted work and can resume a
recorded wait after a restart. If a provider might already have performed an
action, recovery needs evidence of its outcome before the action can be retried.

[Runtime primitives](../docs/content/overview.md#runtime-primitives) explains how
routines, sessions, threads, calls and ports fit together. The
[native operation catalog](native-operations.ts) supplies the runtime tool reference.

## Runtime, host, adapters and packages

| Component | Responsibility |
| --- | --- |
| [Runtime](runtime.ts) | Admit calls, enforce grants and budgets, schedule work and recover sessions. |
| [Host](../host/README.md) | Construct the engine, select implementations and own their lifetime. |
| [Adapters](../adapters/README.md) | Implement contracts for providers, databases, processes and devices. |
| [Packages](../packages/README.md) | Distribute named routines, skills, assets and implementations. |

A package can ship an adapter. Activation requires host configuration. Using a
resource requires a grant. The same engine runs locally and on managed hosts.

## Find the code

- [Control](control/) admits sessions and calls, branches durable sessions at committed history positions, enforces grants on pure observation and effectful executors, and admits atomic tool batches. [Linking](linking/) validates operation contracts and call bindings.
- [History and State](history/) commit accepted transitions, coalesce disjoint intra-session journal writes, and share immutable journal prefixes across forked sessions. [Memory](memory/) addresses immutable values. [Ports](io/) carry ordered messages.
- [Routines](routines/) execute generation and classification in process using the kernel's executor contract. [Models](models/) define the shared turn, epoch, model exchange and extended `TokenUsage` contracts; [Context](context/) owns paging and compaction. The kernel records and restores model exchanges without loading the routine executors.
- The [Markdown runner](../adapters/runners/md-v1.ts) parses a package file into a routine specification. The other [runners](../adapters/runners/) launch JS/TS, Python and custom entrypoints over the process protocol.

[Run a session](../docs/content/sessions.md) · [Recovery guarantees](../docs/content/recovery.md) · [Embed Berry in Node.js](../sdk/node/runtime.ts)
