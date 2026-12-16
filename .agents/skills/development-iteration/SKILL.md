---
name: development-iteration
description: Required baseline for every project task, including investigation, design, implementation, refactoring, review, tests, configuration and explicitly assigned delivery. Derive the smallest sufficient change from observable behavior, invariants and existing owners; verify it and integrate owned work. Includes focused Node.js/TypeScript guidance. Apply alongside specialized skills, without turning research into implementation or development into deployment.
---

# Development iteration

Build the smallest coherent system that satisfies the requested behavior and its
invariants. Minimize independent concepts, authoritative state and execution paths;
keep the code understandable. A shorter diff is not better if it adds another
mechanism, moves complexity to callers or leaves the original failure intact.

Use this workflow throughout project work, including when another skill supplies
domain expertise. Apply only the steps the task needs: a question needs evidence,
a change needs verification, and a release needs authorization. Do not turn
these decisions into mandatory documents, approval ceremonies or a new framework.

## Read the governing owners

User instructions and the project's maintained contracts govern the work. This
skill owns the development process, not a competing product or architecture policy.
Read relevant subtree instructions before editing. Use current primary sources
when an uncertain external contract affects correctness; inspect examples before
adopting them. A familiar pattern, popular skill or vendor claim is not evidence.

For Berry, including Cloud and older worktrees, read the current owners:

- [Current product scope](../../../AGENTS.md#current-product-and-stage-scope) governs which products enter tests, scenarios and qualification.
- [Project instructions and development/deployment boundary](../../../AGENTS.md#local-development-and-deployment-top-priority): commands, worktrees, integration, workload limits and delivery authority.
- [Runtime boundary](../../../runtime/README.md): runtime scope and subsystem ownership. Cloud product policy belongs to its repository.
- [Object, state and invariant design](../../../AGENTS.md#architecture-and-implementation): KISS/YAGNI, state ownership, atomicity, encapsulation and drift.
- [Diagnostic design rule](../../../AGENTS.md#diagnostics-at-execution-boundaries): runtime logging and trace instrumentation alongside implementation.
- [Test design and maintenance](../../../tests/AGENTS.md): which tests deserve to exist and which witnesses to reuse.

For another project, find its corresponding owners instead of importing Berry's
commands or product decisions. Keep rules at their owners; link rather than copy.
For Node.js/TypeScript changes, also read [the Node.js guidance](references/nodejs.md)
and apply only the relevant parts. It does not replace the project's runtime,
dependency, style or test choices.

## Establish the task and its evidence

- Identify the requested outcome, its user or caller, constraints and the concrete
  observation that would establish success. Preserve explicit non-goals.
- Distinguish investigation, implementation, integration, publication, installation
  and deployment. Read-only requests remain read-only. "End to end" does not grant
  permission for external effects or turn development into a release.
- Inspect the actual revision, entry point and relevant retained evidence. Separate
  observed facts, inferences and unknowns. Do not infer current behavior from an old
  report, a method name, a passing build or another agent's summary.
- Resolve routine choices from the project and task. Ask only when a missing answer
  materially changes correctness, scope or authorization; continue independent work.
- For source changes, use the project's private branch/worktree procedure and note
  the starting main revision. Preserve other work and user state. Never integrate
  another session's unmerged branch, qualify its work or contact it without authority.

## Derive the change from first principles

Trace the real path before designing: input, decision owner, state transition,
side effect and observed result. Inspect callers and recovery paths as well as the
function named in the bug report. State the forbidden outcome and the progress
the system must still permit. An implementation that rejects all work is not correct.

For each proposed field, event, helper, type, module or service, be able to answer:

- Which required behavior or invariant makes it necessary?
- Which existing owner should make the decision or hold the authoritative fact?
- Which concrete consumer uses it, and what changes for that consumer?
- What required scenario fails if it is omitted?

A roadmap, a potential second backend or "future flexibility" is not a consumer.
A public contract may have external consumers: absent local references do not
prove it is dead. Resolve that uncertainty before deleting it.

Check construction, accepted mutations, callbacks and asynchronous boundaries
against the project's invariant owner. Identify the actual acceptance point and
the mechanism that excludes conflicting transitions. Consider stale observations,
partial acquisition, cancellation and uncertain external effects where relevant.
Do not replace this reasoning with a class hierarchy or a pattern name.

## Choose the minimum sufficient implementation

Try, in order: no change if the requirement is already satisfied; existing
configuration or capability; a local correction; extension of the existing owner;
only then a new abstraction. Stop at the first option that preserves the required
semantics without exporting disproportionate complexity or recurring cost.

- Reuse by meaning. Merge copies of the same rule at its owner and remove the
  superseded path and consumers in the same change. Similar text with independent
  reasons to change does not justify a shared abstraction.
- Call the owner directly. Keep a wrapper only when it enforces an invariant,
  owns a lifetime, crosses a boundary or hides a decision from its caller.
- Do not introduce speculative configurability, generic managers, registries,
  class/interface pairs, fallback readers or compatibility paths. Respect explicit
  compatibility obligations; do not invent them for unreleased behavior.
- Prefer the existing platform primitive or installed dependency when it fits.
  Do not add a package, rewrite a standard protocol or change the stack for fashion.
- Use types to express actual states and contracts. Do not manufacture generics,
  brands or factories without a concrete error they prevent. A type assertion is
  not validation, and a compile-time guarantee is not a runtime authority check.
- Keep cohesive operations together. Split when the boundary removes knowledge
  from callers or isolates a real responsibility, not to satisfy a line-count limit.
  Straightforward control flow is preferable to clever compression.
- Keep the change connected to the requested outcome. Repair drift in the touched
  path; report unrelated findings instead of silently turning a fix into an audit.

### Match work to its inputs

Derive the work from the result the caller consumes. If it needs the first N
matches in order, stop at N. Compute shared values once at their narrowest
valid scope. Derive lookup, allocation and conversion counts from the inputs
that change. Keep mutable state with the operation or stream that owns it.

Write directly into the representation the caller needs. For a length or limit
check, reuse the count or the format's sizing operation. Allocate intermediate storage only
when a consumer needs it. Preserve framing, encoding, early refusal and isolation.

In review, trace the loops against those counts. For a suspected hot path,
measure calls, allocations, temporary bytes and elapsed time before and after
on the same representative inputs. Compare outputs and limits, including empty
input and the exact boundary.
Use temporary instrumentation when needed. Keep reuse local unless measurements
justify the lifetime and invalidation costs of a shared cache.

### Design objects and subsystem boundaries

For a design change, trace one real caller through the objects it uses. Locate
the domain decision, the accepted state, the concrete implementation and the
owner of acquired resources. Use the relevant example below to inspect the
proposed diff. The examples illustrate design choices in TypeScript. Keep the
project's names, contracts and existing synchronization mechanisms.

**Decomposition, abstraction and encapsulation.** Split objects by the facts they
own and the operations that must keep those facts consistent. An entity has
identity across changes. A value object is interchangeable with an equal value.
Here a document keeps its selection while replacing its span. Both endpoints
change together, and a rejected edit leaves the previous span observable.

```ts
type Span = Readonly<{start: number, end: number}>

function span(start: number, end: number): Span {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    throw new RangeError('Invalid span')
  }
  return Object.freeze({start, end})
}

class Selection {
  #extent = span(0, 0)
  get extent(): Span { return this.#extent }
  select(start: number, end: number): void { this.#extent = span(start, end) }
}
```

An exposed mutable span or separate endpoint setters let callers break the
invariant. Keep pure calculations as functions. For a rule spanning several
entities, find the aggregate or transaction that can accept the entire change.
Separate entity modules can share that acceptance boundary.

**Object composition and delegation.** Give the containing object its own
identity and let each part answer for the facts it owns. In this fragment a
thread presents its root call and delegates cancellation to it.

```ts
// Thread
get view(): ThreadView {
  return Object.freeze({id: this.#id, parent: this.#parent, call: this.#call.view})
}

close(): Promise<void> { return this.#call.cancel() }
```

A second mutable outcome on the thread would need repair after every call
transition. Follow references in the other direction too. Association permits
use, aggregation groups independently owned objects, and composition gives the
whole responsibility for the specified part's lifetime. In the host's shared
close operation, consumers finish before their suppliers can be released.

```ts
await runtime.close()
if (runtime.active) throw new Error('Runtime release is unconfirmed')
await suppliers.close()
```

Trace partial acquisition and a second concurrent close to the same lifetime
owner. A client that borrows one supplier has no reason to close the whole scope.

**Inheritance, polymorphism and substitution.** Use a Template Method when
existing implementations share an algorithm and specialize a step. Here every
encoder accepts the same field values, including quotes, delimiters and newlines.
Callers select an encoder once and use its public operation.

```ts
abstract class RowEncoder {
  protected abstract readonly separator: string
  protected abstract field(value: string): string

  row(fields: readonly string[]): string {
    return fields.map(value => this.field(value)).join(this.separator)
  }
}

class CsvEncoder extends RowEncoder {
  protected override readonly separator = ','
  protected override field(value: string): string {
    return '"' + value.replaceAll('"', '""') + '"'
  }
}
```

Review a subtype through a base-typed caller. Rejecting a previously valid field
breaks substitution. The same test applies to promised outcomes, authority and
cancellation. Independent variations such as compression compose with the encoder.
A replaceable calculation alone can be a Strategy supplied as a function.

**Ports and Adapters, Composition Root.** Apply dependency inversion at the
subsystem boundary. The consumer defines the contract it needs. The host selects
and owns the concrete implementation when it assembles the system. This fragment
belongs to the host storage extension's managed acquisition.

```ts
this.#store = await SQLiteStore.open(this.#path, options)
signal.throwIfAborted()
return new History(this.#runtime, this.#store, this.#store.limits, this.#log)
```

Follow the import when changing the backend. History takes the existing
`Store` contract. The Adapter translates that contract into native database
operations and preserves its commit, failure and read guarantees. A database
branch in History or a second admission path in the adapter crosses that boundary.

**Facade.** Use a facade when several callers would otherwise reconstruct a
subsystem operation. Here the catalog owns how live and retained entries form
one ordered page. The client owns the lifetime of the caller's grant.

```ts
// Client.list
this.#check()
const page = await this.#catalog.list(this.#scope, query, signal)
this.#check()
signal.throwIfAborted()
return page
```

A new transport should reach the same catalog. Merging two inventories in its
handler introduces a second paging algorithm. The check after the read covers
revocation while the operation was pending. Interface segregation lets a
listing view depend on `Pick<Catalog, 'list'>`. Enforce access at the real
call boundary because TypeScript erases that annotation.

**Abstract Factory.** Select a family together when its products must agree.
A document editor may need both a reader and a writer for the selected
format. Its caller can supply one family for the whole edit.

```ts
function rewrite(bytes: Uint8Array, format: Format, edit: (doc: DocumentValue) => DocumentValue) {
  const document = format.reader().read(bytes)
  return format.writer().write(edit(document))
}
```

Look for two independent format selections that could pair incompatible
products. A single product with ordinary construction needs no family factory.

**Chain of Responsibility.** Use an ordered chain when a handler can explicitly
decline a request and the next handler may handle it. Define what stops the
chain. In this resolver a refusal or a failure is terminal.

```ts
function resolve(query: Query, handlers: readonly Resolver[]): Resolution {
  for (const handler of handlers) {
    const result = handler.resolve(query)
    if (result.kind !== 'unhandled') return result
  }
  return {kind: 'unhandled'}
}
```

If each stage must transform the previous stage's output, compose a pipeline.
A handler that retries a refused operation elsewhere changes its meaning.

**Other recurring choices.** Pick a pattern when its condition occurs in the
actual change. The last column identifies the responsibility to inspect in review.

| Pattern | Concrete reason to use it | Inspect |
| --- | --- | --- |
| Factory Method | An existing creator varies one product inside its construction workflow. | The caller still uses the creator's normal workflow. |
| Builder / Prototype | Assemble a validated configuration in stages, or derive a variant from an existing configured value. | Drafts stay private. A copy shares only deliberately shared state. |
| Singleton | A resource really is unique in a specified scope. | Two independent runtimes can each own their scoped instance. Check existing host ownership before introducing global access. |
| Bridge | Two dimensions already vary independently, such as a renderer and an output device. | Adding a device leaves the renderer hierarchy intact. |
| Composite | A leaf and a group support the same operation, such as measuring a layout tree. | A group delegates to its children and defines how their results combine. |
| Decorator / Proxy | Wrap an operation to add behavior, or mediate access to a particular subject. | A wrapper preserves the wrapped contract, including cancellation and effect count. |
| Flyweight | Many objects measurably duplicate immutable data, such as glyph outlines. | Position and other per-use state belong to each occurrence. |
| Command / Memento | An edit must be queued as a value, or an owner must restore a captured edit state. | Identify the receiver and snapshot owner. External effects need their own recovery evidence. |
| Observer / Mediator | Several views follow accepted changes, or peer components need one owner for an interaction protocol. | An observer can detach. A mediator coordinates peers without absorbing their domain state. |
| State | Legal behavior changes with a lifecycle phase. | One owner changes phase. Start with a discriminated union while it expresses the behavior clearly. |
| Iterator | A consumer traverses an inventory larger than one page. | Cursor scope, ordering, bounds and cancellation survive the traversal. |
| Visitor / Interpreter | Operations vary over a stable node family, or executable meaning belongs to a real grammar. | Check the cost of adding a node kind and reuse the existing language owner. |

At review, point to the import, setter, duplicated predicate, subtype restriction
or cleanup site that would violate the boundary. Exercise the corresponding
caller through that change. When the existing design already localizes it, keep it.

## Write comments that carry missing knowledge

Comment the contract or reasoning that a maintainer cannot recover from the code:
an invariant, precondition, ownership rule, ordering constraint, unit, non-obvious
failure policy or justified tradeoff. Document public behavior where the project's
contract requires it. Do not narrate assignments, translate a function name into
prose or add docstrings to everything.

Check comments against the implementation and its consumers. Delete stale claims
and revise comments when their law changes. Keep meaningful rationale near its
owner; do not duplicate a design document in every caller. A comment cannot stand
in for enforcement. Follow the requested scope for separate documentation work.

## Verify the behavior, not the appearance of work

- Finish one coherent change across its real consumers before routine verification.
  Reproduce the original counterexample. Capture it in an executable witness when
  it protects meaningful behavior; reuse the existing witness whenever it fits.
- Apply the project's test-design policy. Test failure modes and guarantees rather
  than private call order or the implementation's spelling. Expected outcomes must
  be independent of the algorithm under test. Use property-based or model-based
  tests when a real law or state transition warrants them; do not add a second test
  library or extract a framework merely to write a test.
- Use automatic affected selection and required static/architecture checks. Preview
  unexpectedly broad selection and fix false dependency edges. An instruction-only
  change needs instruction/link/skill validation, not unchanged product builds.
- Exercise the requested journey through the actual local source entry points with
  isolated state and profiles. UI behavior needs a real relevant UI check; types
  alone cannot establish layout, retained selection or interaction. Never use the
  personal desktop or user accounts as test fixtures without permission.
- Start only necessary resources through the existing workload owner. Batch
  independent reads and eligible checks; serialize shared writers. Do not invent
  a session cap, host-wide queue or resource guard. Stop only resources you own.
- Read retained failure output before changing code or rerunning. Classify the
  cause: product defect, invalid test, environment, synchronization or uncertainty.
  Fix the owner; do not raise timeouts, swallow errors or weaken assertions to pass.
- After a correction, rerun affected failed checks. Reuse successful evidence when
  behavior, inputs, dependencies, toolchain and relevant outputs remain unchanged.
  A commit SHA change alone invalidates nothing. Do not cache behavioral execution
  by assertion or rerun a passing suite just to recover its output.
- Preserve original failures and unresolved uncertainty. Report unrelated failures
  without claiming the aggregate passed or taking over their subsystem. Broaden
  verification only for changed dependencies, new risk or a required project gate.

For Berry, run source checks under the [project development and delivery rule](../../../AGENTS.md#local-development-and-deployment-top-priority)
in every session and worktree. It owns local test selection and human authorization for CI/CD. If a source check implicitly
builds an image, repair that path or report the exact blocked step; do not run it,
impersonate CI or silently skip it. The current project boundary owns exceptions
and separately assigned deployment, not historical CI notifications.

## Integrate owned work without chasing main

Refresh main at the integration boundary. Merge or rebase only your branch onto
already integrated main, preserving both intents. Assess interaction through
behavior and dependency closure, not just changed filenames.

Retain the task's selected checks and their evidence. Rerun only invalidated task
checks plus checks for conflict resolutions or newly identified interactions;
do not inherit the entire unrelated incoming-main test inventory. For Berry,
`changedTests(root, lastVerifiedRevision)` identifies the affected increment;
intersect it with the retained selection and add the required interaction coverage.
Let existing static-check caches decide their own reuse.

Commit only owned verified changes. Integrate through the repository's atomic
main procedure; never reset, rewrite or force main. If it moved, assess the new
increment rather than restarting all verification. Do not hold an integration
lock during tests. Remove your merged branch/worktree under the project rules.
Push only when authorized; never trigger delivery as an accidental side effect.

## Delivery authorization

Read the project's current delivery owner for standing grants and steps that
require a separate request. For Berry, first check the
[development and deployment boundary](../../../AGENTS.md#local-development-and-deployment-top-priority),
then the
[CI owner](../../../scripts/AGENTS.md#ci),
[product delivery policy](../../../AGENTS.md#product-delivery). Cloud releases follow the delivery policy in the Cloud checkout.
Apply the grant to the component and destination it covers.

Reuse an already suitable, verified artifact, including for a request worded
"rebuild". If a new release is authorized and necessary, use its maintained
qualification and updater path. Never deliver worktree/test outputs to a personal
installation or bypass the installer. Preserve user data and accepted work.

Pin the source, relevant dependencies and artifact through qualification. A later
main movement does not invalidate matching evidence; do not rebuild identical
inputs. Before replacement, inspect the actual installed/running version and avoid
rolling back newer delivered changes. Resume only when the capture and relevant
inputs are unchanged; a source change requires new affected qualification.

Inspect original failed jobs before retrying. Check publication separately from
evidence upload: a failed job can follow a successful release. Follow the delivery
owner's failure-notification and recovery path. Preserve uncertain external outcomes;
never repeat a publication or other effect blindly.

## End-to-end completion

**"Works" means the requested user journey works end to end.** This is the
single owner of completion claims across projects; linked instructions and memory
must not weaken it.

- Before saying "fixed", "ready" or "done", verify the original entry point through
  the expected usable result, including affected authority, resources, retained
  state, integrations and failure recovery. Verify what is affected, not everything.
- A build, HTTP 200, process, health check, sign-in screen or narrow test proves only
  that observation. None replaces the requested operation. A clearer error message
  does not fix an operation that still fails.
- For repair or delivery in an existing environment, verify against the actual
  installed/running version there. Isolated fixtures and controlled providers prove
  only their declared scope. Model-quality claims require appropriate live evidence.
- If the original scenario remains unresolved, continue authorized repair and name
  the exact remaining step. Preserve failed evidence; never relabel a failed aggregate
  a clean pass after a retry or present infrastructure success as product completion.
- Do not cross authorization boundaries to finish. Development ends with local
  verification and integration. Report source implementation separately from an
  unverified deployed outcome when publication or installation is outside scope.
- Keep the final report brief: resulting behavior, meaningful verification, integrated
  revision where useful, and concrete limitations. No ceremonial report or new ledger.

## Research basis

Adapted from [DeerFlow's evidence-first change assessment](https://github.com/bytedance/deer-flow/blob/main/.agent/skills/engineer-system-change/SKILL.md),
[Karpathy guidelines](https://github.com/multica-ai/andrej-karpathy-skills/blob/main/skills/karpathy-guidelines/SKILL.md),
[Anthropic's invariant review](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/pr-review-toolkit/agents/type-design-analyzer.md)
and [comment review](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/pr-review-toolkit/agents/comment-analyzer.md),
[Google's review criteria](https://google.github.io/eng-practices/review/reviewer/looking-for.html),
[Ousterhout and Martin on decomposition and comments](https://github.com/johnousterhout/aposd-vs-clean-code),
[Fowler on YAGNI](https://martinfowler.com/bliki/Yagni.html),
and [Trail of Bits on property-based tests](https://github.com/trailofbits/skills/blob/main/plugins/property-based-testing/skills/property-based-testing/SKILL.md).
These inform the method; local contracts and observed behavior decide each change.
