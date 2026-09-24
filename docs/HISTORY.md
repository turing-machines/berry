# Language Machine: History and Storage

Status: agreed logical model and initial storage constraints. Encoding, APIs,
and the physical commit protocol remain open. The new implementation does not
exist yet.
Date: 2026-09-24.
Updated: 2026-09-25.

This document develops the recording boundary in the
[implementation reference](IMPLEMENTATION_REFERENCE.md) and
[structure](STRUCTURE.md). The protected legacy implementation supplies evidence,
not a required format. The findings and measurements behind this decision are
in [Legacy History Review](HISTORY_REVIEW.md).
The callable boundary and control's use of this recording model are described
in [Tool Definitions, Calls, and Results](TOOLS.md).

## 1. Agreed starting point

**Use content-addressed immutable values and one journal of atomic commits,
with explicit execution identities, call identities, and causal links.** Current
execution state is derived from that journal. Causality, access permissions, and
export membership have separate meanings.

This recording boundary belongs to one logical machine, independently of its
host process. Give the machine a persistent identity and define the scope of
its execution, call, and commit IDs. A future network of machines does not imply
one shared journal, global commit order, or an atomic commit across machines.

**Start with one machine and one storage file.** Keep the first implementation
small, then extend it when measurements establish a need.

- One owner serializes writes. Agent computations may proceed concurrently;
  their accepted transitions pass through the machine's recording boundary.
- Ordinary execution appends data instead of rewriting committed history.
- A completed commit has an explicit boundary. Recovery accepts only completed
  commits; an incomplete tail does not become execution state.
- Build the initial indexes in memory by reading the file at startup. Persisted
  indexes and recovery snapshots are later optimizations.
- The file format, byte offsets, indexing, and physical durability operations
  belong to the storage adapter. Control depends on its guarantees.
- Record changes to the affected executions directly. A child update does not
  require new head-selection records at every ancestor. The call graph is
  derived from recorded relationships.

The one-file constraint concerns authoritative machine storage, including the
recorded payloads it owns. Workspace files, credentials, and diagnostic output
have separate responsibilities. It does not prescribe a particular database,
binary format, record schema, or serialization library.

The logical choice follows the [review of execution semantics](HISTORY_REVIEW.md).
The legacy file-per-block layout alone would not justify it: either logical
model could be stored in one file.

## 2. Distinguish the responsibilities

This separation is about data roles, not a requirement for separate
databases, class hierarchies, or write paths.

| Role | Purpose |
|---|---|
| Execution history | One ordered journal of atomic commits containing accepted facts: input, planned calls, results, cancellation, and completion, with explicit execution and call identities. |
| Addressed data | Content-addressed immutable versions of instructions, arguments, results, documents, and media referenced by execution. |
| Current state | Derived execution positions, outstanding calls, and consumed messages. Updated incrementally and reconstructible from committed history. |
| Trajectory | A view of a selected execution for inspection, evaluation, or training, preserving what was available at each decision. |
| Diagnostic log | Operational observations such as transport failures and timing. It is not an alternative source of accepted execution state. |

A context window is another view over permitted information. Folding a result
out of that window must not, by itself, delete the stored result. Record the
choices and versions needed to explain what a model was shown.

An evaluation trajectory must distinguish information available before a
decision from information learned afterward. Exporting the whole history as a
prompt would erase that distinction. The exact trajectory export schema remains
open.

## 3. Recording and execution

The common path is:

```text
incoming event
    -> validate a proposed transition
    -> commit accepted facts, state changes, and outgoing call intents
    -> publish the committed state
    -> dispatch outgoing calls
    -> accept results through the same recording boundary
```

State changes here describe the accepted transition. A separately persisted
state snapshot is not required for the first version. In-memory state is a
projection, never an independently writable authority.

A commit may affect several executions, such as completing a child and
delivering its result to a caller. The journal records the changed facts
together. It does not require republishing the whole tree of execution heads.
Its order is the order of accepted commits; causal links describe dependencies
between operations, including computations that ran concurrently.

Before acknowledging a commit, all values required by its accepted state must
be durably available. Prepared bytes outside a completed commit do not publish
execution state or authorize dispatch. This is one recording boundary, not
independent transactions for values and their accepted references.

The recording contract must establish these guarantees before implementation:

1. A commit publishes a complete transition, including its outgoing intents.
   Partial writes must not expose part of the transition as accepted state.
2. The adapter acknowledges durability before control acknowledges acceptance
   or dispatches an outgoing effect. The promised failure model and physical
   durability mechanism must be specified and tested.
3. A failed or uncertain commit stops further publication until storage has
   been reconciled. An in-memory success must not bypass a persistence failure.
   A proposed commit needs stable identity so recovery can establish whether it
   was accepted after a lost acknowledgement, rather than append it again.
4. Recovery uses committed facts and recorded results. It does not need to call
   a model again merely to reconstruct already accepted state.
5. Call identity represents one intended operation. Two intentional calls with
   identical targets and arguments, including two calls in the same batch,
   remain distinct; retries refer to the original call. Each independently
   started execution also has a distinct identity. Value deduplication must not
   merge calls or executions. Identity allocation and encoding remain open.
6. A terminal result is accepted once and made available to its caller in the
   same transition. Recorded consumption prevents a duplicate notification from
   advancing that continuation again. This is not exactly-once network delivery.
   Late evidence may be retained without reopening the completed call.

Transitions are computed from explicit recorded state. Check their expected
state again at commit so concurrent results, cancellation, or input cannot apply
a stale proposal. Observations of time, randomness, and external state that
affect a decision must be captured at the boundary; reconstruction must not
replace them with new observations. IDs may be allocated before acceptance,
but must be preserved when reconciling an uncertain commit.

### External uncertainty

Recovery must distinguish these situations:

| Evidence available | Required interpretation |
|---|---|
| A call is committed but is known not to have been dispatched | It remains eligible for dispatch under its execution rules. |
| An external action may have happened, but its result is not committed | The outcome is unknown unless the executor can establish it. |
| A result is committed | Restore that result rather than repeating the action to rediscover it. |

The dispatch protocol must establish what counts as evidence. Merely finding a
call without a result does not prove that it was never sent. An intent to send
also does not prove that the receiver executed it.

The history can guarantee one accepted local outcome. Safe repetition of an
external effect also depends on the executor's contract, including any remote
deduplication or reconciliation support. Recording a request hash does not
guarantee a repeated model response or prevent another provider charge.
Availability of the machine and storage is required to settle outstanding local
calls; an unavailable system cannot durably record a deadline merely because
wall-clock time passed.

## 4. First file adapter

Keep the initial implementation limited to the agreed storage guarantees:

- Store the authoritative records and their owned payloads in one file.
- Serialize appends through one writer and make completed commits identifiable.
- Enforce exclusive writer ownership; a second process must not open the same
  storage for writing while it is owned by the first.
- Rebuild address and execution indexes from the committed portion on startup.
- Advance those indexes from newly committed data during ordinary execution.
- Keep storage-specific recovery and physical IO behind the adapter contract.

The encoding must define how to detect an incomplete final write, validate
record boundaries, and distinguish that tail from corruption of previously
committed data. Previously committed corruption must be reported, not silently
treated as a harmless tail. The exact encoding and treatment of an incomplete
tail before the next write remain design work.

Neither a custom append format nor a database has been selected. Compare a
candidate's actual persistence behavior with the one-file requirement before
adopting it. Do not choose storage based only on the number of methods exposed
by its interface.

## 5. Identity, relationships, and historical views

Keep these meanings explicit:

| Meaning | Rule |
|---|---|
| Value address | Identifies an immutable encoded value; equal values may share storage. |
| Execution and call identity | Identifies an intended execution or operation; equal input does not establish identity. |
| Definition version | Pins the instructions or contract used. A definition hash alone does not identify the implementation of an external connection. |
| Causal link | Records which operation caused another or which result answers a call. It does not itself grant access to the related execution's data. |
| Access permission | Authorizes a specific use of information or a component under the execution's granted scope. |
| Export membership | Selects the records and values needed for a declared export scope. It does not automatically include every causal ancestor. |

Pin relevant definition versions and represent the selected connection
explicitly. The exact connection and implementation-version metadata remains
to be specified. Changing a description must not be mistaken for either a new
intended call or proof of a change in executable behavior.

Persist enough about the selected binding to detect an unavailable or changed
implementation on restart. Do not claim seamless recovery across arbitrary code
upgrades. A mutable file path, URL, or provider session handle is not an immutable
snapshot of its contents. Retain required input bytes or explicitly record the
limit on reconstruction; changing external data must not rewrite historical
evidence.

The causal graph remains available for inspection and scheduling. Current
execution positions are projections of committed events. A parent changes when
a transition actually concerns it, such as receiving a child's result; a
child's internal progress alone does not require an ancestor-selection cascade.
Resource or supervision rules may still require changes to other executions.

Journal records may themselves be hashed or linked by hashes for integrity.
Whether to do so, and the exact encoding, remain open. Such hashes must not
replace the distinct identities of executions and calls.

Historical inspection reads recorded facts and results. Starting a new execution
from historical state requires a new execution identity and an explicit link to
its source state; it must not accidentally reuse identities for newly intended
external actions. Full branching and export formats are not initial features.

Partial exports must define their required values and how they represent causal
references outside their scope. Whole-machine snapshots likewise need an
explicit boundary. Retention is a separate decision: immutability during
execution does not settle how long payloads must be kept.

Machine import/export must establish a consistent snapshot and its intended use:
restoring the same machine or creating an independent copy. Define ownership
transfer and the treatment of outstanding calls before enabling either; copying
a live storage file is not sufficient. Include the selected configuration,
programs, history/state, and owned values, and declare external dependencies.
Credentials and external provider state are not implicitly portable payloads.
Required connection rebinding is explicit and cannot silently change an existing
call. The format and protocol are future work under the
[placement and portability framing](IMPLEMENTATION_REFERENCE.md#placement-portability-and-connected-machines).

Address verification belongs to the value contract: reject bytes that do not
match their claimed address when admitting or reading a stored value. The exact
encoding and hash algorithm must be specified with the first record schema.

## 6. Implementation acceptance and later growth

Before using the initial adapter for durable execution, demonstrate:

1. Reopening the file reconstructs the same accepted state and recorded results.
2. Interruption during each commit stage exposes either the preceding complete
   state or the next complete state, never a partial transition.
3. A failed commit dispatches no new effect and acknowledges no accepted input.
4. An effect completed before a lost result remains honestly uncertain unless
   its executor can reconcile it.
5. Two identical calls in one batch retain distinct call identities and, for
   routine calls, distinct child executions. A retry keeps its original call
   identity; duplicate notification cannot advance the caller twice.
6. Incremental projections agree with fresh reconstruction; corrupt committed
   records are detected. Context folding preserves retained source values.
7. A commit affecting a child and its caller is recovered as a whole. Internal
   child progress does not append records solely to select heads at ancestors.
8. A lost commit acknowledgement reconciles to that commit without duplication.
   Competing transitions cannot overwrite a newer accepted state, and a second
   process cannot acquire the file's write ownership concurrently.

When branching or partial export is implemented, verify that a new execution
has a distinct identity and an export excludes unrelated parent payloads. Test
causal relationships and permissions independently.

Measure startup reconstruction, commit latency, file growth, and memory used by
indexes on representative executions. Add persisted snapshots, indexes,
segments, or separate large-object storage only when a concrete measurement or
requirement justifies them. Those changes must preserve the recording contract.

Still to specify before coding: exact event and value schemas, machine identity
and execution/call/commit identity scope and allocation, commit encoding and
durability behavior, writer exclusion, interrupted-tail handling, and the public
recording API. The journal plus content-addressed values is the selected logical
model. Trajectory exports,
long-term retention, and portability need concrete scenarios before their
formats are set.

The [legacy review](HISTORY_REVIEW.md) records the evidence behind this choice.
A performance advantage over the legacy system has not been verified.
