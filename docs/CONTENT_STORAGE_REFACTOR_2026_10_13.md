# Shared content storage refactor

Status: implementation integrated; rebuilt desktop installed and verified after restart
on 2026-10-14, with the regression limits below. Baseline `de09ee9b`, isolated branch
`refactor/content-storage-20261013`. Research checked 2026-10-13. The user
explicitly authorizes direct format replacement without compatibility readers.
This does not authorize deleting the original profile, History or credentials.

## Research and the decision

| Primary source | Observed mechanism | Application to Berry and its limit |
| --- | --- | --- |
| [Git objects](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects) | Content-addressed blobs, trees and commits separate payload from revision identity. | Share immutable content; keep intentional operations distinct even with identical arguments. A hash of one large blob alone does not share its changed versions. |
| [Git packfiles](https://git-scm.com/book/en/v2/Git-Internals-Packfiles) | Physical packing and delta compression reduce similar stored objects without changing logical object identities. | Logical content identity and physical representation need not be identical. Avoid an unbounded chain of previous versions on every read. |
| [Btrfs design](https://btrfs.readthedocs.io/en/stable/dev/dev-btrfs-design.html) | Shared extents and copy-on-write trees make snapshots share unchanged data and metadata. | A new root should reuse unchanged descendants. Berry still needs its own transactional admission; a filesystem analogy does not supply it. |
| [Windows ReFS block cloning](https://learn.microsoft.com/en-us/windows-server/storage/refs/block-cloning) | Cloning shares physical regions through metadata; later writes allocate private regions. | References replace copies. ReFS is an OS-specific optimization, not a required storage dependency for Berry. |
| [etcd data model](https://etcd.io/docs/v3.6/learning/data_model/) | MVCC revisions and an ordered key space separate modifications, historical observations and indexes; compaction removes old revisions. | Keep CAS and ordered facts. Dropping old revisions is a retention decision and cannot repair Berry's duplicate representation while preserving its History. |
| [Kubernetes API concepts](https://kubernetes.io/docs/reference/using-api/api-concepts/) | Resource versions, paginated collections and watches provide bounded observations of managed objects. | Views and cursors are derived projections, not another owner of accepted state. Kubernetes is not a general binary-content store. |
| [Kubernetes ConfigMaps](https://kubernetes.io/docs/concepts/configuration/configmap/) | ConfigMaps are limited to 1 MiB and direct larger data to other storage. | Separate configuration metadata from captured program/media content; do not label an entire captured closure as configuration. The exact Kubernetes cap is not a Berry requirement. |
| [Dolt Prolly trees](https://www.dolthub.com/docs/architecture/storage-engine/prolly-tree/) | Content-addressed pages with deterministic boundaries share structure across ordered-map versions, including insertions; page boundaries require size control. | Use bounded content-defined pages for maps, sequences and text. This is a design influence, not use of Dolt's engine or a claim of its performance guarantees. |
| [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) | Durable transactions depend on journaling, locking and the specified filesystem assumptions. | Keep one durable append and publish projections only after acknowledgment. Shared blocks must not become visible from a failed transaction. |
| [SQLite JSONB](https://www.sqlite.org/json1.html#the_jsonb_format) | JSONB avoids parsing but most operations remain O(N); it is not an indexed document lookup. | Physical pages use an indexed table in the same SQLite transaction, rather than repeated selection from one large JSON/JSONB record. |

The comparison supports a shared immutable content graph, versioned roots and
bounded projections. It does not support installing Kubernetes/etcd inside the
desktop, adding a second State database, or applying automatic deletion to user
History. Caches, indexes and backups have distinct roles and declared lifetimes;
they are not automatically conflicting sources of truth.

The common storage owner will encode changed values into bounded shared pages.
Collections and text both need sharing: a flat list of references still has
quadratic metadata growth, and fixed-offset pages lose sharing after insertion.
The codec must cover every ordinary History/State/Control retention path, not
depend on each feature remembering an optimization helper.

Small data remains compact. Large values form a tree, not a linear chain of
deltas. Text leaves have a hard 4 KiB limit and content-defined boundaries.
Object boundaries depend on ordered keys; sequence boundaries depend on entries.
Indexes are paged as well. SHA-256 continues to identify immutable content;
changing storage must not merge distinct accepted operations or grant authority.

JSON/business data and storage-node syntax remain distinct. A document with
keys such as `parts`, `text`, `kind`, or `$ref` must round-trip exactly. An encoded
string that resembles a reference is still text. Existing explicit content
references retain their semantic closure; physical chunk edges do not grant
access to unrelated logical values.

Readers enforce total expanded bytes, materialized entries, traversal work,
depth and cancellation at their actual caller boundary. Counting unique graph
nodes is insufficient when a small acyclic graph names one child many times.
An encoding that cannot be read within its declared allowance must be refused
before durable acknowledgment. Bounds apply to malformed input as well as
ordinary writer output.

## Authorized implementation gates

1. Replace the flat object/document representation and unbounded expansion.
   Remove the old node reader. Prove exact reconstruction, deterministic roots,
   large maps/arrays/text, prefix/middle/suffix edits and malicious DAG refusal.
2. Move structural sharing into the common retention and archive paths. Remove
   domain-specific duplication of the same storage law. Verify all Store
   adapters, atomic failure/uncertain acknowledgment, reset, export/import,
   point reads and bounded startup without loading every historical payload.
3. Retain UI source once and derive transport encoding at presentation. Preserve
   authored actions, explicit permission checks and historical publication
   identity. Measure public Control/UIHost calls, not only a codec microbenchmark.
4. Apply the common representation to retrieval membership, services/schedules,
   prepared schemas/source and model context. Verify domain CAS, no-op updates,
   original source/vector identity and no repeated inference or external effects.
5. Close the audit's remaining storage boundaries: resident projections, Cloud
   request retention and export/checkpoint copies. Distinguish necessary evidence
   from redundant payloads and qualify the implemented limits at their owners.
6. Remove superseded producers, formats, readers, tests and documentation. Preserve
   original evidence separately. A live-profile transition must preserve exact
   user content and custody; no silent Reset or format fallback may hide failure.
7. Qualify the final integrated sources: both typechecks, architecture, selected
   behavior tests, growth/fault witnesses and actual packaged journeys. This
   foundation refactor also requires a named full-platform regression because
   every persisted value and restoration path is affected. Use the existing
   qualifier's full mode after the selected journeys, without repeating files.
8. Merge the worktree, combine intervening delivered fixes, rebuild the actual
   final desktop, install through the current canonical delivery owner, then
   verify source/build/installed/running identities and preserved user data.

## Evidence obligations

Keep the original [audit](DATA_STORAGE_AUDIT_2026_10_13.md) measurements as failing
controls. Do not change them into passing results. Repeat those same public
workloads against the new source and additionally measure prepend, deletion and
middle edits, high-entropy content, many distinct keys, large references and
repeated reads. Report bytes on disk separately from encoded payload bytes,
CPU/allocation time, cold reopen time and peak memory.

Passing a bounded synthetic workload does not prove zero duplication, constant
cost for arbitrary edits, infinite retention capacity, paid model quality or WAN
behavior. The final completion ledger must identify evidence for each gate and
leave any missing gate incomplete. This design note is not qualification.

## Implementation observations (not final qualification)

History, standalone Memory, bundle export/import and the disk-backed BundleStore
now share the same paged representation. Ordinary model state, requests and
context no longer opt into a second document codec. UI retains its original
document and derives base64 for transport. Logical SHA-256 identities and original
commits remain exact; physical framing changes directly without an old-format
runtime reader. Repacked predecessor test inputs preserve every original logical
value, and their original archive files remain separate evidence.

SQLite schema 2 separates commit metadata from indexed physical pages; both are
admitted in one transaction. Payloads are absent from the metadata table. The old
large JSONB parse cache is removed. The `Store` record envelope is reconstructed
for sequential verification; individual reads select a page by its primary key.
Bundles use version 2. Small unique archives can grow because descriptors and
page hashes have a fixed cost; the aim is bounded sharing across revisions, not
a claim that every object compresses.

Original comparable growth workloads, candidate `growth-2.json`:

| Workload | Original bytes | Candidate bytes |
| --- | ---: | ---: |
| 64 fixed 256-KiB HTML revisions | 39,781,389 | 809,210 |
| 128 growing HTML revisions | 40,906,540 | 2,178,088 |
| 512 retained-index members | 13,342,752 | 2,686,456 |
| 512 object members, document codec | 14,271,255 | 3,346,308 |

The normalized SQLite profile retains 256 revisions of a 64-KiB high-entropy
string in a 421,888-byte database and 410,811-byte archive. The bounded async
reader fetches at most 32 indexed pages per request. For an exact 2,097,289-byte
high-entropy file, `profile-6.json` records 2,052 pages in 66 worker requests and
105.57 ms cold reading, versus 2,052 individual requests and 278.7 ms before
batching. A warm range causes zero page reads. These are individual local
observations, not latency guarantees. Reset measured 41 ms in that same run.

Import now transfers already admitted descriptors/pages directly. Re-import adds
no records; startup/import does not construct an array of every expanded historic
snapshot. The original HTTP-port and live-script diagnostics read logical values
through History instead of assuming SQLite metadata embeds raw values.
Service status churn retains 32 original configurations and exactly 32 starts/closes
in 303,159 journal bytes, with zero additional bytes/effects for an exact repeat.

Focused evidence includes 74 domain checks before normalization, 51 normalized
storage/restoration checks, 16 indexed-page/rollback checks, 32 batching/cancellation
checks, 20 predecessor-fixture checks, 33 direct-import checks and seven import/HTTP
boundary checks. These overlapping counts are not a distinct full-suite total.
Root typecheck passes after the final import/boundary changes; architecture checks
578 files without cycles. Original failures remain: one native Node SIGSEGV,
obsolete test/format fixtures, one leaked failing test worker explicitly stopped,
and the baseline compaction authority expectation. Current main has already
corrected that fixture to its granted-tools contract; integration must preserve it.
An attempted `npm run typecheck` failed because that root script does not exist;
the guarded canonical TypeScript command then passed. No failed attempt is a pass.

Cloud's separate isolated branch replaces full provider wire bodies with shared
binary pages under the existing ProviderJournal transaction and enrollment scope.
Its one-time forward migration validates original wire digests and removes the
old payload columns; no fallback reader is introduced. Its scoped branch passes
the full Cloud check: 518 passed, three skipped. This does not certify later
main integration or a remote rollout. A 64-version growing request/observation
workload retains 361,908 bytes instead of 17,039,360; prefix/middle/suffix edits
retain 243,876 bytes instead of 8,389,174.

Control's resident execution projection now contains outcome references, not
every historical response body. Explicit detail/observation reads materialize
the requested results; Tool and public API outcomes remain ordinary values.
The reference is an ordinary content edge, so continuation closure retains its
original authority. The 64-result witness retains 8,519,680 logical result bytes
with a 26,277-byte execution index, survives reopening and performs exactly
64 effects and deliveries. The changed saved-call representation participates
in the native/code implementation identity. No removed compiler is restored.

`scripts/repack-history.ts` is an explicit offline physical conversion. It opens
schema 1 read-only under the source's writer exclusion, validates original
addresses and commits, constructs a separate schema-2 file, then verifies every
logical value through the new reader before atomic publication to an absent
output. It refuses corrupt input, a live writer, an existing output and pending
Reset. It never installs or replaces the source. Original logical data remains
unchanged; this is not a semantic migration of old native programs or UI formats.
Both original agent-manifest fixtures remain; their packed counterparts record
source digests and retain exact logical roots.

The last consumer fixes pass 24/25, followed by a 62/62 check including the
remaining audio assertion, ACP cancellation/continuation, resident outcomes and
offline conversion. The original 182/189 and 24/25 failures remain evidence;
the obsolete raw-outcome assertions were changed to explicit detail reads.
Root and client typechecks and the 578-file architecture check have passed at
their recorded sources. Final combined qualification remains necessary.

The storage implementation is integrated into main, including Cloud's forward
migration. Final selected regression found an external Endpoint returning the
resident outcome reference instead of the materialized result; the common
Endpoint now resolves that value. Process services, HTTP, generation recovery and
ASR witnesses cover that boundary. Async storage also exposed fixtures that
assumed a single synchronous pump; they now wait for the observable acceptance.
A corruption fixture now actually corrupts an admitted physical page.

The Windows filesystem witness verifies conversion, exact original logical
content, atomic replacement, an unchanged original backup and writer exclusion
across the rename. Its original missing-cache and closed-lifetime-pipe attempts
remain failures; the corrected maintained witness uses the canonical cache owner,
lease and Windows Job. No host stability repair is claimed.

The user allowed discarding incompatible old execution state. New work and Usage
appeared in the installed profile during this task. Delivery therefore uses the
existing reviewed continuation owner with explicit `resetState: true`: fresh
working state, same public instance and complete unchanged prior History. It does
not call machine Reset, rewrite old records, or install a legacy native reader.
Unit witnesses cover exact retained ports/calls/state, review mismatch refusal,
acknowledgement retry, restart, unchanged permissions and no inference at update.
The packaged witness additionally checks the old feed after reload and a fresh
model context on the next controlled input.

## Final qualification and delivery

Storage implementation is in main through `dda83c67`. The delivery branch combines
it with the exact intervening `f9c95fcb` website, MCP, native-session and UI inputs;
unfinished concurrent main drafts were not substituted for that delivered lineage.
Final application source `00f2d5fe`, capture
`38bb14cbdae8dabdab21ad8aea412392808326a275c55f0b8338176378224232`, built desktop
`3781b07cc69cf5c8d95b1c50233cadf847a2bbe46a5301b153021fa321e17712`.
That same artifact is installed in `C:\Berry` and verified running after a second
start (desktop 9664, runtime 25440). Forty-five manifest entries change and none
are removed. All six runtime files from the intervening website repair remain
identical. The second installation check changes zero files.

Both typechecks, the 589-file architecture check and 429 selected delivery tests
pass. All eleven actual Windows scenarios pass across retained cohorts on this
same application: fresh-state continuation, both Reset journeys, logging,
permissions, streaming UI, feed geometry, attachments, generated UI actions,
navigation and MCP connections. A fixture-only follow-up, `4327d763`, bounds CDP
wheel acknowledgement and records progress; it changes no packaged application
input. Its capture is `dcd6729318624cb59eb4ce0b4ba966fa81414f8a5b5a53bde0da831151796732`.
The original stream fixture failure and interrupted wheel journey remain failures.
The observed 16-pixel feed restoration drift was corrected by measuring the
existing reading anchor after the virtual list commits its geometry. The browser
and packaged witnesses check every restoration frame and precision wheel movement.

Main's selected cohort has 431 passes. Its full complement has 2,089 passes,
twelve skips and two native process crashes; both failed files subsequently pass
unchanged in an eleven-test focused cohort. The delivery complement has 2,033
passes, twelve skips and nineteen failures. All fifteen repeated assertion
failures reproduce on the exact installed predecessor; the original MCP timer
failure passes unchanged in the focused cohort. Native crashes remain unresolved.
Cloud's storage cohort has 518 passes and three skips; its implementation is in
Cloud main `00a10fc`, without a remote rollout. These results are not a clean
full-suite or native stability claim. See [regression evidence](../artifacts/content-storage-2026-10-13/regression.json).

The canonical installer converted the actual profile under writer exclusion,
verified every original value and commit, and retained its immutable original
database backup. All 4,114 original values, 596 commits, the exact History prefix,
six original preparations and the three original instance identities remain.
Five reviewed preparation selections retain the exact original packages,
connections, metadata and 114/106/29/14/14 grants. Fresh working states continue
Assistant, Builder and Video Studio at executions 28734/28735/28736, without
reinterpreting old states. They remain available after restart. History advances
from 28718 to 28740 within generation 28122; 4,173 values and eleven preparations
remain. Configuration differs only in those five reviewed preparation identities
and their exact selection versions. Usage, secret observations and all eight
custody/workspace files are unchanged. No machine Reset or paid production call
was made. Initial unavailable bindings and original failed segments remain History.

The actual small profile is not a compression benchmark: its mostly unique
content occupies 10,563,584 bytes before conversion, 10,747,904 immediately after,
and 10,981,376 after the reviewed continuations. Page descriptors and indexes
have fixed overhead. The growth workloads above demonstrate sharing across
revisions; they do not imply every existing database becomes smaller.
Full controlled Reset UI measurements remain 7,365/7,319 ms, including capture
and polling, while database replacement itself is about 53 ms. Actual installed
cold launch takes about fourteen seconds, with roughly ten seconds in the
History/assembly phase. This delivery does not claim all startup latency is solved.

The installed client logs its own artifact and successful renderer connection.
Its stale saved CDP port refuses inspection; no installed screenshot is claimed.
The actual packaged journeys retain their screenshots and geometry. Original
observer, fixture, qualification and startup-connection failures remain evidence.
All 232 originally recorded concurrent source files remain; 227 retain their
exact bytes and five continued to receive peer edits outside this capture.

The completion record distinguishes source, build, installation and running
identities: [verified.json](../artifacts/content-storage-2026-10-13/verified.json),
[preservation.json](../artifacts/content-storage-2026-10-13/preservation.json),
[attempts.json](../artifacts/content-storage-2026-10-13/attempts.json).
