# Language Machine: Legacy History Review

Date: 2026-09-24.
Evidence rechecked: 2026-09-25.
Status: inspected legacy behavior and synthetic measurements. The resulting new
design is specified in [History and Storage](HISTORY.md).

This review separates logical execution semantics from the physical file
adapter. The findings are not a specification to copy into the new machine and
do not establish a performance advantage for the new implementation.

## What the legacy model provides

- [Memory](../berry/memory/memory.ts) admits references to existing blocks and
  verifies their content addresses on reads. [Block](../berry/memory/block.ts)
  hashes encoded payloads together with canonical edge sets. Those edges are
  part of the encoded value, not merely an external index.
- [Machine publication](../berry/machine.ts), `#commit`, selects a new root
  through the head-storage contract. [FilePersistence](../berry/adapters/storage/file-persistence.ts)
  flushes pending block bytes before publishing that root. Durable publication
  therefore requires more than the two-operation byte-storage interface.
- [Context-update tests](../berry/tests/context-update.test.ts) check historical
  instruction versions and open calls that retain their targets while the
  caller selects new instructions.
- [Fold tests](../berry/tests/fold.test.ts) check that shortening the model's
  window preserves access to complete stored results, including after export
  and restoration.
- A synthetic branch experiment continued one origin with two different input
  events. The original export remained byte-for-byte unchanged; each compiled
  branch contained its own input and excluded the sibling's input. The branches
  shared an execution identity. Historical branching is therefore distinct from
  assigning identities to independent new executions.
- [Bundle export](../berry/memory/bundle.ts) transfers a reachable graph and
  verifies its closure. In the child-export experiment below, a cold import
  compiled to the same context. [MachineCheckpoint](../berry/adapters/storage/machine-checkpoint.ts)
  separately captures workspace files; graph export does not capture every
  external resource.

Keep immutable values, pinned definitions, retained context sources, coherent
commits, historical inspection, and recoverable projections. Their benefits do
not require preserving the complete legacy execution representation.

## 1. Identical calls can collapse independent executions

The synthetic scenario used `Machine` with a scripted root model issuing two
worker calls in one generation. Routing policy was absent. The worker returned
one final answer per model invocation. The independent variant declared
`session: true`; the ordinary child variant did not.

| Two calls in one generation | Recorded calls | Worker model invocations | Sessions including root |
|---|---:|---:|---:|
| Independent worker, equal arguments | 2 | 1 | 2 |
| Independent worker, different arguments | 2 | 2 | 3 |
| Ordinary child worker, equal arguments | 2 | 2 | 1 |

[Machine.#launchInvocation](../berry/machine.ts) creates the origin from target,
argument, and parent request, omitting the call slot. Equal calls in that request
therefore produce the same origin. The ordinary `frame` event includes request
and slot in the [event format](../berry/processor/record.ts).

This is a concrete identity defect, repairable within a graph design. The design
lesson is to distinguish value equality from execution identity. New-machine
acceptance must cover two identical calls in one batch, separately from retries
of one intended call.

## 2. Child updates propagate through ancestor selections

The synthetic scenario built a nested invocation chain using
`Processor.invoke`, selected it through `ExecutionTree.replace`, then appended
one text input to the deepest execution. Counts include only new blocks written
for that input and its publication through the ancestors, not initial setup.

| Invocation depth | Input blocks | Ancestor selection blocks | Total new blocks |
|---:|---:|---:|---:|
| 0 | 2 | 0 | 2 |
| 1 | 2 | 1 | 3 |
| 4 | 2 | 4 | 6 |
| 16 | 2 | 16 | 18 |
| 32 | 2 | 32 | 34 |

[ExecutionTree.replace](../berry/processor/execution-tree.ts) creates the
ancestor selections. This cost follows from the chosen root-selection model;
moving the same records into one file does not remove it. The measurement does
not establish that this is the dominant cost of a real assistant workload.

The new journal records changes to affected executions without records whose
only purpose is selecting updated heads through the ancestry.

## 3. Causal ancestry expands child exports

The synthetic parent argument referenced a 1,048,606-byte value. A child was
invoked with an empty argument. Its compiled context neither contained the
parent-only marker nor granted the address of that value.

Exporting from the child head nevertheless included the parent value. The
export was 1,049,450 bytes; after import, the value was present and the child's
compiled context matched the original.

The path runs through the child's request and its parent's history. The
[graph traversal](../berry/memory/graph.ts) follows all block edges. That is
consistent with the complete-closure export contract. It does not by itself
demonstrate a leak through the product UI.

The design lesson is to distinguish causal links, required data, access grants,
and export membership. A partial export must not include unrelated parent
payloads merely because their history is causally reachable.

## 4. Definition addresses do not identify executable behavior

A synthetic tool experiment used the same recorded pending call with different
runtime bindings:

- Changing only the tool description changed its definition address. A
  processor with only the changed definition reported the old call as orphaned.
- Keeping the definition unchanged while replacing the implementation bound the
  same address to code returning a different value.

[Tool binding](../berry/processor/invocation.ts), `bindTool`, combines a
definition address with externally supplied executable behavior.
[Definition encoding](../berry/processor/context-descriptor.ts) includes name,
description, and parameters.

A definition hash is valuable evidence of the declared contract. It does not
alone pin an external executor implementation. The new design separates value
versions, selected connections, and call identities; exact connection-version
metadata remains open.

## 5. Recovery cannot infer that an external action never happened

A controlled tool was executed once after its call had been recorded, and its
result was withheld from the record to represent a crash boundary. Restoration
without that tool binding produced `unmade: true` and "was not called" from
[Machine.#recover](../berry/machine.ts). The observed effect count was one.

This is an execution-semantics defect, independent of choosing a graph or
journal. A missing result does not prove non-execution. Recovery needs honest
uncertainty and executor-specific reconciliation or safe retry semantics.

## 6. Existing incremental projections work

[ExecutionIndex](../berry/processor/execution.ts) maintains disposable in-memory
projections and register marks. A synthetic line of empty input events produced
these `memory.get` counts through `Processor.execution`:

| Events, including origin | Cold projection | Repeated projection | Advance by one event |
|---:|---:|---:|---:|
| 101 | 102 | 1 | 3 |
| 1001 | 1002 | 1 | 3 |
| 3001 | 3002 | 1 | 3 |

These are block-read counts, not filesystem latency. Preserve incrementality;
measure cold reconstruction separately. The initial new file adapter may scan
the committed file at startup before persisted indexes are justified.

The [file adapter](../berry/adapters/storage/file-storage.ts) separately adds a
file-per-block layout and a chain of head files. Cold `FileHead.read` traverses
that chain. These physical costs should not be attributed to graph semantics.

## Validation scope

### Register review

The legacy [registers](../berry/processor/registers.ts) derive execution position,
invocation boundaries, the visible window, and the selected instructions from
history. The useful distinction is between a continuing execution, its state
at a particular point, and the information shown to a model. The new design
should preserve that distinction without copying the register representation.

[Window tests](../berry/tests/base.test.ts) demonstrate that changing visible
history preserves invocation identity and pending child work. They also cover
the caller's fixed context when inherited by a child and rejection of an old
generation after the window changes. [Context-update tests](../berry/tests/context-update.test.ts)
demonstrate that earlier instructions remain inspectable and open calls retain
their targets when the caller's instructions change. The
[generation admission check](../berry/processor/processor.ts) distinguishes
permitted intervening input or child progress from an intervening decision or
context change.

On 2026-09-25, seven selected tests across those two files and the
[execution-index tests](../berry/tests/execution-index.test.ts) passed with test
concurrency set to one. They cover window changes, child boundaries, stale
generation admission, instruction changes, pinned open calls, historical
reconstruction, and indexed historical reads. This verifies legacy behavior,
not equivalent support in the new implementation. Incremental indexes provide
the read optimization; the register tuple alone does not. The corresponding
behavioral requirements belong in [History and Storage](HISTORY.md).

### Earlier review

The 2026-09-25 documentation audit reran the in-memory scenarios for identical
calls, ancestor selections, child export, definition binding, historical
branches, lost-result recovery, and incremental projection reads. They reproduced
the outcomes and counts reported above. The linked implementation was also
inspected. This checks the legacy evidence, not the proposed new machine.

During the original review, these focused legacy test files passed in two runs,
each with test concurrency limited to two:

- Initial storage review: [memory values](../berry/tests/memory-values.test.ts),
  [execution index](../berry/tests/execution-index.test.ts),
  [publication](../berry/tests/publication.test.ts),
  [recovery](../berry/tests/recovery.test.ts), [fold](../berry/tests/fold.test.ts),
  and [checkpoint](../berry/tests/checkpoint.test.ts).
- Logical-model review: [context updates](../berry/tests/context-update.test.ts),
  [context bindings](../berry/tests/context-bindings.test.ts),
  [context contracts](../berry/tests/context-contracts.test.ts),
  [invocation returns](../berry/tests/invocation-return.test.ts), and
  [core](../berry/tests/core.test.ts).

The synthetic scenarios above are additional probes, not claims that the
existing suites cover the identified defects. The legacy implementation was
read and exercised without modification. No new-machine runtime, live provider
deduplication, billing behavior, or comparative throughput was validated.

The selected design preserves the useful immutable-data properties while
separating execution identity, causal relationships, permissions, and exports.
Its costs are explicit branching, snapshot, and partial-export contracts;
generic closure traversal will not define those features for us.
