---
title: Runtime configuration
description: Configure language workers, execution limits, model context compaction and runtime secrets.
---

The host configuration selects the available execution facilities. The management API controls the running runtime’s limits and compaction settings.

## Local runtime and runners

`berry runtime start` opens one local host and serves its runtime over HTTP. `--stdio` also serves the session API as newline-delimited JSON-RPC. Sessions share the host's package registry and obtain grants for their own calls.

The host resolves a package target to the Markdown, JavaScript/TypeScript or Python runner, or to the runner explicitly selected by the package. The Markdown runner parses the routine and the runtime executes generation or classification. Code runners communicate with the runtime through the Runner Protocol. Use `BERRY_HOST_CONFIG` for operator-supplied host settings. [Run a package](/packages) · [Write a routine](/routines)

## Configure execution limits and automatic compaction

Generation routines automatically summarize completed exchanges when the working window fills. The summary uses the routine's admitted provider and model, including an explicit model pin. Its inference counts against the same call budget. Original tool receipts stay in session History.

Read or change a running host with its management credential. Choose your own server with `berry runtime use URL` and set `BERRY_MANAGEMENT_TOKEN` for that server. [Host setup](/hosting#on-your-own-servers)

```sh
berry runtime config
berry runtime config --input '{"compaction":{"enabled":false}}'
```

The response contains the applied config and its revision. Supply `--revision <n>` to require a particular revision. A stale write returns a conflict. Reload the config before editing again.

The runtime stores explicit overrides in State and combines them with the host defaults when reading the configuration. On a local profile this is the runtime SQLite database (`$BERRY_CONFIG_DIR/runtime/runtime.sqlite` with a profile override). A self-hosted runtime uses its own store. The optional `runtime` object in the file named by `BERRY_HOST_CONFIG` supplies host defaults. Standalone source launches read the local profile at startup. A running managed session uses the current compaction policy at its next execution step. An accepted summary finishes, and already issued budgets and port capacities last for their session.

Run `berry runtime config --json` to see effective values on the selected runtime, including any operator overrides. In `BERRY_HOST_CONFIG` put the fields below under `runtime`. In a CLI patch pass the fields directly.

| Field | What it controls |
| --- | --- |
| `compaction.enabled` | Allow automatic reduction of context for generation. |
| `compaction.background` | **Experimental.** Run epoch summarization asynchronously in the background without blocking active turns, tool waits, or idle sessions. Only a provider input overflow waits for compaction before retrying. |
| `compaction.pruneFraction` | Share of the window at which Berry can replace older large tool results with references. |
| `compaction.compactFraction` | Share of the window at which Berry can summarize earlier turns if the remaining context is still too large. |
| `compaction.tailFraction` | Fraction of the effective input window reserved for recent turns kept verbatim. |
| `compaction.maxTokens` | Explicit window size in tokens. With `null`, Berry uses the reported input capacity or its fallback when unavailable. |
| `compaction.resultBytes` | UTF-8 byte budget for the head and tail of a large tool result shown to the model. [Read the full result](/tools#call-context) |
| `dispatches` | Number of ready dispatches the scheduler admits before yielding. |
| `callsPerInput` | Call budget per input, shared by the call tree. A durable session can spend a larger grant across successive calls. |
| `portMessages`, `portBytes` | Maximum queue length and byte size. If `portBytes` is absent, the host value size applies. |
| `wakeIntervalMs` | Interval between checks for due work on a serving host, in milliseconds. |

Keep `pruneFraction` at or below `compactFraction` and `tailFraction` strictly below it. A provider can report an oversized request before usage figures arrive. For a byte limit, Berry first tries replacing older media with descriptions. It can then shorten older tool results or summarize earlier exchanges. With no previous turns to reduce, the original refusal reaches the caller.

A new session receives the current call and queue budgets. A restored session retains its accepted budget and queued messages. An already admitted timer keeps its grant. The next occurrence in a recurring series must fit the current limits or the series pauses.

## Runtime config API

`GET /config` returns `{revision, config}`. Send `PATCH /config` with
`{"expected":3,"config":{"compaction":{"enabled":false}}}` to change one field
at revision 3. Success returns the effective snapshot. An invalid change leaves all
fields intact. Both operations require management access.

## Runtime secrets

An operator can set a key on the project’s current runtime with `berry runtime secret set SERVICE_TOKEN`. Enter the value at the hidden prompt or pipe it through stdin. Run the same command to rotate the key, or use `berry runtime secret remove SERVICE_TOKEN` to remove it.

The runtime vault supplies credentials to authorized adapters and native processes. Newly launched processes receive the current environment. Restricted language workers access the service through its granted tool. Choose separate runtimes when agents need different process credentials.
