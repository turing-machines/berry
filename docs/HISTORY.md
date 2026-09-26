# Language Machine: History and Storage

Status: canonical JSON history and asynchronous SQLite persistence are implemented. The concrete
recording contract is in section 7; verification scope is in section 8.
Date: 2026-09-24.
Updated: 2026-09-26.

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
choices and versions needed to establish what a model was actually shown.
Changing only that window must not change the execution's identity or original
invocation, abandon outstanding calls, or prevent their results from arriving.
Retaining information in history does not itself grant permission to expose it
in a later window.

Historical inspection must preserve the distinction between an execution's
identity and its state at a particular point. Later progress must not change
what an earlier decision is recorded as having seen. When a child receives
context from its caller, the supplied information must have an explicit scope
and version; the caller's subsequent progress must not silently change it.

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
   merge calls or executions. Initial identity allocation is specified in section 7.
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

Model requests must retain the prepared input, selected instructions, and
binding needed to identify what was submitted, within the declared recording
scope. A returned decision remains associated with that request. Before acting
on it, check whether intervening changes invalidate its use; unrelated progress
elsewhere in the machine is not by itself a reason to discard it. Recording a
response does not authorize actions under superseded instructions or permissions.
Context preparation and interpretation belong outside Control; Control enforces
the common execution and authority rules.

This recording establishes the retained evidence at the machine boundary. It
does not explain a model's internal reasons or prove that an external result is
true. Identical recorded input does not guarantee an identical future model
output. Content integrity and authentication are also distinct; section 7 states
the file adapter's trust boundary. These limits govern the audit promise in
[Direction](DIRECTION.md#records-and-user-ownership).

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

SQLite supplies the transaction boundary and rollback of interrupted writes.
History additionally checks the canonical encoding, sequence, hash chain, and
value addresses. Corruption in a committed record fails opening; it is never
treated as an incomplete tail. The selected physical behavior is specified below.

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

If changing instructions during an execution is later supported, the change
must be explicit in history. Earlier decisions and already issued calls retain
their original instructions and targets. Changing future behavior must not
silently restart the execution or reinterpret its past. The initial fixed
binding contract remains in force until this lifecycle is deliberately defined.

The causal graph remains available for inspection and scheduling. Current
execution positions are projections of committed events. A parent changes when
a transition actually concerns it, such as receiving a child's result; a
child's internal progress alone does not require an ancestor-selection cascade.
Resource or supervision rules may still require changes to other executions.

Journal records are linked by SHA-256 hashes for integrity, as specified below.
These hashes do not replace the distinct identities of executions and calls.

Historical inspection reads recorded facts and results. Starting a new execution
from historical state requires a new execution identity and an explicit link to
its source state; it must not accidentally reuse identities for newly intended
external actions. Full branching and partial execution exports remain later work.

The implemented continuation is a single chain, not arbitrary branching.
`execution.started.previousExecutionId` references a terminal root with the same
binding ID and initial input. The target version and permissions are retained by
default; explicit host-authorized continuation may select the current binding
and new grants after its state-compatibility check. Both selections are recorded
in the new start event, leaving the predecessor intact. A predecessor has at most one
successor. Creation and its first waiting step, containing state selected by the
binding's pure `resume` procedure, commit atomically. Retrying returns the same
successor even after an uncertain acknowledgement. Previous outcomes and calls
remain unchanged. Fresh execution limits are explicit host policy; reading
history or opening a client does not renew them. Control does not interpret
the retained state or automatically reissue previous calls.

Partial exports must define their required values and how they represent causal
references outside their scope. Whole-machine snapshots likewise need an
explicit boundary. Retention is a separate decision: immutability during
execution does not settle how long payloads must be kept.

The 2026-09-26 [bundle direction](BUNDLES.md#composition-closure-and-bytes) uses
one graph-closure serialization mechanism for compositions, data, and history.
A history bundle fixes a selected recorded boundary and its required content;
it is a transferable representation of that history, not a second execution
store. Its root contract determines inspection or restoration behavior. The
live journal can continue beyond an exported boundary without changing those
exported bytes. The common encoder and whole retained-history restoration are
implemented; partial exports and independent cloning remain later work.

Current commits link backward through `previous`. Following those links from
the latest included commit reaches the retained origin; the origin alone cannot
reach later commits. A history export must identify its selected boundary and
preserve the reference relation and required values. After an explicit reset,
the retained generation has its own origin; export cannot reconstruct erased
history. These rules concern selection, not a requirement to copy the legacy
block layout.

Machine import/export must establish a consistent snapshot and its intended use:
restoring the same machine or creating an independent copy. Current history
restoration preserves identity and dispatches no work. It requires empty storage
and a stopped former owner before resume. Independent copying and transfer of
host resources still need identity and ownership contracts; copying a live file
is not sufficient. A broader snapshot would include selected configuration,
agents, history/state, and owned values, with explicit external dependencies.
Credentials and external provider state are not implicitly portable payloads.
Required connection rebinding is explicit and cannot silently change an existing
call. Broader transfer and cloning protocols remain future work under the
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

The initial schemas and recording API are specified below. Trajectory exports,
long-term retention, and portability still need concrete scenarios before their
formats are set.

Historical inspection, retained model requests, and explicit window selection
are implemented in the native text path. [Context](CONTEXT.md) separates retained
completed exchanges, the selected model input, and pending execution work. A
selection and its prepared request are recorded in one step. Context inheritance,
instruction changes during execution, and full branching remain later work.
This does not prescribe legacy registers, a head object, or a storage layout.

The trusted-owner machine API can inspect an execution at a committed journal
revision and read an addressed value. Historical inspection reconstructs that
execution without running code or effects and excludes later commits. It is a
linear scan intended for inspection, not a scheduler path or a persisted index.
The current native routine retains the full conversation in state even when a
program excludes a prefix from model input. This changes what the model sees
without reducing journal or live-state size; it is not a storage compactor.

The [legacy review](HISTORY_REVIEW.md) records the evidence behind this choice.
A performance advantage over the legacy system has not been verified.

Bounded [message ports](PORTS.md) use this same recording boundary. Message
payloads are addressed values; endpoint sequence, identity and direction belong
to `port.message` events. Native consumption and updates share the continuation's
commit. Tool delivery has a separate `port.consumed` event before live code sees
the input. It establishes a delivery attempt, not external processing. Per-port
records, pending IDs and byte usage are derived execution projections with
declared bounds. No separate queue store or second authoritative log is added.
Several fragments may be admitted in one atomic commit. Live subscriptions read
these same projections after acknowledgement, with explicit cursors and no new
event format. An interrupted observer can reread recorded fragments; that does
not establish that an external producer can resume. Unsubmitted fragments in a
connection's buffer are outside accepted history.

## 7. Implemented initial format

The current sources are [History](../machine/history/history.ts),
[JSON values](../machine/memory/value.ts), the [Store port](../machine/history/store.ts),
and the [file adapter](../adapters/stores/file.ts).

**Values.** The first encoding accepts JSON: null, booleans, finite numbers,
strings, dense arrays, and plain objects. Object keys sort by JavaScript's
string ordering; JSON.stringify supplies scalar escaping and number spelling.
Negative zero normalizes to zero. Undefined properties, accessors, cycles,
non-JSON objects, and nesting beyond 128 levels are rejected. This is Berry's
specified encoding, not a claim to implement an external canonical-JSON standard.
An address is `sha256:` followed by the lowercase SHA-256 hex digest of those
UTF-8 bytes. Accepted values are copied and deeply frozen. [Media](MEDIA.md) stores
inline bytes as base64 inside content parts under this same JSON contract.
URL parts retain references, not fetched snapshots. Dedicated large-object
storage and binary streaming remain future work.

**Commits.** A Store record is canonical JSON `{ commit, hash, values }`, where
`hash` addresses the encoded commit and envelope `values` maps new value addresses
to their payloads. A commit has exactly these fields:

```text
version:   1
machineId: persistent machine identity
sequence:  monotonically increasing machine journal position
previous:  { $ref: previous commit address }, or null at origin
events:    accepted execution and content-admission events
values:    sorted array of { $ref: address } for newly introduced JSON values
```

The initial origin at sequence zero establishes machine identity and has empty
events and values. An explicit owner [reset](RESET.md) replaces retained history
with an empty origin at the next sequence, preserving machine identity. Its
sequence is the new generation; execution is append-only within that generation.
Composition supplies a random UUID for a new machine; reopening retains the
recorded identity. A commit's identity is `(machineId, sequence)`, independent
of its content hash. Root execution IDs are `<machineId>/execution/<sequence>`;
call IDs are `<machineId>/call/<sequence>/<slot>`; an attached child is
`<callId>/execution`. Slots distinguish identical calls in the same step.
An uncertain append stops the live History. Reopening inspects that sequence;
Control continues from accepted facts instead of resubmitting the old transition.

A root `execution.started` may include a machine-scoped `requestId`. The start
receipt and execution share one atomic commit; Control reconstructs its lookup
from those events. Repeating the same request returns the original execution
without another commit, including after completion or restart. Changed target,
input, permissions or call/step/concurrency allowances conflict. The first
deadline remains authoritative; a retry cannot extend it. Starts without a
request ID still have distinct identities. This is local start deduplication,
not a promise of exactly-once external effects. [Server](SERVER.md#start-receipts)
specifies the boundary and [receipt tests](../tests/start-receipts.test.ts)
exercise uncertain acceptance on both sides of the storage append.

`History.commit(expectedRevision, events, values)` rejects a stale revision,
freezes the proposal, and appends it atomically. Required new values accompany
their events in that append. Only the successful durable acknowledgement updates
the in-memory indexes. A storage exception makes subsequent commits unavailable.
`value(address)` returns a frozen value. Control validates event meaning and
references before this recording boundary; History owns encoding and integrity.

Owner reconciliation is a separate `call.reconciled` fact with a reason, never
a replacement Tool result. Control releases attempt accounting only after its
durable acknowledgement. When the original dispatch has no terminal result,
its `unknown` outcome and the owner decision share one commit. A lost
acknowledgement is recovered by ordinary replay. Accepted results and consumed
inboxes are not rewritten. See [Tools](TOOLS.md#recorded-events-and-outcomes).

**Asynchronous acceptance.** `History.open(store, identity, bundle?, capacity?)`
restores and validates history before returning it. Store reads are an
`AsyncIterable<string>`; initialize, append, reset, and close return Promises.
The boundary does not require SQLite, a local thread, or synchronous storage.
Accepted in-memory reads and graph operations remain synchronous.

`History.transaction` owns one FIFO admission queue, bounded to 256 outstanding
operations by default (including the operation in progress). Control and
Installations use it to keep preparation, durable acknowledgement, and projection
publication together. A callback can make sequential commits, but cannot await
models, Tools, or nested admission. Models and Tools execute outside this queue.
The transaction handle cannot be reused after the callback or issue overlapping
writes. Closing rejects new admission and joins accepted operations before closing
storage. Capacity rejection does not accept or publish the rejected proposal.

Public mutation methods return Promises. Callers await start, resume, cancellation,
input, content admission and installation receipts; HTTP responds after that same
receipt. Inputs are copied before queuing, IDs and preconditions are evaluated
inside admission, and projections change only after persistence. A failed or
uncertain append stops publication and requires reopening. An asynchronous
adapter must never acknowledge a queued but uncommitted write as accepted.

**Content admission.** `History.admit(bytes)` validates the common bundle in
isolated graph memory and records `{type: 'content.added', root: {$ref: address}}`
with its new values in one ordinary commit. Repeating an admitted root is
idempotent. `roots` is a projection of those records. Control validates and
skips these non-execution events during replay and historical inspection; they
do not consume execution steps or dispatch effects. The root reference retains
the graph in whole-history exports even if no execution has used it yet.

`History.export(root)` selects an existing content closure; omitting the root
selects the latest history tip. Generic graph operations and encoding now live
in `machine/memory/`; History adds ordered acceptance and physical persistence.
There is still one Store and no independently writable installation database.
Installation interpretation and binding are owned by
[Installations](../machine/installations.ts), as specified in [Bundles](BUNDLES.md).
An uncertain content append makes the same History unavailable to Control until
reopening, just as an uncertain execution append does.

History uses [Memory](../machine/memory/memory.ts) for both values and commits.
Preparing a commit validates all explicit content edges before IO; publication
follows the storage acknowledgement. The physical envelope carries precisely
the new values named by the commit. Reopening verifies their addresses and
closure against that same batch and preceding memory. There is no fallback
reader for the superseded envelope. Format markers stay at v1 during development;
older files are rejected, never rewritten or reset automatically.

**Export and restoration.** `Machine.export()` returns the common
[bundle](BUNDLES.md#implemented-memory-and-bundle-contract) rooted at the latest
commit. The previous links retain the entire current generation, including data
used only in earlier commits. Raw event IDs remain causal/semantic references;
the previous chain and commit value edges establish whole-history closure.
Partial-history and selected-execution export are not implemented.

Restoration first validates bundle integrity and the complete commit chain in
isolated memory. `compose(..., bundle)` also reconstructs Control to validate
execution semantics before opening destination storage. `Store.initialize`
admits all records atomically to empty storage; SQLite uses one transaction.
Existing data is never overwritten. Identities, revision, generation, accepted
targets, deadlines, results and dispatch evidence survive. Restoration itself
does not reconcile or dispatch calls. The former machine owner must be stopped
before running the restored history; host code, credentials and resources are
rebound separately. This does not transfer ownership between running hosts or
make an independently runnable clone.

**File adapter.** The adapter uses Node's built-in `node:sqlite` and
`DatabaseSync`, with no additional npm dependency for storage.
[Node 24 API source](https://github.com/nodejs/node/blob/v24.21.0/doc/api/sqlite.md)
states: "All APIs exposed by this class execute synchronously."
The [FileStore](../adapters/stores/file.ts) therefore sends operations to one
persistent [Worker](../adapters/stores/worker.ts), which exclusively owns the
[SQLite connection](../adapters/stores/sqlite.ts). Node calls this mechanism
"threads that execute JavaScript in parallel."
[Worker threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html).
It isolates the synchronous database API; it does not wrap ordinary asynchronous
network IO or create a thread per agent or query.

The request boundary admits at most 256 outstanding operations, including while
opening. Each acknowledgement has a 30-second bound. A worker failure, unexpected
exit or lost acknowledgement terminates the worker and rejects pending requests;
reopening resolves what actually committed. Startup reads pages of at most 128
records and approximately 1 MiB; one larger record can occupy a page by itself.
History still reconstructs the retained graph and Control projections in memory.
Paging bounds transfer duplication, not total retained memory or CPU replay cost.

The database has application ID `0x42455259`, user
version 1, and one strict table, `commits(sequence INTEGER PRIMARY KEY, record
TEXT NOT NULL)`. The sequence comparison and insertion use one SQLite transaction.
New files are created with mode 0600; existing file permissions are preserved.

The connection uses `locking_mode=EXCLUSIVE`, `journal_mode=DELETE`, and
`synchronous=EXTRA`. Exclusive ownership lasts until close, including between
commits. One main database owns machine records; SQLite's `-journal` companion
may remain during exclusive ownership and after a crash until recovery. Preserve
it with the database; never manually discard it or copy a live database alone.
This is the one-authoritative-file decision, with SQLite's required recovery
file explicitly acknowledged. [SQLite locking and synchronization](https://www.sqlite.org/pragma.html),
[rollback journals](https://www.sqlite.org/tempfiles.html#rollback_journals)
describe these mechanisms.

On open, SQLite handles rollback and `quick_check` checks database structure.
History then verifies every committed envelope and reconstructs its indexes.
Unknown database identity/version, gaps, incorrect hashes, or invalid value
addresses fail opening. Hashes detect accidental damage; they are not an
authentication mechanism against someone who can rewrite the file and hashes.
Durability relies on a local filesystem and storage honoring SQLite's locks
and synchronization. Network-filesystem behavior and real power-loss survival
have not been independently verified for this implementation.

## 8. Verification of the first implementation

[History tests](../machine/history/history.test.ts) check addressing, immutable
snapshots, lossy-value rejection, stale revisions, reconstruction, and committed
corruption. [Storage tests](../tests/storage.test.ts) kill a separate process
before, inside, and after the same SQLite transaction implementation used by the worker, then reopen and
continue writing. The inside-transaction witness forces and verifies uncommitted
page spill to disk before termination. These tests also check writer exclusion and preservation
of a foreign database. [Control tests](../tests/control.test.ts) inject failed
writes and lost acknowledgements at intent, dispatch, and result boundaries.

[Asynchronous storage tests](../tests/async-storage.test.ts) pause persistence to
check unpublished state, concurrent ordering, queue bounds, cancellation, joined
shutdown, and event-loop progress. They also terminate the actual worker before
dispatch and after commit but before receipt; reopening accepts exactly the
durable prefix. [Storage performance](STORAGE_PERFORMANCE.md) records the bounded
HTTP/fan-out stress workload and measured limits. No schema, encoding, or version
marker changed for asynchronous persistence, and user history is not rewritten.

These witnesses establish the tested process-crash and recording behavior.
An independent mutation check removed the dispatch commit in an isolated copy;
the lost-dispatch-acknowledgement witness failed as expected. The working source
retains that commit.
They do not simulate failing hardware or prove durability on every filesystem.
Recovery checkpoints, retention rules, continuous binary media transport, and
partial export remain later work. [Bundle tests](../tests/bundles.test.ts)
exercise current history roundtrips, unchanged recorded outcomes without repeated
inference, empty-destination enforcement, semantic rejection before disk access,
and rollback after a later restoration insert fails.
