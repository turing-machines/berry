# Design and Refactoring

## Trace before designing

Before adding or reshaping code, trace one concrete end-to-end caller through the real path:
1. **Input and trust boundary:** what enters untrusted and must be validated once?
2. **Authoritative owner:** which module owns the state and enforces the invariant?
3. **Forbidden states and permitted progress:** what must never happen, and what valid work must still proceed?
4. **Failure and cancellation boundary:** what happens on partial failure, timeout, abort, or duplicate invocation?

Check the existing codebase for the established pattern before introducing a new one.

## Minimum sufficient change order

Evaluate options strictly in order and stop at the first one that satisfies the requirement cleanly:
1. Reuse an existing capability, configuration, or platform/library primitive.
2. Apply a localized fix at the existing owner.
3. Extend the existing owner without breaking its contract.
4. Introduce a new module or abstraction — only when it owns a real invariant, resource lifetime, protocol boundary, or proven axis of variation (not a hypothetical future backend).

When replacing a superseded path, update its callers and tests in the same change and delete the dead path unless an explicit public compatibility contract requires keeping it.

## Structural criteria

- **Entities vs. value objects vs. pure logic:** Give stateful objects with identity their own atomic mutation methods; freeze interchangeable value objects after validation; keep stateless calculations as pure functions.
- **Dependency inversion at real boundaries:** Keep core domain logic independent of transport, storage engines, and vendor protocols. Define narrow consumer contracts and wire concrete adapters at the composition root.
- **Substitution integrity:** Any subtype, decorator, or wrapper must preserve the base contract's accepted inputs, promised outputs, cancellation semantics, and side-effect count. Never silently narrow valid inputs or retry non-idempotent side effects inside a wrapper.
- **Resource lifetimes and concurrency:** Release acquired resources in reverse dependency order inside `finally` or scoped cleanup. After every `await` across shared state, re-check cancellation, authorization, or version staleness before committing a write. Bound queues, buffers, retries, and waits.
- **Performance proportionality:** Stop early once the caller's bound (`N` items, first match) is met. Write directly into the target representation instead of building throwaway copies. Profile or measure before adding a cache — every cache must have a single owner, size bound, and invalidation rule.

## Recurring anti-patterns

| Anti-pattern | Why it fails | Correction |
| --- | --- | --- |
| Speculative abstraction / manager class | Adds indirection for one caller and obscures ownership | Call the concrete owner directly until real repeated variation exists |
| Scattered defensive checks (`if (!x) return null`) | Hides invalid-state origins and masks bugs as silent wrong output | Validate once at the boundary; assert or rely on the invariant internally |
| Dual state / derived cache stored mutably | Two sources of truth drift after partial failure or refactoring | Store one authoritative representation; compute derived views on read |
| Drive-by refactoring inside a bug fix | Expands diff risk, breaks review focus, introduces regressions | Separate behavioral fixes from unrelated cleanup |
| Catch-and-ignore or generic fallback | Converts crashes into silent corruption or stale state | Handle only expected domain refusals; propagate or fail closed on unexpected errors |
| Compatibility shim for unreleased/internal code | Doubles execution paths and test surface permanently | Migrate all internal callers and delete the old path together |
| Unbounded retries, loops, or buffers | Turns transient slowness into hangs or OOM failures | Enforce explicit timeouts, retry caps, and byte/count limits |
