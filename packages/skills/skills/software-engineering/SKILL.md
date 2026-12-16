---
name: software-engineering
description: Fundamental software engineering principles, anti-patterns, design criteria, scientific debugging, impact-aware verification, and review checklists. Load for non-trivial architecture, implementation, debugging, refactoring, or code review; skip for trivial lookups or small local fixes.
---

# Fundamental Software Engineering Principles

Build the smallest coherent design that enforces the required behavior and invariants. Every rule below carries its concrete reason and the anti-pattern it prevents.

## Applicability and fast path

- **Use this skill** for new features, non-trivial bug fixes, refactoring, boundary or API design, performance work, and code reviews.
- **Take the fast path** for a clear, localized 1–3 line change with an obvious owner: read the owner, apply the minimal edit, run the narrowest affected check, and stop without design ceremony.
- **Follow existing working code** over stale documentation or generic preferences unless the user explicitly asks to change the convention; note any doc-vs-code drift in your final reply.

## Seven core laws

1. **One owner, one source of truth.** Give every domain fact, state transition, and policy decision one authoritative owner; derive views instead of duplicating mutable state or parallel fallback paths. *Why:* duplicated truth inevitably drifts under edits. *Anti-pattern:* shadow flags, second caches without an invalidation owner, copy-pasted validation predicates, or silent fallback readers.
2. **Deep modules, narrow contracts.** Hide implementation complexity behind small, cohesive interfaces with explicit preconditions, postconditions, and failure modes. Split a module only when the boundary removes knowledge from callers or isolates a real lifetime or variation axis. *Why:* shallow indirection exports complexity without reducing it. *Anti-pattern:* one-method pass-through wrappers, speculative `Foo`/`IFoo` pairs with one implementation, or splitting files merely to hit a line count.
3. **Make illegal states unrepresentable.** Parse and validate untrusted data once at the trust boundary into strict types or immutable value objects; keep multi-field transitions atomic so rejected mutations leave prior state intact. *Why:* local invariants eliminate defensive guesswork everywhere downstream. *Anti-pattern:* boolean flag matrices (`loading && !error && ready`), mutable exposed internals, or type assertions substituting for runtime validation.
4. **Minimal scope, zero speculative abstraction.** Solve the actual consumer's problem with the smallest coherent diff; wait for real repeated variation before generalizing, and replace superseded paths and callers together. *Why:* unused generality is permanent maintenance and regression debt. *Anti-pattern:* unrequested refactors, speculative config knobs, dead compatibility shims, or cosmetic edits outside the task.
5. **Local reasoning and explicit lifetimes.** Prefer pure calculations, straightforward control flow, and explicit ownership of acquired resources (files, sockets, locks, processes, timers) with symmetric cleanup on success, error, and cancellation. Match work, allocations, and I/O to the result the caller consumes. *Why:* hidden coupling and leaks cause non-local failures under load or cancellation. *Anti-pattern:* hidden global state, unawaited fire-and-forget tasks, unbounded buffering, or `O(N^2)` accumulation in hot loops.
6. **Fail explicitly and securely at boundaries.** Fail closed on invalid input, missing authority, or invariant violations; preserve causal errors and never swallow exceptions. Keep untrusted input out of shell/SQL/template interpolation and secrets out of logs, errors, and history. *Why:* silent fallbacks turn small defects into data corruption or security holes. *Anti-pattern:* empty `catch` blocks, broadening permissions to silence errors, or string-interpolated commands/queries.
7. **Comments carry missing knowledge.** Comment invariants, ownership rules, ordering constraints, units, or non-obvious tradeoffs that cannot be read from the code; delete stale comments whenever the law changes. *Why:* stale comments mislead humans and agents alike. *Anti-pattern:* narrating line-by-line assignments or adding boilerplate docstrings to trivial symbols.

## Companion references

Load a companion with `skill_read` and its topic name only when the task needs that depth:

- `design-and-refactoring` — design decision order, state/boundary modeling, concurrency/lifetimes, performance proportionality, and anti-pattern table.
- `debugging-verification-review` — scientific root-cause debugging, impact-aware regression testing, falsifiable pre-completion checklist, and read-only code review protocol.
