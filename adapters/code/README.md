# Ordinary JavaScript routines

A native routine keeps its common YAML contract. Its body may export an ordinary
function; the first argument is the invocation value, the second contains declared
tools. Input/output schemas are optional constraints on JSON values. Without an
input schema, absent input is also accepted. A return value must always be JSON;
undefined is not a result. The runtime does not coerce arguments or results to text.

```markdown
---
name: revise
description: Draft an answer and apply independent review.
language: javascript
input: {type: string}
output: {type: string}
tools: [draft, review, improve]
---
export default async function (input, tools) {
  const draft = await tools.draft(input);
  const review = await tools.review(draft);
  return review.accepted ? draft : tools.improve({draft, review});
}
```

Helpers, classes, async/await, Promise.all and normal try/catch work within the
bounded guest. Successful tool calls resolve to their content. Failed calls reject
with an Error whose `outcome` describes the recorded status/content. An uncaught
dependency error preserves its original outcome, including `unknown`. Throw an
Error for a new application failure; return the actual successful value.

## Captured modules

Supply `.js`/`.mjs` files alongside routine Markdown in build `sources`. Relative
imports resolve against source labels; bare imports select exact supplied labels.
For example, `import Decimal from "decimal.js"` selects a supplied `decimal.js`
containing the package's compatible ESM distribution. Transitive static imports and
re-exports are captured in the immutable bundle; unrelated modules are omitted.
An entry can live entirely in a file: the routine body can contain
`export {default} from "./main.mjs"`.

The common compiler serves inline sources and Workspace file capture. Modules are
validated at build and receiving-side load without running their initialization.
Runtime does not open host files, consult node_modules or install npm packages.
Dependency acquisition/bundling precedes capture. CommonJS, native addons and Node
APIs require a different execution environment; they are not promised by this
profile. Dynamic imports and top-level await are refused.

## Execution and recovery

`replay.ts` reconstructs the function in a fresh QuickJS heap from recorded facts.
Module initialization and pure computations repeat. Calls are matched by ordinal
and exact request fingerprints, and completed results are delivered in retained
settlement order. Only new calls become Step proposals. Control alone admits,
authorizes, dispatches and records them. Promise.all failure waits for accepted
siblings; replay itself cannot repeat Tool effects. Only a trusted integration's
qualified failure can admit another attempt through Control's shared resource
contract in [Tools](../../docs/TOOLS.md#machine-owned-resource-attempts-2026-10-09). This is not an
exactly-once guarantee for external systems or a saved native JavaScript stack.

The guest exposes no host filesystem/network/clock/randomness. Pass timestamps
and IDs through input or obtain them through granted tools. Pending Promises with
no outstanding machine calls or declared input-port waits are refused. Captured code is limited to 1 MiB;
input/output envelopes to 4 MiB; guest memory to 64 MiB, stack to 512 KiB and drained
microtasks to 8192. The adapter reserves a fixed 128 MiB WASM arena around the
64 MiB guest heap: quickjs-emscripten 0.32.0 retains a typed-array context pointer
across job execution, which becomes stale if WASM memory grows during that job.
The fixed arena prevents that growth and keeps oversized-result failures and
subsequent executions usable. Worker/compute deadlines remain enforced by the adapter.
Worker initialization and queued proposals have a separate 30-second transport
deadline. The original two-second compute deadline starts when that proposal
actually enters the evaluator, rather than including startup and earlier work.
The worker transport remains capped at 32 posted proposals. Additional callers
wait for space before posting, within the same original 30-second transport
deadline; a burst does not make valid code an invalid transition. These are
unaccepted pure proposals held by their executions, not another effect queue.
Closing the runtime rejects admission waiters and joins its owned worker.
Control still owns execution allowances, cancellation and acceptance of results.
No timed-out proposal or Tool effect is retried by this transport correction.

One lazily opened evaluator worker lives until its owning CodeRuntime closes or
the worker fails. An idle worker is unreferenced so it cannot keep the process
alive. Tool waits do not repeatedly initialize Node and QuickJS; each proposal
still creates and disposes its own guest heap, modules and captured inputs.
This trades bounded resident worker memory for lower continuation latency and
startup CPU. Cloud density must include that memory; machine placement/suspension
remains the host's responsibility, not a second timer in the code adapter.

There is one authoring contract: a default function. The old named `step` entry
is rejected, with no compatibility executor. Internal Step proposals remain an
adapter detail; historical content is not rewritten.

The optional third argument is `context`. With declared ports,
`await context.receive()` yields the next `{id, content}` message and
`context.emit(value, kind = 'message')` publishes output. Retained deliveries and
publications replay in order without publishing twice. `await context.receipt(promise)`
returns the exact `{callId, executionId}` after durable admission, before the call
finishes. `await promise` separately waits for its result. Both use the same
recorded call; receipt delivery cannot redispatch it. No ambient execution or grant is exposed.
The replay transcript, including consumed messages, shares the 4 MiB envelope
bound; this is bounded resident execution, not an unlimited process heap.
At a native `next` transition, the guest receives the new position's calls and
exact input, state and delivered messages. Completed predecessor outcomes remain
in History; they are not copied wholesale into every later guest input. Inherited
pending work still prevents premature completion and its notifications retain
their exact content. Current call results cross the worker boundary once, with
separate IDs retaining their settlement order. This transport projection does
not raise the admission limit or summarize any value visible to authored code.

Retained operands use the same JSON codec's owned, frozen snapshots inside each
fresh heap. Authored input, received results and catalog observations remain
independent mutable copies. Each proposed call/publication is validated and
fingerprinted once before it is retained; later guest mutation cannot change that
snapshot. This avoids repeated validation of historical payloads without changing
the request fingerprints, replay order, runtime identity or existing limits.

## Shared host computation

An ordinary HostComponents owns its JavaScript evaluator. A process hosting
several machines can explicitly provide one `JavaScriptPool` through
`HostOptions.codePool`. Each host acquires a separate closeable `CodeUse`.
The process composition closes the physical pool after its machine hosts; no
ambient singleton, account state or provider credentials enter this owner.

The pool has explicit worker and waiting-request capacities. It runs one
proposal per evaluator and visits waiting uses in round-robin order. A full
waiting queue refuses a new pure proposal before worker submission, preserving
already queued work. These are host engineering settings, not token-plan or
machine-count tariffs. Production values require measurements.

Pool waiting and underlying transport share the original thirty-second
admission deadline. A started proposal retains the existing compute and guest
bounds. Closing one use rejects its queued proposals and joins its active
computation without terminating a peer's evaluator. Worker loss fails the
original proposal without automatic replay; another waiting use can acquire a
replacement only after original worker termination is confirmed. This wait
retains the original admission deadline. Scheduling does not change the accepted
guest implementation hash.

This shares portable guest computation only. It does not isolate native host
Components, shell commands, browser processes or workspaces between tenants.
History writers, Machine state, grants and custody retain their existing owners.
Production hosted placement, fenced activation, eviction and isolated OS
execution remain separate qualification gates.

Node's [worker guidance](https://nodejs.org/download/release/v24.21.0/docs/api/worker_threads.html)
recommends pooling CPU work; [Piscina performance notes](https://piscinajs.dev/advanced-topics/Performance%20Notes/)
explain queue/thread balance and repeated initialization costs. Berry retains
its existing confined evaluator and Control protocol.

## Verification

`tests/code-functions.test.ts` covers typed invocation, captured ESM (including
real Acorn), scoped calls, permissions, completion ordering, replay divergence,
restart without duplicate effects, unknown outcomes and computation limits.
`tests/code-routines.test.ts` and `tests/installations.test.ts` execute the shipped
ordinary-function compositions and authoring examples. Workspace capture uses
`tests/build-files.test.ts`.

`tests/javascript-pool.test.ts` covers fresh heaps and captured grants, fair
burst service, queue exhaustion, independent closure, physical evaluator loss,
original deadlines and HostComponents borrowing. Synthetic server measurements
separately establish density and latency; these tests do not certify production
multi-tenant isolation.
