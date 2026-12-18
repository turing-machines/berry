---
updated: "2026-12-17"
title: Resume an AI agent after a crash
description: Crash recovery for persistent sessions, human approval waits and tool calls with an unknown outcome.
---

A persistent Berry session can resume after a runtime restart. Start with `--persist`, keep the session ID and reopen the same store. If an external tool may have acted, check its receipt before retrying. [Try a runtime restart](#try-a-runtime-restart).

A start receipt identifies accepted work. Store its runtime and session ID to reconnect. For streams, keep the last position your application processed. The SDK identifies each submission automatically. If your application must redeliver a command after a process restart, persist the command with its request ID before sending it.

| Situation | What survives | What the caller or operator does |
| --- | --- | --- |
| Client disconnected | The selected runtime owns the admitted run. Closing a reader releases its attachment. A volatile result can disappear when the run finishes. | Reopen a persistent run with `berry session read SESSION_ID` or resume events from the last port position. Use `--persist` at start when later observation matters. |
| Start reply lost | Within the same authority scope, an identical start returns the original admission while retained. Conflicting reuse is refused. Volatile start receipts last for the engine process’s lifetime, including after the in-memory result is released. Durable receipts live with the retained session. Explicit deletion expires that history and fences its original identity. | Keep the same runtime, credential scope, request ID, exact installed binding, input, attachments and original options (including persistence, absolute deadline, permissions and recipients). Keep the same attachment bytes. After deletion the result cannot be replayed. After volatile host loss an old ID provides no deduplication guarantee. Reconcile the task before deliberately starting new work. |
| Runtime restarted | Standalone file execution ends with its host. An ordinary in-memory run loses its state. A persistent session retains committed calls, waits, inputs, outputs and history in its store. | Reopen the same profile/store on a compatible host, with the original bindings and resources available. Read the original session ID. [Walk through a restart](#try-a-runtime-restart). |
| Code routine suspended | The runner journals context operations for replay. An explicit continuation retains its resume handler, JSON state and wait. | Keep the handler and its package available. Read the outcome delivered on resumption before acting again. |
| New package deployment | Active calls, historical receipts and imperative replay stacks retain their captured package digests. An idle session waiting for input adopts a compatible active deployment (or rollback) on its next message without losing history, state or session model overrides; incompatible updates keep the session's current version. | Keep captured packages and compatible runners available for active and historical calls. Deploy or roll back a package name to update future admissions and subsequent turns of idle sessions. |
| External action has outcome `unknown` | The call ID, recorded input or content reference, receipt and available dispatch evidence remain available in retained history. The external system may already have performed the action. Pure read-only observations settle execution failures as `failed` rather than `unknown`. | Read the original call and compare its identifier/receipt with the supplier’s record. The adapter can reconcile when the service supports it. Otherwise the operator or application owner decides whether further action is justified. |
| Request cancelled or session stopped | Ending a client wait stops observation. Explicit session stop requests cancellation of execution and cleanup. An external action already sent may complete or remain uncertain. | Read the outcome. Use `berry session stop SESSION_ID` to stop work and `berry session read SESSION_ID --json` to inspect it. Reconcile accepted external effects before any replacement action. |

For step-by-step inspection, use [session history](/sessions#find-sessions-and-read-history). To branch or replay a saved run from a committed history position without altering the original session, use [session forking](/sessions#fork-a-saved-session). For a backend client, see the [HTTP exchange](/reference/http#start-and-reconnect).

## Choose how a routine waits

A JavaScript or TypeScript routine can await `ctx.io.read()`, `child.read()`, `child.wait()` or `ctx.timer.delay(ms)`. Python provides `ctx.read()`, `child.read()`, `child.wait()` and `ctx.delay(ms)`. A persistent session can record the wait, release the worker and resume on a compatible host.

During replay, the runner executes the function again and supplies recorded results for earlier journaled operations. Keep their order deterministic. Derive decisions from input and recorded results. A direct external effect in the function body can run again. Put effects behind granted calls and keep their receipts.

For a long conversation, return an explicit continuation with a named `resume` handler, JSON `state` and a `wait`. The handler receives the saved state and the result of that wait. The example below waits for a call to `io_read`, so the handler reads `step.outcome`. A direct `wait: {operation: "io.read"}` delivers `step.message`.

## Try a runtime restart

This model-free agent produces a draft, waits for a human edit and finishes the same session after a restart. Use a new project directory and a separate local profile so the restart affects only this demo. In a POSIX shell, set `export BERRY_CONFIG_DIR="$(mktemp -d)"`. In PowerShell, use `$env:BERRY_CONFIG_DIR = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))).FullName`.

Create just two files in the empty directory. If you already ran `berry init`, move the generated `agent.md` outside the project. A code package links its Markdown routines, so the starter prompt would require a model.

```json title="berry.json"
{
  "name": "example.handover",
  "main": "MAIN.mjs#main"
}
```

Save the following module beside `berry.json`. The runtime can release the runner process while it waits. On resumption the handler receives the saved draft and the input operation's outcome.

```js title="MAIN.mjs"
export async function main(material, ctx) {
  const draft = "Handover: " + material
  await ctx.io.write(draft)
  return {resume: reviewed, state: draft, wait: {operation: "call", binding: "io_read", input: {}}}
}

export async function reviewed(step, ctx) {
  if (step.outcome.status !== "completed") throw new Error(JSON.stringify(step.outcome))
  const feedback = step.outcome.value
  if (feedback.done) return step.state
  const note = step.state + " / " + feedback.value
  await ctx.io.write(note)
  return note
}
```

Start the run in the background. Keep the session ID it prints.

```sh
berry run . --persist --background --input "The migration is complete."
```

Run `berry session read SESSION_ID --json` with that ID. Wait for `waiting-for-input`. Use `berry session open SESSION_ID` to read the draft, then press Ctrl+D to disconnect. Restart the **demo runtime** in the same terminal and reconnect.

```sh
berry runtime stop
berry runtime start
berry session open SESSION_ID
```

When the original draft reappears, enter `Monitor errors for one hour.` and press Enter. The finished note reads `Handover: The migration is complete. / Monitor errors for one hour.`. Use `berry session events SESSION_ID --include-input` to check the original draft, the edit and the completed outcome. [Read session history](/sessions#find-sessions-and-read-history).
