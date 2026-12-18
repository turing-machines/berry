---
title: Sessions
description: Start an agent run, open its interface, follow its output and read its history.
---

A **session** is one run of an agent. It owns its calls, messages and results. Starting the same agent again creates a separate session. Each session starts a [routine](/routines) on its primary [thread](/threads) and can start child threads. Execution can continue after a client disconnects.

```text
Session
├── primary thread
│   └── root call
│       ├── input port  ← client messages
│       ├── output port → client observations
│       └── child calls
└── spawned thread
    └── its own root call, ports and child calls
```

A [thread](/threads) gives related work an address. A [call](/calls) is one invocation. A [port](/ports) carries ordered messages. A thread waiting for input can release its language worker. [Capacity measurements](#session-capacity)

## Start a session

From a project directory, run `berry run .` to follow the agent. Add an option only when you need it.

| To | Use |
| --- | --- |
| Follow an ordinary session | `berry run .` |
| Keep its result and history across restarts | `berry run . --persist` |
| Save the session and record workspace deltas for isolated forks | `berry run . --record-workspace` |
| Leave it running and get its ID immediately | `berry run . --background` |
| Do both | `berry run . --persist --background` |
| Get a receipt for an installed binding | `berry session start NAME --persist --input INPUT --json` |
| Run one file in a standalone local host | `berry agent.md` |

`berry run` opens the package interface when available or follows the session in text mode. With `--background` (`-b`), it prints a short ID as soon as the runtime accepts the run. Add `--json` for the full `sessionId` and receipt. `berry session start` takes an installed binding and also returns on acceptance. A receipt confirms that the runtime accepted the session. Use `berry session read SESSION_ID --json` to check `status` and `call.outcome`.

The runtime releases ordinary in-memory sessions after completion. Choose `--persist` (`-p`) if you need the result later, including for a short background job. [What survives a restart](/recovery) · [Start from an application](/sdk)

## Session capacity

[Session capacity and benchmark method](/performance) records historical measurements and the source revision and workload behind them.

## Recover a code routine

[Execution and recovery guarantees](/recovery) describes which waits survive a restart, how a worker resumes and how to reconcile a dispatched action.

## Observe and continue

Use the ID from the start command wherever you see `SESSION_ID`. Find it again with `berry session list`, or run `berry session manage` in a terminal to inspect and open sessions. Give a run a title at launch with `--title` or change it with `berry session rename SESSION_ID "Review notes"`.

**Open the agent’s interface.** Use `berry session open SESSION_ID` to return to a running session. A web app opens in your browser. A live terminal
interface opens in your current terminal, where you can press `Ctrl+]` to
disconnect. A running terminal interface keeps its draft while detached. [Berry Shell](/shell#navigate-and-resume) also persists its workbench layout locally in `shell.sqlite`, separate from individual sessions.

**Text sessions.** When the agent has no terminal or web interface, the same
command replays recorded output and follows new output as it arrives. In an interactive
terminal, type a line and press Enter to send it to the agent. Press `Ctrl+D`
to disconnect while the agent continues its work. From a script, send input
with `berry session input write SESSION_ID --input "Check the sources"`.

Follow messages as JSON with [`berry session events`](/ports#follow-a-session-from-a-client). An `activity` event can describe a tool starting or finishing. The final `outcome` belongs to the session’s root call. A routine observing another session can use `session_wait` with `until: "settled"` to return when the other session finishes or waits for input again. [Session tools](/tools#sessions)

## Find sessions and read history

| What you want to see | Command |
| --- | --- |
| Runs that are waiting for input and were created in the past hour | `berry session list --status waiting-for-input --since 1h` |
| One run’s status, timestamps and result | `berry session read SESSION_ID --json` |
| The last 20 messages in order | `berry session messages SESSION_ID` |

`berry session list` shows the most recently active sessions first. Use `--sort created` to sort by creation time. With either sort order, `--since` filters by creation time.

In an interactive terminal a short list prints directly. A longer list opens in the built-in pager. Scroll with the arrow keys, press Space for the next screen or `b` to go back, and press `q` to quit. Berry fetches more rows as you scroll.

- To print one page, use `berry session list --no-pager`. A pipe or redirected output also prints one page. The default page size is 25.
- To cap the result, use `berry session list --limit 10`. A page can contain up to 100 sessions.
- For scripts, use `berry session list --json`. Read `items`, then pass a non-null `next` value to `berry session list --json --after CURSOR`. Keep the sort order and filters fixed. Use an absolute start time for `--since` when paging across multiple requests.

The status covers the whole session. A running child keeps the session
`running` while its parent waits for the result. When work is blocked on
session input, the CLI displays **WFI** (wait for input). Use
`waiting-for-input` in filters and JSON.

A unique ID prefix works in CLI commands. Use `berry session list --json` for
full IDs. JSON timestamps use Unix milliseconds. A null `updatedAt` means the
update time is unavailable. Reading or opening a session leaves its
update time unchanged.

Use `berry session messages SESSION_ID --last N` to choose how many messages
to read. For a record of the work itself, including tool calls and progress,
search, read or export the session history. Use a position returned for that session as `POSITION`. Omit `--from` to read the first page.

```sh
berry history search SESSION_ID "deadline"
berry history entries SESSION_ID --from POSITION
berry history entries SESSION_ID --ancestors
berry session export SESSION_ID history.jsonseq
```

Pass `--ancestors` to include shared ancestor history up to each fork with the original call and thread IDs. An export writes an RFC 7464 JSON sequence at one history revision, with start
and end records, the original entry positions and file references.

For a retained value, read `berry history entries SESSION_ID --json`. Find the entry with the value you want, then copy its `position` and the string in the value’s `$ref` field. Use `berry history value SESSION_ID POSITION REF` for JSON. For an attached file, copy its `$ref` and the position of the message that published it, then use `berry history file SESSION_ID POSITION REF saved.bin`. Choose a new file name. A reference is scoped to the session and the position that published it.

## Fork a saved session

Branch a persistent session at a committed history position without altering the original run. The new persistent session shares the immutable journal prefix up to that point, even if the parent session is later deleted.

```sh
berry session fork SESSION_ID --from POSITION --json
```

By default, a fork continues execution from that position (`mode: "continue"`). Add `--call-only` (`mode: "call"`) to repeat only the selected call with its recorded input and `State`. Use `--binding` (and optional `--export`) to supply a replacement entry, `--title` to name the branch, and `--request-id` to make the fork retryable. Re-executing bindings that may have external effects requires explicit `--allow-effects`.

To give forks an isolated copy of the project files as they stood at the branch point, start the original session with `--record-workspace` (which implies `--persist` and records workspace changes, including hidden files). Inspect the full lineage of a forked session with `berry history entries FORK_SESSION_ID --ancestors`. [HTTP fork operation](/reference/http#session-lifecycle)

## Stop a session

Use `berry session stop SESSION_ID` to stop that run. Other runs of the same
agent can continue. Use `berry session stop --all` to stop every active session
on the selected runtime. To interrupt only the current child, use `berry session child stop SESSION_ID CALL_ID`.

Stopping preserves a persistent session’s history. `berry session delete SESSION_ID` removes the saved history and can stop active work. Export any records you need first. If cleanup or recovery is still pending, inspect the session before retrying deletion.

## Request identity

A session ID identifies one run. The SDK assigns a request ID to each start or input submission unless you provide one. Two different request IDs represent independent requests even if the values match. To recover a lost reply, reuse the original request ID with the identical command. The CLI accepts `--request-id` on `run`, `session start` and `session input write`. [Replay a lost request and check receipt retention](/recovery).

## JSON-RPC over stdio

A client sends the scoped API method name, such as `listSessions`. A routine declares the corresponding native tool as `session_list`. Both accept the `persist` filter.

Start `berry runtime start --stdio` as a child process from the project directory. The parent holds the local operator’s session grant. Send one JSON-RPC 2.0 message per line on stdin and read replies from stdout (formatted across lines below for readability). Diagnostics go to stderr.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "listSessions",
  "params": {
    "limit": 10
  }
}
```

Use named parameters. For example, `writeSessionInput` takes `{sessionId, value, requestId}`. The JSON-RPC envelope's `id` pairs a request with its reply. The command's `requestId` identifies an admission or input across retries and transports.

Call `streamSessionEvents` with `{sessionId, includeInput: true}` to receive accepted input and output. Supply `after` to resume from a retained port position. To follow from admission in the same exchange, call `startSession` with `stream: true`. Both streams deliver `session.event` notifications tagged with the originating JSON-RPC request ID. Their final successful result is null. Closing stdin detaches observers, lets finite requests finish and stops the foreground host.

For retained files, `history.readFile` takes `sessionId`, `position`, `ref`, `offset` and `length` over stdio. Each reply contains the total byte size and the requested slice as Base64 in `data`. HTTP serves the same bytes with standard Range requests.

## Frozen runtime contract

The scoped client returned by `Runtime.connect(grant)` owns session commands, observation and history access. HTTP and stdio project these operations. Both SDKs use the listener’s route table. A released operation fixes its arguments, result, permissions, retry semantics and event order. The release gate runs an independent client against the candidate runtime. Changing the public contract requires an explicit design decision.

Each native and standard host tool has a public lowercase snake_case name of up to 64 characters. Use the same name in Markdown `tools`, `ctx.call()`, `operation_list` and model function declarations. For example, use `history_read_entries` to read history or `files_search` to search the workspace. The SDK exposes history reads through `history.readEntries`. The [external tools reference](/external-tools) describes the underlying host facilities and their schema IDs.

Agents can rely on the published name and argument schema of each native tool, including field names, types, required fields and validation constraints. The compatibility check runs a routine against the candidate runtime and compares the tools it sees with the frozen revision. [Runtime Tools](/tools).

Stopping execution and deleting a retained session are separate operations. After a durable session finishes, its recorded entries, values and files remain readable under the same grant until deletion. [Runtime HTTP API](/reference/http).
