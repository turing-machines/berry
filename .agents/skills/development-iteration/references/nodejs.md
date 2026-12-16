# Node.js and TypeScript: preserve the invariant across asynchronous work

Use these checks for affected Node.js/TypeScript code. Inspect the project's
runtime version, compiler options, owners and installed dependencies first. Do not
turn this reference into a framework migration or a mandatory package list.

## Representation and trust boundaries

- Validate external data at its real boundary using the existing schema/decoder.
  Validate the values and relationships required by the contract, not just the
  presence of property names. Inside that boundary, use precise domain types.
  Revalidate when authority, version or mutable state can have changed; these are
  different decisions, not redundant copies of input validation.
- Represent mutually exclusive states with an appropriate union rather than
  independent booleans that admit impossible combinations. Do not widen a contract
  to `any`, add assertions or make required fields optional to silence the compiler.
- Prefer concrete types and inference. Introduce a generic, brand or type-level
  transformation only when it expresses a needed relationship or prevents a real
  mix-up. Do not encode business computation in complicated conditional types.
- Native TypeScript execution strips types; it does not typecheck, validate data
  or make objects immutable. Follow the existing module/build model. When using
  stripping, verify supported syntax, import extensions and type-only imports
  against the exact Node version. Do not add a transpiler for erasable syntax.

## Concurrency, cancellation and effects

- A single JavaScript thread does not make read/await/write atomic. Trace what can
  change during each suspension or reentrant callback. Make acceptance use the
  existing transaction, compare-and-set, queue or lifetime owner; do not add a
  second mutex around only one caller.
- Bound in-flight work and queued input separately. `Promise.all(items.map(...))`
  starts all work, and a limiter around a materialized million-item promise array
  still retains a million queued items. Use the existing bounded worker or streaming
  path for large input. Independent small, bounded work can run concurrently.
- Propagate cancellation through the operation to underlying I/O. A timeout race
  stops waiting; it does not cancel the work. Reuse `AbortSignal` facilities when
  supported, preserve the caller's signal, and clean up listeners and timers.
- Cancellation and transport failure do not prove rollback. Retry only when the
  operation's idempotency or reconciliation contract makes it safe, with a deadline
  or terminal bound. Preserve evidence of accepted and uncertain external effects.
- Catch where the code can recover, translate a boundary error or add useful
  context; otherwise let it propagate. Preserve the cause and original outcome.
  Do not add catch/rethrow wrappers, a new error hierarchy or log the same failure
  at every layer. Expected failure must not become a fabricated empty success.

## Memory, streams and lifetime

- Bound working memory independently of retained dataset size. Use existing
  paginated/streaming reads, backpressure and bounded buffers rather than collecting
  an entire inventory before processing it. Pagination does not help if every page
  is appended to an unbounded array.
- Use Node's stream composition where its lifecycle fits. `pipeline()` carries
  errors and backpressure, but its destruction of streams must match the caller's
  contract, particularly HTTP responses. Honor cancellation inside custom async
  generators. Do not add a transform or cache merely because an example has one.
- Byte chunks are not text, line, JSON or CSV boundaries. Use an incremental decoder
  or the stream's encoding support; preserve partial records with explicit size
  bounds. Do not use `chunk.toString()` independently for arbitrary UTF-8 input or
  split CSV on commas when the contract permits quoting and embedded newlines.
- The creator or explicit lifetime owner releases streams, handles, subscriptions,
  timers, workers and child processes, including after partial acquisition. Use
  `finally` or supported disposal when it expresses that ownership. Cancellation
  must join or otherwise account for owned work rather than leave it detached.
- In request/shared execution paths, avoid blocking I/O and bound synchronous CPU
  work; `async` does not move a calculation off the event loop. Measure before adding
  workers or caches. A small synchronous startup read is not automatically a defect.
- Treat caches and indexes as projections with scope, bounds, freshness and
  invalidation. Reuse their owner; do not silently introduce another truth channel.

## Verify the relevant boundary

Use the project's existing runner and test-design policy. Select meaningful cases:
invalid external values, empty input, capacity plus one, a record split across
chunks, cancellation during I/O, a stale observation at acceptance, or failure
after an accepted effect. Choose cases for the actual risk, not as a universal suite.

For stateful code, assert legal transitions and observable effects. When generated
sequences or controlled async scheduling expose real gaps, reuse existing property
or model-based tests; their reference model must not reproduce the implementation.
Do not use sleeps, retries or raised timeouts to mask incomplete teardown or races.

## Primary references

- [Node: native TypeScript](https://nodejs.org/api/typescript.html)
- [Node: streams, pipeline and encoding](https://nodejs.org/api/stream.html)
- [Node: AbortSignal](https://nodejs.org/api/globals.html#class-abortsignal)
- [Node: event-loop and worker-pool bounds](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- [fast-check: model-based testing](https://fast-check.dev/docs/advanced/model-based-testing/)

[mcollina/skills](https://github.com/mcollina/skills/tree/main/skills/node) supplies
useful topic coverage. Consult official contracts and validate examples rather
than inheriting blanket package, error-handling or framework recommendations.
