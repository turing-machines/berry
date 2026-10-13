# Data duplication and growth audit

Date: 2026-10-13. Status: **audit complete within the coverage below; confirmed
defects remain unfixed**. This is not a whole-platform correctness certification.

The machine does not copy its entire database on each operation. History has
one authoritative journal, State selects addressed values, and exact whole
values are deduplicated. However, several owners serialize evolving composite
values as complete snapshots. Their changing parent hashes prevent sharing the
unchanged contents. Three controlled paths show approximately quadratic retained
byte growth. A fourth path permits exponential expansion of a compact document
graph during reading.

## Baseline and evidence

- Main and isolated source baseline: `f6aea4bbe09e003bad0d49d3b224d4dd92f45371`.
- Audit worktree: `/home/costa-al/berry-data-duplication`, branch
  `audit/data-duplication-20261013`. No product implementation was changed.
- The inventory covers 1,216 source/configuration files across 13 active parent
  roots and identifies 257 storage/memory candidates. This is discovery coverage,
  not a claim to have inspected every line of those files.
- Main has 138 source differences from the isolated inventory, including ongoing
  harness, memory-reference, client and workload changes. They were not included
  in the controlled witnesses. Selected draft storage owners were read separately.
  This is the inventory-time count: concurrent main subsequently advanced to
  `832071b39c3f1f0ff72f75a337d2348b06650c00`. Its later commits and drafts are
  not retroactively covered by the isolated measurements.
- Cloud was inspected read-only at `d6695a9ea0bd7897983d593e551dec12a1f23b26`;
  no Cloud database, provider, production service or migration was exercised.
- The read-only predecessor export has 3,647 unique top-level values and
  13,359,086 archive bytes. It is the existing Reset task's `after-ready.bundle`,
  not a new live-profile capture. Its SHA-256 is recorded in the numerical report.
- Evidence directory: `artifacts/data-duplication-2026-10-13/` in the main checkout.
  `verified-growth.json` contains the final eight witnesses;
  `source-inventory.json` contains source identities and concurrent differences.
  Reports contain sizes and fingerprints, not original user payloads.

The maintained witness is
[scripts/data-duplication-audit.ts](../scripts/data-duplication-audit.ts):

```sh
node /home/costa-al/berry/scripts/workload.ts node scripts/data-duplication-audit.ts <new-report.json> [read-only-history.bundle]
```

All mutation witnesses use fresh MemoryStore instances and the actual History,
State, Control/UIHost, retained-index, document and file owners. Journal byte
counts are exact encoded records that Store receives; they exclude SQLite page
overhead. There is no paid inference, real machine Reset or user-state mutation.
The publication witness uses the public `machine.ui.publish` Tool with an
explicit output connection and the repository's HTML renderer; it does not bypass
Control or use a fake database deduplication implementation.

## Confirmed findings

### D1 — evolving UI documents are complete payloads, twice represented

Owner: [UIHost](../composition/ui-host.ts), particularly `#prepareDocument`, and
the ordinary Control argument-retention boundary. Relevant invariants: A01,
A03, A16 and A23; domain contracts: UI presentation, Content and History.

`#prepareDocument` encodes the complete structured document into one base64
string, then retains that string as a ContentResource. Control separately
retains the original Tool arguments. Publication/head State names themselves
do **not** duplicate the same publication value: they reference the same hash.
The expensive duplication is inside changed arguments and changed resource
strings. Renderer JS/CSS are disposable serving inputs, not new History blobs
for every mount.

For a fixed 256 KiB text document with one changing counter:

| Published versions | Journal bytes |
| ---: | ---: |
| 16 | 9,946,568 |
| 32 | 19,891,501 |
| 64 | 39,781,389 |

This workload is linear in revision count, with a large repeated-content
coefficient. For an HTML document that adds about 2 KiB on each revision:

| Published versions | Journal bytes |
| ---: | ---: |
| 32 | 2,851,758 |
| 64 | 10,619,022 |
| 128 | 40,906,540 |

The latter is approximately quadratic: each version includes the entire growing
prefix. It does not demonstrate exponential ordinary publication growth.
UI drafts are another direct State snapshot consumer; their live editing
frequency was not profiled in this audit.

Priority: P1 for accumulation under evolving documents. Correct the retained
representation at the UI/argument owners, preserving exact decoded authored
content and action revisions. Retain structured shared content; derive transport
JSON/base64 at the renderer boundary. Fixing only the publication envelope leaves
the argument copy. Do not remove historical revisions or rewrite accepted hashes.

### D2 — generic document objects still have a flat growing index

Owner: [memory/document.ts](../machine/memory/document.ts), `retainDocument`.
Relevant invariants: A01/A16; contracts: Content and History.

The existing document representation shares large leaves and splits arrays into
32-entry branches. Its object representation is one complete `object` array of
all key/entry pairs. Adding one key rewrites that growing array, even though each
large leaf is retained only once.

| Added entries, each about 2 KiB | Array document bytes | Object document bytes |
| ---: | ---: | ---: |
| 128 | 506,036 | 1,113,879 |
| 256 | 1,057,716 | 3,861,271 |
| 512 | 2,288,564 | 14,271,255 |

These are newly retained unique value bytes across all versions. Exact final
decoding was checked at each measurement. Reusing the existing document helper
alone therefore does not solve growth for JSON-render's keyed `elements` or
other growing maps. Array growth here is near linear at these sizes, not a proof
of constant-cost arbitrary insertions or an unlimited-scale bound.

Priority: P1. Shared object branches belong in the existing document owner,
with exact reconstruction, deterministic identities and retained predecessor
readers. No second document database or independent state manager is needed.

### D3 — retrieval snapshots rewrite the whole membership list

Owner: [retained-index/resource.ts](../components/retained-index/resource.ts),
`update`. Relevant invariants: A01/A16; contract: Recall.

Passages and vector records are already separate addressed content. However,
every changed snapshot stores the complete flat `entries` list again. Adding
one passage at a time produces:

| Passages | Journal bytes | Unique value bytes |
| ---: | ---: | ---: |
| 128 | 1,025,237 | 810,536 |
| 256 | 3,590,741 | 3,161,384 |
| 512 | 13,342,752 | 12,483,368 |

The unchanged-update negative control adds zero bytes. This is repeated list
metadata, not repeated embedding inference or wholesale vector duplication.
The current corpus is bounded at 1,024 passages, 8 MiB text and its vector-value
allowance. Consequently the quadratic fill phase has a ceiling; subsequent
changes to a fixed-size corpus are linear in number of changes with that full
list coefficient. Retained History still accumulates across changes.

Priority: P2 under the current finite corpus bounds. Share membership branches
under the existing State-selected snapshot. Preserve v2 source/vector records,
space compatibility, no-op behavior and CAS; do not re-embed unchanged text.

### D4 — compact document graphs have no expanded-output budget

Owner: [memory/document.ts](../machine/memory/document.ts), `readDocument`.
Relevant invariant: A16; contracts: Content, model request retention and History.

The reader detects cycles but expands every occurrence of a shared `concat`
child recursively. It has no separate expanded-entry/byte/work allowance. An
acyclic graph with two references to the previous branch at each depth gives:

| Branch depth | Retained nodes | Retained bytes | Expanded entries | Expanded JSON bytes |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 9 | 1,570 | 256 | 33,537 |
| 10 | 11 | 1,926 | 1,024 | 134,145 |
| 12 | 13 | 2,282 | 4,096 | 536,577 |

This confirms exponential **materialization relative to graph depth**, not
exponential disk growth during ordinary chat. No large destructive/OOM trial
was run. Admission still requires the relevant content and execution authority;
this audit does not claim an unauthenticated remote exploit.

Priority: P1. Account for materialized occurrences, bytes and traversal work at
the reader, before allocation, under its existing caller allowance. Graph-node
count and cycle detection are insufficient. The directory reader already has
the appropriate distinction: `DirectoryBudget` counts every materialized path,
including repeated references. Caching child reads alone does not limit the
expanded result.

## Other duplication and scaling observations

**Exact content deduplication works.** Writing the same 64 KiB State value 256
times retained one 65,547-byte value. Journal bytes still grew from 93,782 at 64
updates to 177,807 at 256: distinct accepted CAS transitions are legitimate facts.
They must not be merged by argument equality. The predecessor export contains
zero duplicate whole values.

**Files share chunks.** A repeated upload of the same synthetic file adds zero
bytes. Changing only its filename adds 991 journal bytes, including the manifest
and admission metadata; its content chunks are identical. The repeated-byte
fixture also shares its two identical 1 MiB chunks. This does not qualify shifted
byte-range deduplication, media transcoding or OS filesystem copies.

**Prepared schemas and source are still embedded in multiple records.** The
predecessor export contains one 25,703-byte definition five times across source,
bindings, imports and Tool descriptions, and repeated source/instruction blocks.
Current `native/compose.ts` and installation records still embed these kinds of
objects. This is a confirmed representation repetition with static current-path
evidence, not a new whole-preparation size benchmark. Historical subtree counts
overlap and cannot be summed into a claimed reclaimable total. Exact Target and
capture compatibility must survive any normalization (A06/A23/A31).

**The previous codeInterfaces defect is already repaired for new captures.**
The original user export intentionally retains its old accepted captures,
including the largest 390,740-byte catalog repeated twelve times. These bytes are
not proof that the new compiler still emits those copies. The previous Reset
qualification and the current predecessor tests cover that repair; this audit
does not reinterpret or rewrite those historical records.

**Resident memory is not capped by the content cache alone.** History has an
8 MiB/1,024-entry value cache; SQLite has one bounded 64 MiB parse window. History
commit metadata and Control's execution/call/message projections remain resident
with record count, including hydrated outcomes. Their growth is a separate
linear capacity issue. No heap-duration/maximum-scale qualification was run.

**Cloud retains per-operation wire requests.** Its ProviderJournal stores a body
under each original operation, separately from financial Ledger rows and machine
History. Distinct authority/evidence scopes justify these owners. Within Cloud,
growing full conversation bodies across different requests can still repeat
prefix bytes; the inspected schema has per-operation bounds, not cross-request
structural sharing. This is a static risk requiring a Cloud-local growth witness,
not a measured production duplication finding or permission to change invoices.

**Service and schedule updates retain whole bounded collections.** Both
`machine/services.ts:#save` and `machine/schedules.ts:#save` write an entire
`entries` array when one record changes. Unchanged configurations and other
records are therefore embedded again. Each collection is capped at 64 records;
this limits the collection-size coefficient but not the number of retained
updates. The finding is confirmed by source inspection in the audited baseline
and the later main drafts; no churn benchmark was run. Priority P2: share record
content under these existing owners, preserving atomic State selection, CAS and
restart evidence. A second services/schedules database is unnecessary.

**Exports, checkpoints and build captures intentionally make copies.** Explicit
checkpoints materialize finite History/workspace archives and combine them by
content identity, with several temporary representations in memory. Source
qualifications, distributions and backups are independent artifacts and consume
disk outside machine.sqlite. Current workload storage maintenance is separate
concurrent work; it was not run, modified or certified here. Nothing authorizes
deleting user History or original failure evidence as cache cleanup.

## Coverage ledger

The [platform alignment](PLATFORM_ALIGNMENT.md) matrix is covered here through
the requested data-duplication lens. E0 means source inspection, E1/E2 controlled
owner witnesses. Rows without a dynamic witness are not certified leak-free.

| Alignment area | Inspected owner/path | Result and limit |
| --- | --- | --- |
| Machine foundation | `machine/machine.ts`, `composition/compose.ts` | E0: facade delegates History/Control/State; no second accepted-state database found. |
| Control/Tools | `machine/control/{control,events,execution,executions}.ts` | E2 publication witness; outcomes referenced, arguments can contain full repeated composite values; resident projections remain. |
| History/Store | `machine/history/`, `adapters/stores/{file,sqlite,memory}.ts` | E2 exact-value sharing; one journal. Lock DB is exclusion, not copied History. Physical page/long-duration growth unmeasured. |
| Named State | `machine/history/state.ts` | E2 same payload stored once; changed composite snapshots require domain normalization. |
| Content/Memory | `machine/memory/{value,json,memory,retained,cache,document,bundle,closure}.ts` | E1/E2: D2/D4; finite cache and visited-node closures do not bound expansion. |
| Packages/manifests/build | `composition/{build,manifest}.ts`, `adapters/workspace/directory.ts` | E0: finite capture and content references; whole-file revision bytes can repeat. |
| Software preparation | `native/compose.ts`, `machine/installations.ts`, predecessor export | E0 plus predecessor tests: remaining embedded definitions; old catalog duplication preserved as history. |
| Component configuration | `composition/{assembly,configuration,components}.ts`, `machine/components.ts` | E0: State-selected configuration and derived catalogs; no independent machine config DB found. |
| Component activation | `machine/component.ts`, `composition/host.ts` | E0: scope-owned activation; not a heap/lifetime soak test. |
| Resources/catalogs | `composition/ui-catalogs.ts`, `components/mcp/resource.ts` | E0: addressed UI catalogs; MCP catalog byte bound/current connection owner. Captured definitions may repeat. |
| Devices | `components/audio/`, `machine/files.ts` | Storage path inspected; no new physical device or driver buffer qualification. |
| Models | `machine/models/request.ts`, `native/model.ts` | E1 shared array documents; object limitation D2; no live provider calls. |
| Context/language | `machine/context/{context,trajectory}.ts`, `native/model.ts` | E0/E1: linked exchanges and selected windows, not complete durable transcript copies per turn. Arbitrary keyed data remains D2. |
| Compositions/agents/apps | `native/compose.ts`, `machine/agents.ts` | E0: exact captures versus derived listings; authored application State can still store growing snapshots. |
| Allowance/accounting | `machine/usage.ts`, Cloud Ledger schema/source | E0: distinct dispatch/accounting records, not another model-result database; no financial effects. |
| Credentials/custody | `components/secrets/vault.ts` | E0: encrypted vault has separate custody role; not included in archive content analysis. No secret values read or changed. |
| Browser/workspace/sandbox | `adapters/workspace/`, `components/{computer,sandbox,container}/` | E0: files/process ownership separate; captures are copies by design, finite directory materialization budget. |
| Processes/services/schedules | `machine/{services,schedules}.ts`, computer ownership | E0: selected State/process receipts; no service-load or churn benchmark. |
| Ports/messages | `machine/ports/`, `machine/control/{events,executions}.ts` | E0/E2: per-message references and indexed chronology; forwarding records are distinct provenance. |
| Streams/media | `machine/files.ts`, `components/acp/transport.ts` | E2 file sharing; finite ACP turn/frame allowances. Physical streaming and provider internals excluded. |
| Mail/search/external data | `components/retained-index/resource.ts`, Cloud mail schemas | E2 D3; Cloud delivery evidence is separate authority, static only. |
| Server/HostChannel | `server/{http,files,channel}.ts`, UIHost serving | E0/E2: reads/serving reuse owners; network buffers not heap-profiled. |
| Presentation/UI | `machine/ui/surfaces.ts`, `composition/ui-host.ts` | E2 D1; publication/head names share a value, documents/arguments do not share changed prefixes. |
| Client/platform shell | `conversation.ts`, `platform/conversation-list.tsx`, `retained-work.tsx`, `ui-outbox.ts`, storage adapters | E0: bounded message windows, 48 inactive rows, per-surface outbox bound. Open views retain renderers; no total workspace RSS bound or new packaged journey. |
| Update/runtime delivery | `scripts/{build-cache,desktop-update}.ts`, `evals/snapshot.ts` | E0: deliberate artifact copies; no distribution replacement in this audit. |
| Reset/account affinity | `composition/{reset,checkpoint}.ts`, previous Reset evidence | E0 plus predecessor tests: retained closure dedup; whole checkpoint materialization has peak-memory cost. No live Reset. |
| Cloud/fleet/commercial | `cloud/src/{database,ledger,provider-journal}.ts`, migrations | E0 read-only at pinned revision; no Cloud DB measurement, fleet storage survey or remote acceptance. |
| Networking/external harness | committed ACP transport; main draft `components/acp/transcript.ts`, `machine/ports/transcript.ts` | E0: new draft chunks flush once and manifest publishes at finish, finite import bounds. Draft not qualified; upstream harness storage excluded. |
| Diagnostics | `utils/log.ts`, `adapters/log/{node,queue}.ts` | E0: metadata-only contract, 1 MiB queues, 8 MiB current log plus three rotations by default. No diagnostic copy of the entire database. |
| Evaluation/build tooling | `evals/{snapshot,qualification}.ts`, `evals/host/{storage,snapshot_cache}.py` | E0: source/build/evidence copies distinct; maintenance is concurrent and not executed. No assertion of zero artifact duplication. |

Protected `berry/` and its older Cloud submodule are classified as legacy,
read-only and outside the active implementation. Vendor dependencies, generated
bundles, external model/harness internals, OS caches and remote databases remain
explicit coverage exclusions. Authentication, billing correctness, physical IO
and all-platform lifecycle invariants are not requalified by this storage audit.

## Dependency-ordered correction gates

1. **Document reader bounds (D4):** fail compact expanding DAGs before allocation;
   retain ordinary predecessor reads, repeated legitimate values and exact bytes.
2. **Shared object structure (D2):** extend the existing document representation;
   require growth witnesses for append, replace, prepend/delete and keyed maps,
   plus deterministic round trips and old-reader compatibility. Preserve business
   objects containing `$ref` as data rather than inventing authority edges.
3. **UI retention (D1):** use the corrected representation for structured sources
   and captured arguments; derive wire encoding. Require current/predecessor
   publications, action/grant integrity, repeated identical publication, growing
   card/draft measurements and actual packaged client acceptance.
4. **Retrieval membership (D3):** share membership while preserving State CAS,
   original source/vector identities, space changes and no-op zero growth.
   Apply the same representation review to bounded service/schedule collections,
   with their own restart and concurrent-update acceptance cases.
5. **Remaining preparation and operational capacity:** normalize only proved
   redundant capture structure while keeping accepted Targets exact; separately
   qualify lazy historical projections, Cloud request storage and artifact
   retention with their owners. These are not blanket History deletion gates.

The common target is one authoritative fact plus referenced immutable structure,
not a universal prohibition on caches or copies. Each accepted operation and
historical version remains recoverable. A schema-size limit is not a substitute
for a total growth or expanded-output bound.

## Validation and delivery scope

The eight final controlled witnesses completed; the 38 selected existing tests
passed. Both typechecks and the architecture check (574 source files) passed
against the isolated audit source. The retained logs are the exact result
authority. No full test-suite
or desktop/WAN/production scalability pass is claimed.

Original failures remain recorded: initial direct-Surfaces fixture passed a full
publication instead of its narrow reference; clean-worktree UI artifacts and app
dependencies were initially missing; the first public publication fixture omitted
its required output connection; initial script typechecking found two typing
errors. The corrected final run is separate. `growth.json` is the earlier direct
owner probe, not the public publication byte measurement. Intermediate reports
are not replacements for `verified-growth.json`.

Only the audit script and this report are new. The UI prerequisite was rebuilt
through `ui:build` for controlled imports and left no tracked client changes.
No new desktop distribution was required or delivered by this audit. The previous
Reset release remains the last observed installed artifact; its current live
process identity was not re-observed here. Confirmed defects above are findings,
not shipped fixes.
