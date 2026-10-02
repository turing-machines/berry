# Retained trajectory and storage audit

Date: 2026-10-02. This follows the [startup audit](startup-stress.md). The first
port-only repair did not address the repeated model context and request payloads.

## Root cause

The inspected test machine contained 2,791 commits in a 908 MB SQLite file.
Its 534 step-state values occupied approximately 692 MB: 579 MB of context and
109 MB of composition data. Prepared requests occupied another 206 MB, while
501 actual call outcomes occupied approximately 4 MB. These categories describe
logical encoded values and are not all independent physical allocations.
The problem was repeated full values at the platform boundary, not an unusually
large amount of new user evidence. Private history remains outside the repository.

The former implementation's head/base interval was the useful precedent:
retain completed events, then assemble the selected trajectory. Its implicit
ancestor head propagation and call collapsing were not adopted. Control still
owns admission, identities, effects and recovery; the native implementation owns
model context and exact prepared requests.

## Implemented representation

Native state contains references to shared data and a trajectory. Each completed
exchange has an immutable predecessor and an exact document. The interval
`(base, head]` is the ordinary working context. Automatic compaction advances
base and retains its summary, source trajectory and summarizer calls. Full
inspection can reopen original exchanges. Pending asynchronous receipts survive
the boundary; portable replay leaves original opaque continuations intact.

Prepared adapter JSON uses the same addressed document mechanism. Object members,
large values and fixed-width array branches share unchanged content. Retrying an
accepted request expands the recorded document rather than preparing it again.
The source history is never replaced by a summary. The old full-context native
state reader is removed, without a compatibility fallback or automatic migration.

Control supplies a captured content scope and commits proposed nodes atomically
with the Step. Tools receive only a reader. History continues returning exact
addressed JSON, without model-specific interpretation. Startup uses private call
indexes, bounded read-ahead and one canonical encoding per retained value.
Owned parsed JSON is frozen directly; arbitrary caller objects still cross the
strict snapshot boundary. Canonical ordering, hashes, reference availability,
depth limits and outcome validation remain enforced.

Reset checks the origin and tail under exclusive storage ownership, then clears
the owned workspace and atomically creates the next generation. It does not
hydrate values about to be discarded. SQLite securely deletes ordinary rows and
vacuum releases pages. Wrong identity refuses cleanup; a lost acknowledgement
cannot clear work from the newer generation.

## Witnesses and limits

`trajectory-stress.ts` uses 10,003 or 100,003 commits, corresponding to 2,000 or
20,000 completed model exchanges. Each exchange adds unique evidence and an exact
OpenRouter-prepared request. Eight turns remain selected. A separate seeding
process exits before startup is timed. Verification checks the full trajectory,
the last exact request, no redispatch, machine identity and reset generation.
The complete pre-reset History is retained. These local measurements use ordinary
filesystem caches and do not establish cold-disk latency or live append throughput.

The controlled automatic-compaction test runs 64 real Tool effects through the
default runtime policy, crosses repeated base changes, reopens serialized History and checks
that every original exchange remains available and no effect repeats. Separate
witnesses cover accepted partial summaries, exact retries, cancellation, late
receipts and selecting an earlier base. They establish mechanics, not semantic
summary quality or arbitrary agent quality.

Final contract trials passed the unchanged 30-second startup/reset ceilings:

| Trial | Commits / exchanges | SQLite | History open | Control replay | Selected window | Full reset |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `/tmp/berry-eval-5oKZ8B` | 10,003 / 2,000 | 40.39 MB | 0.87 s | 0.22 s | 5.22 ms | 0.26 s |
| `/tmp/berry-eval-p3BkZA` | 100,003 / 20,000 | 409.58 MB | 18.33 s | 1.89 s | 4.74 ms | 4.60 s |

The 100K fixture's independently counted prepared requests total 824.50 MB before
sharing; the SQLite figure includes all journal metadata, outcomes, original
exchanges and shared request documents. This is a synthetic workload, not a
compression ratio for the user's private database. Full `npm run check` passed
1,029 tests, both TypeScript projects and the architecture check.

Failed experiments are retained rather than regraded against relaxed ceilings:

| Trial | Finding |
| --- | --- |
| `/tmp/berry-eval-SnLbHw` | Correct 10K restoration; initial storage ceiling missed by 33 KB. The final scenario declares 24 KiB per exchange plus 1 MB. |
| `/tmp/berry-eval-frnhIk` | 100K exposed quadratic call replay: 78.58 s; reset reread the full journal: 39.43 s. |
| `/tmp/berry-eval-AbXSQ2` | Call indexing reduced replay to 8.47 s and bounded erase reduced reset to 6.42 s; startup still exceeded 30 s. |
| `/tmp/berry-eval-SigqLf` | Separate seeding still measured 46.16 s total opening, proving the remaining codec/read costs were real; reset took 2.77 s. |

The legacy `berry/` implementation, its runtime state and nested repository
data remain at their original path. The user requires explicit permission for
any modification, move or deletion of that separate reference tree.
This refactor does not establish bounded total RAM: commit metadata, graph edges,
execution projections and hydrated outcomes remain resident. Explicit full
inspection and archive import still materialize their requested evidence.

## Packaged Windows witness

Full build identity:
`e7257ab9d20b261f28023dda128db437c3be60ff6cf1197237cd8240e46d8abd`.
All 332 packaged project source files matched the checked worktree. Both trials
used the same manifest-pinned distribution, isolated profiles and controlled
credentials, with no inference. The complete canonical fixtures were restored
before timing startup; archive import is outside the measured interval.

| Trial | Requested records | Start to ready | Settings reset to ready |
| --- | ---: | ---: | ---: |
| `/tmp/berry-eval-xIXk7j` | 10,000 | 2.98 s | 1.53 s |
| `/tmp/berry-eval-OZFtkO` | 100,000 | 18.41 s | 6.79 s |

Reset retained machine identity, advanced the generation, removed the owned
workspace witness and restored an editable composer with an enabled Send button
for an unsent draft. Pre-reset and post-reset histories, native screenshots and
desktop diagnostics are retained by the shared evaluator. This establishes the
native startup/reset path for these histories, not generated-agent task quality.
