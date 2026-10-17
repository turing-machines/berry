# Language Machine: History and Storage

Status: canonical JSON history and asynchronous SQLite persistence are implemented. The concrete
recording contract is in section 7; verification scope is in section 8.
Date: 2026-09-24.
Terminology alignment: 2026-10-05; dated verification below retains its original
scope and does not validate the paused Gate 1C draft.

This document develops the recording boundary in the
[implementation reference](IMPLEMENTATION_REFERENCE.md) and
[structure](STRUCTURE.md). The protected legacy implementation supplies evidence,
not a required format. The findings and measurements behind this decision are
in [Legacy History Review](HISTORY_REVIEW.md).
The callable boundary and control's use of this recording model are described
in [Tool Definitions, Calls, and Results](TOOLS.md).

Cross-subsystem meanings are defined by [Platform terminology](TERMINOLOGY.md).
History is the durable acceptance boundary; its storage adapter implements
persistence. State, Control and other domain owners validate their respective
transitions. Neither History nor its Store becomes an installed Resource simply
because it stores data.

Named data and selections are governed by [State](STATE.md). Its owner commits
`state.updated` events through the same admission queue and durable Store,
referencing immutable values. Control interprets only execution events; the
State owner validates and reconstructs namespace/key versions. Content admission
alone never grants authority to update named data. No separate database or
mutable persistent registry is introduced.

Restoration captures caller-owned bundle bytes and limits before the first
asynchronous storage inspection. History works from the parsed private Memory;
composition's semantic validation and destination restoration use the same
bounded private copy. A caller mutating its Buffer or allowance while opening
cannot change which machine is validated or written. This changes admission,
not accepted History or the bundle format. See the restoration witnesses in
[the architecture research](PLATFORM_ARCHITECTURE_RESEARCH_2026_10_11.md).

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
| Named State | Versioned namespace/key selections of immutable values; domain owners validate their meanings and update through the same History transaction. |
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

Canonical preparation owns one deeply immutable JSON snapshot together with its
SHA-256 address and exact UTF-8 byte count. The transient EncodedValue in
`machine/memory/value.ts` constructs those facts once; it retains no encoded
payload string. Memory, History packing, bundle production and the existing
bounded caches consume that same preparation. Cache keys derive from the prepared
identity, and the cache retains only the snapshot and size. Raw foreign pages
still pass canonical parsing and address checks; logical reads still compare
their original stored address and byte count. These transient objects do not
change persisted records, pages, hashes, the wire format or writer ownership.
Packing cannot accept unchecked caller-supplied size metadata. Durable append
still precedes publication and cache admission. Byte preservation and remaining
CPU/desktop scope are recorded in [the runtime loading record](RUNTIME_LOADING_2026_10_14.md).

macOS preparation, 2026-10-14: every writable SQLite history connection also sets
`PRAGMA fullfsync=ON` before writing, including staged Reset generations and
reopened writers. SQLite's `synchronous=EXTRA` decides when to sync; the macOS
`fullfsync` flag separately requests `F_FULLFSYNC` through its Unix VFS, including
checkpoints. This can increase disk latency and does not certify a device's
power-loss behavior. Read-only probes retain their existing non-mutating contract.
Native qualification remains recorded separately in the
[macOS ledger](../clients/desktop/MACOS.md).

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
explicitly. [Tools](TOOLS.md) owns exact Binding/Target identity;
[Model catalog](MODEL_CATALOG.md) owns the model execution projection and
connection identity. Descriptive and pricing observations need not redefine an
execution contract. None of these hashes attests that an external endpoint or
model deployment has retained the same backing incarnation.

Persist enough about the selected binding to detect an unavailable or changed
implementation on restart. Do not claim seamless recovery across arbitrary code
upgrades. A mutable file path, URL, or provider session handle is not an immutable
snapshot of its contents. Retain required input bytes or explicitly record the
limit on reconstruction; changing external data must not rewrite historical
evidence.

Accepted instructions and targets remain pinned. The explicit root continuation
described below may choose a compatible new binding through a new recorded
execution, preserving its predecessor. Native position transfers also retain
their exact declared targets. Neither operation rewrites accepted instructions
or silently substitutes an implementation inside an outstanding call.

The causal graph remains available for inspection and scheduling. Current
execution positions are projections of committed events. A parent changes when
a transition actually concerns it, such as receiving a child's result; a
child's internal progress alone does not require an ancestor-selection cascade.
Resource or supervision rules may still require changes to other executions.

### Automatic recovery of interrupted calls (2026-09-30)

Restoration reads accepted values, execution positions, native context, call
identities, consumed results, queued port input, emitted text and shared State
from the same journal. Host restores registered resources before scheduling
these executions. Existing children are reconnected; completed work is not
recreated. The durable boundary is an acknowledged commit, not volatile bytes
that never reached storage. Absolute deadlines and grants remain authoritative.

Control now records an optional Tool owner's recovery attempt before invoking
it. Exact target matching, shared call allowance, cancellation, original
arguments and result validation remain common machine rules. A hook may retrieve
an idempotency receipt or perform an adapter-proven safe operation. Lack of proof
is still unknown; a hash or a process crash cannot prove that a remote effect
did not happen. See the [Tool contract](TOOLS.md#recorded-events-and-outcomes).

Finite OpenRouter generation/classification and Anthropic generation use an
explicit `interrupted_inference` result. The native model routine proposes a
fresh inference from its recorded context and settings under the shared budget.
An accepted provider retry delay and failure count survive this recovery; a
restart cannot shorten `Retry-After` or replenish provider retries.
This is neither a fabricated provider error nor a continuation of the remote
stream. It can incur another charge. Previously published text stays in history;
only complete accepted model results can dispatch Tools. Future realtime or
provider-hosted action adapters must establish their own recovery guarantees.
Workspace reads, directory creation, native context inspection, development
build/prepare/inspect and receipt-deduplicated start also opt in. File mutation,
arbitrary commands, browser effects and installation membership do not acquire
automatic repetition merely because they are Tools.

`tests/crash-recovery.test.ts` kills a real backend with SIGKILL during nested
OpenRouter streaming against a controlled HTTP provider, then opens the same
SQLite with a new host. It checks the same machine/execution/call identities,
unchanged prepared inference body, exactly one earlier durable effect, retained
partial text, queued input, automatic completion and a further replay with no
new inference. Removing recovery from the binding wrapper makes this witness
fail. `tests/control-recovery.test.ts` covers interrupted recovery recording,
unknown results, binding changes, cancellation, deadlines, allowance and startup
resource readiness. These witnesses establish the mechanism, not a paid model
quality gate or a physical Windows power-loss test.
The nested work is a two-position chain under an allowance of its own; the
kill lands in its second position, and the reopened machine resumes that
position with the same allowance, its counters rebuilt from the recorded
`allowance` of the execution, retrying only the interrupted inference.

Existing schedules and reconstructible HTTP services keep their own recorded
restoration rules. Arbitrary native processes still require confirmed ownership
and application-managed durable data; this change does not snapshot their RAM,
reattach an uncertain old pipe, recreate browser tabs or restore inputs never
acknowledged by the machine. That host-resource recovery remains a separate gap.

The boundary follows established durable execution practice: durable control
flow and external effect idempotency/reconciliation are separate guarantees.
[Temporal activity execution](https://docs.temporal.io/tasks),
[Restate side-effect boundary](https://restate.dev/blog/why-we-built-restate).

Journal records are linked by SHA-256 hashes for integrity, as specified below.
These hashes do not replace the distinct identities of executions and calls.

Historical inspection reads recorded facts and results. Starting a new execution
from historical state requires a new execution identity and an explicit link to
its source state; it must not accidentally reuse identities for newly intended
external actions. Full branching and partial execution exports remain later work.

An explicitly reviewed conversation update may request `resetState: true` for a
binding that supports authored-source updates. This starts the successor with a
fresh native state while retaining the same public instance and its complete
History. It requires settled calls, consumed notifications and no pending input;
it never discards accepted messages or dispatches inference. The intent is part
of the review digest and the successor's `execution.started` receipt. A retry
joins that successor; a different reset intent refuses. The predecessor's state,
ports, calls and content remain unchanged. This is separate from machine Reset
and does not erase Usage, workspace files, settings or custody.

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
The native checkpoint references an immutable linked context trajectory and
data document. Ordinary steps hydrate its selected interval; explicit full
inspection may hydrate the whole trajectory. Context selection does not delete
recorded exchanges, compact the journal or bound all live projections. See
[Context](CONTEXT.md#retained-trajectory).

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

**Commits.** A Store record is canonical JSON `{commit, hash, values, blocks}`.
`hash` addresses the unchanged logical commit; `values` maps new logical
addresses to `{root, bytes}` descriptors; `blocks` carries only newly admitted
shared pages. The commit hash chain and content addresses carry integrity; a
record has no separate checksum. SQLite journal layout 3 keeps each commit's
envelope and its pages (body, size and links) in the same transaction, in
rowid tables. Opening reads envelopes and page links only; a page body is read
and verified against its address when a value needs it. A commit has exactly
these fields:

```text
version:   1
machineId: persistent machine identity
sequence:  monotonically increasing machine journal position
previous:  { $ref: previous commit address }, or null at origin
events:    accepted domain facts, including execution, State and content admission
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
An incomplete content closure is refused before storage append and leaves
History available. Control preserves that distinction: an invalid invocation
does not consume its start identity or stop unrelated work. A Tool returning
unretained references has no valid observed result; its existing unknown outcome
records validate_result diagnostics without repeating the external effect.

Owner reconciliation is a separate `call.reconciled` fact with a reason, never
a replacement Tool result. Control releases attempt accounting only after its
durable acknowledgement. When the original dispatch has no terminal result,
its `unknown` outcome and the owner decision share one commit. A lost
acknowledgement is recovered by ordinary replay. Accepted results and consumed
inboxes are not rewritten. See [Tools](TOOLS.md#recorded-events-and-outcomes).

**Asynchronous acceptance and reads.** `History.open(store, identity, options?)`
restores and validates history before returning it. Options select an optional
restoration bundle and its limits, admission capacity, and payload cache bytes.
Queued content admission owns its submitted bytes before joining the transaction
queue. Incremental bundle decoding owns every incomplete fragment after `write`
returns. This includes Node Buffer views: their `slice` method does not copy the
underlying storage. Capture retained byte views with `new Uint8Array(view)`;
synchronous full decoding needs no extra input copy once it owns parsed values.
Store scanning is an `AsyncIterable<string>`; `get(sequence, ref)`, initialize, append,
reset, and close return Promises. The boundary does not require SQLite or a local
thread. `Control.open` reconstructs execution projections asynchronously.
Current execution views remain synchronous; historical views, value reads,
port pages and buffered export return Promises. Streamed export is an async
iterator. Standalone build Memory remains synchronous.

**Execution queries.** `Executions` owns accepted execution projections and
disposable indexes for receipts, root membership, call order, target selection,
continuations and relevant commit positions. Control prepares local Execution
transitions and publishes them to this owner only after durable acknowledgement.
`History.at(sequence)` reads one immutable commit. `has(ref, before)` checks the
reference's accepted sequence, preserving temporal checks without a second set
of all value addresses during replay. Historical inspection reads only indexed
commits for the selected execution and still enforces their reference boundary.

`Machine.queries.list({rootId?, target?, roots?, active?, after?, limit?})` returns
`{items, cursor, more}`. It reads at most 128 candidate projections per page
(64 by default); filtered pages may be sparse. Root/target indexes retain accepted
order. An active query is a current observation: membership changes, so do not
retain its cursor across mutations. Current root order supports instance paging.
`request(id)` resolves a start receipt; `latest(id)` resolves the continuation tip.
`observe(root, {signal, wait?, after?, limit?})` returns bounded call evidence in
accepted call order; maximum wait is 30 seconds and maximum call page is 128.
It waits only for dispatched IO when no queued Tool needs its slot. Inspection
never drives, resumes or retries work. The aggregate `executions` property remains
available for explicit owner diagnostics/export verification; live launcher and
development inspection do not enumerate it.

`Machine.watch` is a transient synchronous wakeup, not event payload delivery.
The host re-reads accepted projections; a callback exception detaches that
observer and cannot reject an already acknowledged transition. Close/storage
failure terminates observations. This is separate from durable port messages.

Composition `History.load(root, allowance?)` bounds materialization by the common
bundle byte/value limits (64 MiB and 100,000 values by default). It validates the
same closure encoding while loading, without publishing partial content. These
query/materialization limits do not bound retained metadata or total projections;
see the measurements and limits in [the architecture view](ARCHITECTURE_VIEW.md#a6-query-and-materialization-costs--bounded-and-measured).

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

`History.retain(value)` admits one new immutable value referring to already
retained Content through that same transaction, validation and `content.added`
record. It does not materialize or reimport every transitive byte. This supports
linking bounded recording segments without copying an entire earlier recording.
Missing references reject the complete commit atomically; repeating an admitted
root is idempotent. Control, Machine and component Content access delegate to
this owner. There is no second content store or recording journal.

`History.export(root)` selects an existing content closure; omitting the root
selects the latest history tip. Generic graph operations and encoding now live
in `machine/memory/`; History adds ordered acceptance and physical persistence.
There is still one Store and no independently writable installation database.
Installation interpretation and binding are owned by
[Installations](../machine/installations.ts), as specified in [Bundles](BUNDLES.md).
An uncertain content append makes the same History unavailable to Control until
reopening, just as an uncertain execution append does.

History and standalone [Memory](../machine/memory/memory.ts) share value
preparation, the [page codec](../machine/memory/document.ts), and
[closure traversal](../machine/memory/closure.ts). Logical addresses continue
to identify exact caller JSON. Physical roots, byte lengths and page links are
derived indexes; a physical link never grants access to another logical value.
Text and collection pages share unchanged content across revisions. Preparing
a commit validates explicit content edges before IO; publication follows the
single storage acknowledgement. Logical commits remain version 1, SQLite journals
use layout 3, and portable bundles use version 2. Old physical formats (schema 1
and layout 2) require the explicit offline repacker; normal opening never
converts or resets them.

**Reading content on demand.** A full opening scans every commit envelope and
the links of its pages, never page bodies.

**Snapshots.** A machine opens from its latest snapshot and the commits after
it. A snapshot is a cache of folds, never a second record: one row per journal
holding each owner's section (History's index of values, pages, roots and commit
hashes, State's heads and Control's fold), each with its revision and fold id.
History's section keeps values and pages as sorted runs of fixed-width records
that it searches in place, like an LSM tree's sorted run: entries published
after the snapshot live in an in-memory table over it, and saving a snapshot
merges the two. Opening decodes only the entries a reader asks for. Snapshot
bytes cross the storage transport as raw frame attachments, not base64.
History's section is as of the earliest owner revision, so every owner's suffix
is resident. The row applies only while the commit before its revision still has
the hash it names; reset and erasure delete it. An owner discards a section whose
fold id or bytes it does not accept and makes History resident from its
generation for a full fold. Commits before the snapshot stay in storage: owners
and queries read them through `History.read` or `History.hydrate`, and export
hydrates History when its closure reaches them. Once the owners have folded,
commits leave memory, and an in-memory index of more than 4096 entries is
merged into sorted runs. Closing saves a snapshot when an owner opened without
its section (none yet, or a changed fold), or once the suffix outgrows
max(64, revision/32) commits, which bounds the snapshot bytes written per
commit; a failed save is logged and the next opening replays.
Ordinary values are then released. A cache miss asks the same Store for groups
of at most 32 indexed physical pages in their accepted record sequences. History
checks page encoding and addresses, bounded expanded bytes/entries/traversal,
then the reconstructed logical address and returns an immutable value. Missing or changed data
stops further admission. A failed append leaves accepted values inspectable
if storage can still supply them; unacknowledged values never enter the index.
Export requires available history so it cannot hide uncertain acceptance.

The [value cache](../machine/memory/cache.ts) defaults to 8 MiB of canonical
UTF-8 payloads split 75/25 between logical values and physical pages; each cache
holds at most 1,024 entries, evicting least recently read entries.
Larger individual values are returned without caching. The byte limit is not a
measurement of JavaScript heap overhead. `cacheBytes: 0` disables payload caching.
Concurrent reads of one address share a request; distinct pending reads use a
separate count allowance equal to admission capacity and a 64 MiB logical byte
allowance. Overflow rejects only
the new request. Closing joins reads already admitted. Reset joins old reads,
rejects new reads during replacement and clears the cache with the old index.
An export pinned to the replaced generation fails rather than mixing generations.

The term cache follows the established storage usage; SQLite describes
"database disk pages that SQLite will hold in memory at once" in its
[cache-size contract](https://www.sqlite.org/pragma.html#pragma_cache_size).
Berry's value cache is separate from SQLite's page cache. Neither is an
authoritative store, and no second persistent index or table was added.

Control checks temporal availability of input, state and argument references
through the index during replay. It reads outcomes and port content needed to
validate projections. Input/state are loaded when a step uses them; Tool
arguments load before dispatch admission, followed by another lifecycle and
limit check. Scoped installation loading materializes its composition closure
for the native loader. This is not a claim of bounded total machine memory:
commit metadata, graph edges, execution projections and hydrated outcomes remain
resident. Startup verification and replay still scale with history, a single
record can be large, and archive import still materializes its input.

Startup builds execution projections under exclusive ownership before returning
Control. Replay applies the same event, reference, port quota and duplicate-ID
checks, but appends retained port records and calls to private arrays with
per-port identity sets and call-position indexes. It freezes every completed projection before exposing the machine. This
avoids rebuilding the entire preceding message list for each recorded message.
Ordinary admissions still prepare independent immutable views and publish only
after durable acknowledgement. Validated immutable descendants can be shared;
caller-frozen objects cannot bypass JSON validation, copying or nesting limits.
No journal bytes, recovery effects, authority rules or persisted indexes change.
The isolated [startup stress scenario](../evals/scenarios/startup-stress.ts)
measures History opening, Control replay and reset separately.

Steps can retain explicit JSON document graphs through their captured content
scope. Proposed nodes commit atomically with the accepted transition; refused or
stale proposals publish nothing. Tools and public state descriptions receive a
read-only scope. The native owner expands its own state and model request graphs;
History still returns the exact addressed JSON value, without transparent
dereferencing or knowledge of model context. Canonical encoding reuses validated
immutable descendants and each record's already encoded values, preserving hash,
shape, edge and byte validation. The model-heavy witness is
`evals/scenarios/trajectory-stress.ts`.

**Export and restoration.** `Machine.export()` returns the common
[bundle](BUNDLES.md#implemented-memory-and-bundle-contract) rooted at the latest
commit. The previous links retain the entire current generation, including data
used only in earlier commits. Raw event IDs remain causal/semantic references;
the previous chain and commit value edges establish whole-history closure.
Partial-history and selected-execution export are not implemented.

`Machine.exportStream(root?, limits?)` pins the selected root and budget when
called and emits the same bytes incrementally. The rebuilt metadata index also
retains canonical value byte lengths. Full closure capacity is checked before
emitting a header, without loading every payload. Later commits do not enter
that prefix. `Machine.export(root?, limits?)` remains the bounded byte-array form.
Both default to the common 64 MiB / 100,000-value admission budget; an owner may
provide larger explicit limits for an archive. Restoration takes the same
explicit limits through `compose`'s `bundleLimits` option. These are resource
allowances, not a format change or an expanded grant to an agent.

For read-only analysis, `BundleStore` validates the same streamed bundle into a
private disk spool before exposing the ordinary Store contract to History.
This avoids a whole-bundle JSON string and retains the usual commit validation
and lazy value reads. It cannot append, reset, execute work or recover effects.
This path is separate from installing content or reopening a writable machine.

The CLI streams export through Node's `pipeline`, stages beside the destination,
and exclusively links the complete file into place. Cancellation, encoding or
IO failure leaves no destination from that attempt; existing destinations are
preserved. Host IO provides backpressure and yields between bounded groups of
encoded values. `--max-bytes` and `--max-values` apply only to export/restore;
restore checks the file size before reading it. A process kill can leave a
staging directory, and power-loss durability of an exported file is not established.

Restoration first validates bundle integrity and the complete commit chain in
isolated memory. `compose(..., bundle)` also reconstructs Control to validate
execution semantics before opening destination storage. `Store.initialize`
admits all records atomically to empty storage; SQLite uses one transaction.
The file adapter captures the submitted record list and each sequence/text pair
before waiting for its worker. Caller mutation cannot replace or truncate the
validated restoration while the storage owner opens.
Existing data is never overwritten. Identities, revision, generation, accepted
targets, deadlines, results and dispatch evidence survive. Restoration itself
does not reconcile or dispatch calls. The former machine owner must be stopped
before running the restored history; host code, credentials and resources are
rebound separately. This does not transfer ownership between running hosts or
make an independently runnable clone.

Validated immutable snapshots are shared between an imported closure and its
history projection. Hash, chain, temporal reference and event checks remain in
force; sharing only avoids serializing, parsing and copying the same owned
values again. Opening a database still validates its canonical record bytes.
The preflight restoration's objects are released before constructing the
destination projection; restoration is still an in-memory operation.

**File adapter.** The adapter uses Node's built-in `node:sqlite` and
`DatabaseSync`, with no additional npm dependency for storage.
[Node 24 API source](https://github.com/nodejs/node/blob/v24.21.0/doc/api/sqlite.md)
states: "All APIs exposed by this class execute synchronously."
The [FileStore](../adapters/stores/file.ts) therefore sends operations through
an explicitly owned [FileStorePool](../adapters/stores/pool.ts). Each physical
[Worker](../adapters/stores/worker.ts) owns independently locked
[SQLite connections](../adapters/stores/sqlite.ts), and rotates ready files
after each acknowledged operation. A shared HostPool injects this storage owner;
a standalone FileStore owns a private pool through the same implementation.
Node calls worker threads "threads that execute JavaScript in parallel."
[Worker threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html).
It isolates the synchronous database API; it does not wrap ordinary asynchronous
network IO or create a thread per agent or query.

Each connection admits at most 256 outstanding ordinary operations, including
while opening. Each worker's ordinary dispatch queue is also bounded at 256;
close can enter a full queue so capacity pressure cannot prevent release.
Each acknowledgement has a 30-second bound. A worker failure, unexpected exit
or lost acknowledgement terminates that worker and rejects its affected uses;
reopening resolves what actually committed. Other workers remain independent.
A store close drains calls accepted before close and releases only its original
connection. An uncertain close requires positive worker termination before the
file is considered released. The pool owns worker termination, not a borrower.

Startup reads pages of at most 128 records and approximately 1 MiB; one larger
record can occupy a page by itself. Point reads select the addressed physical
block through its indexed content reference and original sequence. Missing
blocks become `undefined`; stored JSON null remains the string `"null"`.
Paging bounds scan transfer duplication; the payload cache bounds retained
ordinary content. Neither bounds total metadata, projection memory or CPU replay.

The database has application ID `0x42455259`, user version 2, and strict
`commits` and `blocks` tables. Commit metadata and separately indexed physical
pages are accepted in the same transaction, under the original sequence check.
New files are created with mode 0600; existing file permissions are preserved.

The SQLite adapter uses `locking_mode=EXCLUSIVE`,
`journal_mode=WAL` and `synchronous=EXTRA` (FULL durability in WAL). One persistent
worker-owned connection handles append, reads and automatic checkpoints. The unchanged
acknowledgement follows the completed durable transaction. Exclusive mode is set
before WAL access, so no shared-memory index is needed. The lifetime `.lock`
database still fences writers and remains held across generation replacement.
Source qualification and actual deployed artifacts remain distinct. Shared
storage-worker implementation and its measured tradeoffs are recorded in
[the serverless audit](SERVERLESS_FOUNDATION_AUDIT_2026_10_14.md).

WAL is part of accepted storage, not a disposable cache. Preserve the database
and all SQLite companions together in a consistent filesystem snapshot; never
copy a live main file alone or manually remove WAL. Clean close and Reset use
SQLite to checkpoint and switch to DELETE while ownership is retained. Reset
publishes its existing intent only after that transition. Its original single-file
rename and boundary checks then apply to a complete old generation.

A strictly read-only update inspection refuses a database still marked WAL
before SQLite can create sidecars. Ordinary writable recovery followed by clean
close makes inspection possible again. Inspection never recovers or modifies the
original. This is independent of the logical schema and retained value hashes.
[SQLite WAL](https://www.sqlite.org/wal.html) and
[synchronization](https://www.sqlite.org/pragma.html#pragma_synchronous) document
the engine guarantees and filesystem assumptions.

On writable open, SQLite handles recovery and `quick_check` checks database structure.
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

[Demand-read witnesses](../tests/demand-storage.test.ts) check cache eviction,
immutable ownership, missing/corrupt cold content, shared and bounded reads,
joined close/reset, invalidated exports and reference-only input/state replay.
They delay argument reads while cancelling, expiring or closing execution and
verify that no Tool starts. A real SQLite reopen with caching disabled reproduces
identical closure bytes. Measured growth and remaining costs are recorded in
[Storage performance](STORAGE_PERFORMANCE.md#content-read-on-demand).

[Value-read witnesses](../tests/value-storage.test.ts) compare both adapters on
null, booleans, extreme numbers, escaped strings, arrays and nested objects.
They check missing values, reject path-like addresses and verify that a packed
closure returns only selected payloads across the worker before and after restart.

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


### Ordered execution observations (2026-09-29)

`machine.queries.events(id, {signal, after?, limit?})` reads accepted events in
journal order for exactly one execution. The cursor counts that execution's
commits; pages include complete commits, default to 64 and permit at most 128.
Unrelated commits are not loaded. Calls, output messages and completion retain
their accepted order, including after reopening. This reuses the existing
execution-to-commit index; no protocol journal or new persisted index exists.
The method is an owner read boundary, not an agent Tool or a grant expansion.
AG-UI maps only permitted public event families and excludes model payloads.


### Conversation reading windows (2026-10-06)

Client drafts and semantic reading anchors are keyed by machine identity and
the existing instance/view scope, independently of the current HTTP origin or
loopback port. Generation and retained-continuation checks still apply.
One-time adoption of earlier endpoint-scoped client preferences preserves the
original values and refuses conflicting drafts. It does not change History.

Executions maintains disposable indexes of accepted root-Port record positions,
original event times and input/continuation boundaries. Positions append within
one initial root's explicit continuation chain. They are neither a new conversation
identity nor model context. The original records and content addresses are unchanged.

Agents admits instance-scoped history observation; the HTTP projection supplies a
recent window or one around an explicit position. It snapshots compact current
execution status before asynchronous content reads, keeping the current Port cursor
aligned with the window's observed prefix. Input-receipt lookup spans the original
chain independently of the selected viewport. A missing item in a viewport proves
nothing about delivery. Reading cannot resume, replace or start an execution.

A default window includes up to 24 input/continuation boundaries, further limited
to 512 records and 4 MiB of content, with an indivisible original record allowed to
exceed the soft byte budget. An around-position window retains the anchor and
bounded neighboring content. Transport pages carry at most 128 records and a soft
1 MiB content budget, explicit start/end/total/cursor and continuation. Windows
that start within a turn report that partial boundary. Retained data is not deleted
when it leaves a client window. Execution/Port indexes remain resident and grow
with metadata; archive restoration is still outside this bounded-view guarantee.

The client stores an initial-instance-scoped message/position/offset bookmark with
its existing draft. FlatList virtualizes the current window. Historical navigation
pauses live accumulation, and Latest messages reads a fresh tail before resuming
observation. Existing Control cancellation and presentation freshness still apply.
See [the UX implementation record](CLIENT_UX_ARCHITECTURE.md#25-home-history-and-installation-research-before-implementation-2026-10-06)
for measurements and UI evidence; these mechanisms do not certify arbitrary history
sizes, device performance or assistive-technology acceptance.
