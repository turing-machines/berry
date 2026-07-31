---
name: freeze-audit
description: Architecture freeze-readiness audit — verify a codebase is minimal, SSOT-clean, and conceptually coherent enough to freeze as a foundation for further construction. Use before declaring a layer stable, before building higher layers on it, or when asked to check for over-engineering, doc/code drift, or violations of the project's design constitution.
---

# Freeze Audit

Purpose: decide whether the current design can be **frozen** — used as a stable
substrate for further construction — and produce the ranked list of what must
change first. A freeze is a bet that below this line the cost of change now
exceeds the value of change (Parnas, *Designing Software for Ease of Extension
and Contraction*). The audit verifies the bet with evidence, not taste.

## Stance

- Audit against the project's **own constitution** (its concept/spec document),
  not against generic best practice. Brooks: conceptual integrity is the most
  important consideration in system design — one coherent metaphor, uniformly
  applied, beats a federation of good ideas.
- Two failure directions, equally fatal to a freeze:
  - **Under-design** — missing invariants, leaky abstractions, implicit
    coupling. Freezing it freezes bugs into the foundation.
  - **Over-engineering** — speculative generality (Fowler), abstraction before
    the third concrete use (the rule of three), machinery for futures that may
    never arrive (YAGNI). Freezing it freezes debt. Wirth's *Plea for Lean
    Software*; Hoare's dictum: aim for "so simple that there are obviously no
    deficiencies", never "so complicated that there are no obvious
    deficiencies".
- Complexity accounting: separate essential from accidental complexity
  (Brooks, *No Silver Bullet*; Moseley & Marks, *Out of the Tar Pit*). Every
  unit of accidental complexity must pay rent **today** — "we will need it" is
  not rent.

## Method — seven passes

Run every pass over the whole layer under audit. Every finding carries
file:line evidence; a violation without the code that shows it is not a
finding.

### 1. Constitution ↔ implementation traceability

Bidirectional:
- **Spec → code**: every normative claim in the concept document maps to code
  that realizes it. Unrealized claims are drift or vaporware — flag them.
- **Code → spec**: every mechanism in code traces back to a claim. An
  untraceable mechanism is either over-engineering or an undocumented design
  decision — both block a freeze until resolved.

Resolve each divergence in exactly one direction: fix the code or amend the
doc. The doc is the SSOT for *intent*; the code is the SSOT for *behavior*;
neither may silently contradict the other.

### 2. SSOT / DRY

Hunt & Thomas: every piece of knowledge has a single, authoritative,
unambiguous representation. For each fact — a constant, a protocol text, a
schema, a dispatch rule:
- Name its authoritative home.
- Every other appearance must be **derived** (a projection, generated, or a
  quote with a pointer) or deleted.
- Distinguish true duplication (same knowledge twice — violation) from
  coincidental similarity (different knowledge, similar shape). Forcing the
  latter together is the wrong-abstraction trap — duplication is far cheaper
  than the wrong abstraction (Sandi Metz).
- Materialized views (caches, indexes, denormalizations) are legitimate only
  if rebuildable from the source of truth by a mechanical procedure that
  exists in the code, not in intention (the event-sourcing discipline: log is
  truth, views are projections).

### 3. Minimality of the frozen core — Liedtke's test

For every concept inside the layer to be frozen, apply the microkernel
criterion (Liedtke, *On µ-Kernel Construction*): a concept is tolerated inside
only if moving it outside would prevent the system's required functionality.
Additionally:
- Occam/Kolmogorov lens: is this close to the smallest description of the
  behavior actually required today?
- Gall's law: a complex system that works evolves from a simple system that
  worked — verify nothing was designed "big up front" beyond what runs today.
- Sweep for: dead code, unused exports, unused parameters, configuration
  knobs nobody turns, abstractions with one implementation and no concrete
  second consumer (speculative generality), layers that only delegate
  (middle-man).
- Lampson's hint: "do one thing at a time, and do it well" — an interface that
  does two jobs is two interfaces wearing one name.

### 4. Interfaces and information hiding

- Parnas decomposition: each module hides one hard decision likely to change;
  its interface must not leak that decision (Spolsky's law of leaky
  abstractions). Name, for each module, the secret it keeps.
- Ousterhout (*A Philosophy of Software Design*): deep modules — small
  interface, large functionality. Flag shallow modules and pass-through
  layers whose interface is isomorphic to their implementation.
- Hyrum's law: with enough users, every observable behavior will be depended
  on, contract or not. Enumerate observable behaviors beyond the stated
  contract — a freeze amplifies all of them into de-facto API.
- Narrow-waist check (the IP hourglass; Saltzer–Reed–Clark end-to-end
  argument): if the design claims a thin waist, count its primitives; verify
  each passes the layer's own admission test, and that every rejected
  candidate is demonstrably expressible **above** the waist. Post-freeze
  additions to a waist are near-impossible by design — that is the point.

### 5. Invariants and illegal states

- List the invariants explicitly (from doc and code). For each, locate its
  enforcement and grade it: **by construction** (illegal states
  unrepresentable — Yaron Minsky) > **single guard** (one code path checks
  it) > **by convention** (comments and discipline). A frozen-layer invariant
  resting on convention is a finding.
- Algebraic properties claimed anywhere (idempotence, commutativity,
  associativity of merge, determinism of content addressing) must each be
  pinned by a code path or a test. An unclaimed-but-relied-on property is
  worse: state it, then pin it.

### 6. Effects boundary

- Functional core, imperative shell (Bernhardt); ports and adapters
  (Cockburn's hexagonal architecture). Verify: the core imports no platform
  APIs; all effects live behind ports; exactly one composition root wires
  adapters to core (dependency inversion — Martin's DIP).
- Determinism claims: anything memoized, cached, or content-addressed must be
  a pure function of its declared inputs — purity, not mere determinism, is
  what memoization requires.
- Check the boundary in both directions: effects leaking into the core, and
  core logic duplicated inside adapters.

### 7. Freeze verdict

- Extension audit: list the extension points and verify every planned
  next-step lands **above** the frozen line without reopening it (open-closed
  principle — Meyer, as a test applied to the roadmap, not as dogma).
- Deferred decisions: confirm each is genuinely deferrable to the last
  responsible moment (Poppendieck) and that its deferral does not leak into
  frozen interfaces as a premature commitment.
- Verdict: **FREEZE** / **FREEZE AFTER FIXES** / **NOT READY**, with fixes
  ranked by cost-if-frozen (Boehm's cost-of-change curve: architectural
  defects are the ones that get expensive), not by effort-to-fix.

## Output

Ranked findings, each: `{pass, severity, claim, evidence file:line, minimal
fix}`. Severity = cost if frozen as-is. End with the verdict, the exact
perimeter of the freeze (files/modules covered), and what stays fluid above
it. The audit is the deliverable: apply no fixes unless explicitly asked.
