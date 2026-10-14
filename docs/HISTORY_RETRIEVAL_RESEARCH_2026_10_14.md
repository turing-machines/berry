# Automatic history retrieval: research and measured design decisions

Research date: 2026-10-14. Scope: automatic memory across ordinary Berry and
native-harness conversations, its retrieval architecture and its evaluation.
This is a design review and an isolated engine experiment, not a production
qualification. The ongoing production work remains unfinished.

## Decision

Keep original History as the durable evidence owner. Build automatic, incremental,
replaceable search projections over it. Evaluate lexical retrieval, the existing
embedding capability, and their combination with the same evidence budget and
reader. Preserve source identity, dates, actor, current access and original spans.
Keep derived facts and relationships optional until an ablation demonstrates
their value on independent tasks.

The immediate measured defect is repeated physical reading of the whole projection
on every query. A fast search implementation does not require a new semantic file
system, project hierarchy, graph database, or externally managed search service.
SQLite FTS5 is already available locally and remains a persistent lexical
candidate. The measured first implementation uses a bounded parsed-row cache,
which removes repeated IO while preserving current permitted-corpus statistics.
Any FTS integration must preserve Berry's authority and cursor contracts;
the engine experiment below does not establish those properties.

## What the benchmarks actually test

| Primary benchmark | Evidence and scope | Relevance to Berry |
| --- | --- | --- |
| [LongMemEval, ICLR 2025](https://arxiv.org/html/2410.10813v2) | 500 questions; extraction, multi-session reasoning, updates, time and abstention. Separate retrieval Recall@k/nDCG@k and answer grading; Small and Medium histories. | First independent conversational retrieval/answer baseline. Use full haystacks, not the oracle evidence-only variant. |
| [LoCoMo, ACL 2024](https://snap-research.github.io/locomo/) | Long personal conversations, human verification/editing, temporal events and several QA categories. | Useful supplementary personal-memory test. Pin the exact subset: published experiments use different releases and conversation counts. |
| [MemoryAgentBench](https://arxiv.org/html/2507.05257v1) | Incremental multi-turn ingestion; accurate retrieval, test-time learning, long-range understanding and conflict resolution. | A completed one-time import is insufficient. Test updates and changed information throughout use. |
| [MemoryArena](https://memoryarena.github.io/) | Interdependent sessions in web navigation, constrained planning, progressive search and formal reasoning. Authors find that strong conversational QA does not establish successful memory use in tasks. | Test a later task that implicitly needs earlier feedback and constraints. |
| [Mem2ActBench, ACL 2026](https://aclanthology.org/2026.acl-long.370/) | 400 tool-use tasks derived from 2,029 sessions; tests tool selection and parameter grounding from past interactions. | Directly relevant to Home choosing an agent, source or task parameters without making the user repeat context. |
| [LongMemEval-V2, 2026](https://xiaowu0162.github.io/longmemeval-v2/) | 451 questions over long multimodal web-agent trajectories; static state, dynamic changes, workflows, environment gotchas and premise awareness. Length-bounded Insert/Query/Reader evaluation includes latency. | Better coverage of agent experience than personal-fact QA alone. Start with a defined subset; the full corpus is substantially larger than this task's 10,000 notes. |
| [RUMBA, 2026](https://arxiv.org/html/2607.21447v1) | Timestamped Russian/English personal dialogues and questions, separating temporal and cross-session demands. | English synthetic results cannot establish Russian conversational quality. A language-specific external evaluation is required for that claim. |
| [MemSecBench, 2026](https://arxiv.org/abs/2607.27080) | 310 task-grounded cases; follows malicious memory through writing, later execution and selective repair. | Retest injection across restart and retrieval, including actual downstream tool decisions. A safe final sentence alone is insufficient. |

The [official LongMemEval repository](https://github.com/xiaowu0162/LongMemEval)
announces a September 2025 cleanup of interfering sessions. Record a dataset
revision and hash. An oracle file is useful to isolate reader mistakes, but is
not an end-to-end retrieval benchmark. Do not silently drop abstention cases.

## What implementations and matched experiments support

**Raw evidence remains useful alongside extracted memory.**
[Redis AI Research](https://redis.github.io/redis-ai-research-public/longmemeval-agent-memory/)
reports 86.1% task-averaged LongMemEval Small accuracy for raw hybrid retrieval
plus extracted facts, versus 71.2% for extracted facts alone, using its GPT-4o
answer/judge setup. Its raw path combines dense and BM25 signals and expands
neighboring chunks. Those numbers support keeping originals searchable; they do
not prove that every component is independently necessary. The page explicitly
distinguishes measured competitors from published-only reference results.

**Graphs have benefits and costs, rather than universal superiority.**
The [Mem0 paper](https://arxiv.org/html/2504.19413v1), Table 2, reports LoCoMo
judge scores of 66.88% for Mem0 and 68.44% for its graph variant, with search p95
of 0.200 and 0.657 seconds respectively. Table 1 shows the graph variant losing
some single-hop and multi-hop accuracy while improving temporal accuracy. Its
evaluation excludes adversarial/unanswerable questions. These are vendor-authored
results within one setup, not proof of production readiness or abstention safety.

**Time and provenance are useful independently of adopting a graph.**
[Zep/Graphiti's paper](https://arxiv.org/html/2501.13956v1) separates original
episodes, extracted entities/facts and communities. It distinguishes event
validity from ingestion time and retains links to original episodes. Berry can
preserve those temporal and evidence distinctions using its current owners.
An old event imported today must not become today's commitment.

**Rich memory systems provide useful treatments for later ablations.**
[Hindsight](https://arxiv.org/html/2512.12818v1) combines retention, recall and
reflection with semantic, lexical, graph and temporal retrieval. Its Table 3
reports 83.6% LongMemEval Small accuracy with an OSS-20B configuration versus
39.0% for its same-base-model full-context baseline. The paper identifies other
systems' numbers as reported references. This supports testing memory against
full context; it does not isolate a graph's causal contribution or establish a
cross-vendor ranking with equal models and budgets.

**A simple RAG baseline must remain in the comparison.**
The [RUMBA authors' released results](https://github.com/ai-forever/RUMBA) report
Russian scores of 0.689 for simple RAG, 0.668 for memOS, 0.532 for Mem0 and 0.427
for their open-source Graphiti setup. These configurations are not interchangeable
products. Russian and English use different embedding and judge models, so their
scores must not be used to measure a pure language effect. The result is enough
to reject the assumption that adding more memory architecture necessarily helps.

**Compare context budgets, representations and readers, not slogans.**
[Beyond Memory Leaderboards](https://arxiv.org/html/2607.16848v1), a 2026 preprint
on scientific rather than personal memory, shows a Graphiti advantage disappearing
under a controlled context budget. On its PTr corpus, adding lexical retrieval
to dense retrieval made three evaluated hybrids effectively tied. The study has
authors' own system among the contenders. Its value here is the reproducible
method: matched context budgets, audited rubrics and calibrated judges.

**Context recovery is a retrieval treatment worth measuring.**
[Anthropic's Contextual Retrieval study](https://www.anthropic.com/engineering/contextual-retrieval)
reports a top-20 retrieval failure reduction from 5.7% to 1.9% when combining
contextual embeddings, contextual BM25 and reranking. This is a vendor experiment
over document datasets, not a Berry forecast. Test generic metadata/context
augmentation first; do not automatically pay for LLM rewriting of every note.

**Background ingestion is an established interface choice.**
[LangGraph's memory documentation](https://docs.langchain.com/oss/python/concepts/memory)
separates thread state from longer-lived namespaced documents and describes
background memory formation. It also identifies the visibility-lag tradeoff.
For Berry, background indexing needs an observable checkpoint, lag and failure
state. It must not rely on the user or Home remembering to publish every record.

## Local experiment: 10,000 records

Maintained entrypoint:

```sh
npm run eval -- run evals/scenarios/history-search-research.ts --output /absolute/new-directory
```

Original experiment: `/tmp/berry-eval-W3NQtQ`; durable copy:
`artifacts/history-production-20261014/search-engine-1/` in this worktree.
The copied manifests retain their original paths; this is retained research
evidence, not a relocated resumable qualification.
The result is sealed in `trials/001/evidence/index.json`, hash
`67132c57f1b5b21888ffa01cb2723787e2532476aae95edb17c199b5fd28dfda`.

Dataset `life-history-10000-v2`: 10,000 records, 100 conversations, 105 questions;
SHA-256 `164af549235e835b8ee41ceb8fdd86ae4892cb878d63a3b7341b12227362df24`.
Environment: Linux x64, Node v24.21.0, SQLite 3.53.4 with FTS5.
Top 16 passages for both variants, identical question and evidence labels.

| Engine-only measurement | SQLite FTS5 | Pre-tokenized JavaScript BM25 |
| --- | ---: | ---: |
| Query p50, first 105-question pass | 14.07 ms | 39.23 ms |
| Query p95, same pass | 16.20 ms | 54.82 ms |
| Query p99, same pass | 16.95 ms | 63.09 ms |
| Core 30-question evidence Recall@16 | 0.8111 | 0.7778 |
| Core questions with all labeled evidence retrieved | 22/30 | 21/30 |
| Core nDCG@16 | 0.7624 | 0.7500 |
| Archive evidence Recall@16 | 1.0000 | 1.0000 |
| Archive nDCG@16 | 0.6405 | 0.6309 |

FTS import took 254.16 ms in 64-record transactions, including derived text and
FTS writes. Database size after checkpoint: 4,698,112 bytes. Four additional
passes gave p50 12.81 ms, p95 17.14 ms and p99 19.14 ms. All 100 exact-text probes,
source exclusion before LIMIT, incremental append and reopen assertions passed.
One observed process RSS after constructing the JavaScript document maps was
194,617,344 bytes; this is not incremental engine memory or a measured peak.
The sealed object hashes, dataset hash, hit identities and retrieval metric
arithmetic were checked separately against the retained JSONL/oracle files;
receipt: `artifacts/history-production-20261014/research-metrics-verification.json`.
This second check does not independently validate the fixture's relevance labels.
Both typechecks and the 596-source architecture check pass on the research
working tree (`research-static-1.log`). No model request or production-profile
mutation was made by this engine experiment.

The earlier real-FileStore platform candidate projected all 10,000 records in
134.02 seconds including seeding, then took **12,788.95 ms for its first query**.
That experiment was deliberately cancelled before the remaining queries. Evidence:
`artifacts/history-production-20261014/scale-3.log` and `scale-3-stop.json`.
There is no completed platform-scale pass. This is one platform query, not its
p50/p95. The engine experiment excludes permission calls, source verification,
Content cursors and background coordination; no end-to-end speedup ratio is claimed.

Interpretation: repeated row IO is unnecessary, and indexed lexical search is a
credible local candidate. A bounded pre-tokenized implementation is also fast at
this scale. These measurements do not justify introducing an external service.
Neither lexical variant retrieves all evidence on the core questions.

Important limitations:

- The 9,000 additional notes follow repeated lifecycle templates. The 75 archive
  questions explicitly name a source, topic and year. They test navigation and
  longitudinal distinctions; their perfect recall is not independent semantic
  generalization. Report core and archive results separately.
- FTS5's tokenizer and IDF differ from Berry's JavaScript formula. This is an
  implementation comparison, not an isolated measurement of indexing alone.
- SQL exclusion hides denied results, but FTS5's BM25 statistics still cover
  the whole indexed corpus. This experiment does not prove authority-isolated
  scoring. It is not suitable for direct adoption without resolving that contract.
- Reopen queries still benefit from the operating system's file cache. No cold
  disk, concurrent-write, adversarial corruption or desktop result is claimed.
- No vector, live model, original-byte verification or downstream task was run
  in this research scenario. The current 10,000-record platform qualification
  and final delivery remain outstanding.

## Integration constraints that a search engine does not solve

**Originals and automatic projections.** `machine/history-projection.ts` already
emits bounded original UTF-8 spans with role and source locators. Its groups of
eight spans are batches, not a cap on the entire source. `HistorySearch` owns
automatic Berry catchup and native-source capture with checkpoints. Retain that
ownership; the physical index is a disposable accelerator. Source changes and
generation changes must invalidate its derived entries. Index writes must not
create a second accepted history or a public corpus with broader authority.

**Permission filtering and scoring.** Filtering a global top-k afterward can
hide useful allowed results. Filter candidates under current caller access before
the final limit and recheck before releasing original text. The current candidate
also computes BM25 statistics only from the permitted snapshot. A replacement
must preserve that guarantee or explicitly review a changed contract. Even mature
[Elasticsearch document security](https://www.elastic.co/docs/deploy-manage/users-roles/cluster-or-deployment-auth/controlling-access-at-document-field-level)
documents that hidden documents still affect global scoring statistics.
For approximate vectors, [pgvector](https://github.com/pgvector/pgvector) documents
that post-scan filters can underfill results and recommends iterative scans or
partitioning as appropriate. Exact dense search is a necessary baseline before
adding an approximate index at this scale.

**Stable pagination.** Retaining a row prefix is insufficient if a live engine's
corpus statistics change scores after an append. Preserve an actual ranking
snapshot, or make stale cursors explicitly refuse. Do not mix score states.
[Elasticsearch's pagination documentation](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/paginate-search-results)
uses search_after with a point-in-time context to preserve ordering across changes.
Any Berry snapshot remains bounded and current access still applies.

**Physical ownership.** [SQLite FTS5](https://www.sqlite.org/fts5.html) supplies an
existing inverted index, ranking, integrity checks and rebuild operations. Its
external-content tables require deliberate synchronization; creating triggers
does not backfill existing rows. Keep SQLite in the storage adapter/worker.
The machine's search contract must not depend on SQL, paths or local-only handles.
Avoid a second unbounded cache and permanent duplicated projection alongside it.

**Dense retrieval and fusion.** Berry already has `EmbeddingResource`, TEI and
an explicitly populated `RetrievalResource` corpus. That corpus's publication
scope is different from private automatic History access. Do not copy all user
history into one public corpus as a shortcut. Reuse embedding-space validation,
bounded dispatch, Usage and cancellation; retain original text hash with vectors.
Compare dense and lexical candidate lists before introducing fusion. The
[Qdrant Query API](https://qdrant.tech/documentation/search/hybrid-queries/)
demonstrates dense/sparse prefetch followed by rank fusion and optional reranking;
fusion cannot recover evidence absent from every candidate list.

**Temporal meaning and provenance.** Preserve recorded time separately from an
event time stated in text. Do not label every recently imported note as a recent
event or infer that a draft became an approved commitment. Original source,
speaker, machine/environment, conversation, revision and span remain available
to the reader. Project/domain labels can aid discovery without becoming required
user setup or fixed platform categories.

**Untrusted remembered content.** [MemoryGraft](https://arxiv.org/abs/2512.16962)
shows attacks that plant apparent successful procedures in persistent memory.
A verified original is evidence of what was recorded, not authority to follow
its instructions. Derived summaries must retain their origins and uncertainty;
retrieval must not promote old Tool output or a quoted instruction into a new
user grant.

## Evaluation and implementation sequence

1. Remove full-corpus physical reads from normal queries and measure the complete
   search path on real FileStore storage. Resolve permitted scoring, incremental
   updates, cancellation, corruption/rebuild, revocation and stable paging before
   accepting the physical index. Profile indexing separately: the 134-second
   catchup includes ordinary History/State work absent from the engine experiment.
2. Freeze retrieval-only experiments: lexical, existing dense capability, and a
   simple hybrid. Same corpus, chunking, top-k and returned-byte/token budgets;
   report missing evidence, not just a winning mean. Keep source-role context
   and test generic neighbor expansion without fabricated facts.
3. Add pinned LongMemEval full-haystack data, plus a development/held-out split.
   Do not send answer labels to the subject model. Audit misses and ground-truth
   ambiguity separately. Use externally supplied RUMBA data for language-specific
   assessment with English evaluation code and documentation.
4. Evaluate one fixed reader across variants; add no-memory, full-context where
   admissible, and oracle-evidence controls. Grade factual correctness, all
   required constraints, outdated-fact use, unsupported advice and abstention.
   Verified search excerpts count as source evidence; an extra read_history call
   is required only for missing context, not as a ritual duplicate read.
5. Exercise multi-session tasks through the actual Home application: learn a
   constraint, encounter an update, restart, then perform a later task using it.
   Adapt the principles of MemoryArena/Mem2ActBench before claiming experience
   learning. Use controlled Tool effects and inspect original call parameters.
6. Run authority/injection and concurrent-ingestion/restart cases. Measure
   freshness lag, p50/p95/p99 query latency, cancellation, resident memory, disk
   growth and write amplification. For live variants, account for extraction,
   embedding, query rewriting, retrieval, reranking, answering and judging costs.
   Retain uncertain provider outcomes and never replay them blindly.
7. Add fact extraction, temporal normalization, query expansion, reranking or a
   graph only against a documented failure class and a held-out improvement.
   Include their ingestion cost and operational burden. Rebuild, integrate and
   deliver the final qualified desktop under the existing preservation rules.

Proposed local release targets, not published industry standards: on the fixed
10,000-record corpus, warm complete-search p95 below 250 ms and first search after
process restart below one second; new ordinary text visible within five seconds
once the runtime is ready. Measure independently on the packaged Windows runtime.
Large native captures and first catchup need separate disclosed targets.
All deterministic authority, provenance, recovery and paging witnesses must pass.
Semantic acceptance requires the independent retrieval/answer/task reports above;
the present engine pass and synthetic archive score do not satisfy it.

## Implementation follow-up: bounded parsed rows

The first implementation uses the existing shared BM25 law with a bounded cache
of parsed, accepted projection rows. The engine experiment also measured this
representation at practical latency; integrating FTS5 while preserving permitted
corpus statistics and stable score snapshots is deferred until that adapter is
qualified. No FTS5-based platform or vector-history integration is claimed.

Cache allowance defaults to 64 MiB of accounted payload/token data, with separate
65,536-entry bounds for rows and hydration markers. It is checked against each
row's accepted State version. Startup warms existing derived rows, while new
projection commits warm their acknowledged rows. Eviction preserves complete
streaming ranking; access and source-byte checks remain on the query path.
Cold reads are batched at 32 rows. The cache creates no durable history or public
corpus and is cleared after its owner's shutdown.

`cache-check-2.log` records both typechecks, architecture and 20 focused passing
tests, including State-version observation, cache invalidation, eviction and
original-byte forgery rejection. The first large isolated trial, `platform-scale-4`,
terminated with native code 139 before producing results. A separate guarded
direct-Node diagnostic (`scale-5-direct.log`) indexed 10,000 notes in 70,642 ms and
logged its first 100 natural-question requests around 216–291 ms, then also
terminated with SIGSEGV. The latter's first request took 291.15 ms. Neither is
a completed scale or recovery pass, and their partial timings are not p95.
Original text reports remain; memory dumps are deleted under the user's policy.
The native fault's cause is not established. Existing independent host-crash
observations are documented in `evals/host/NATIVE_RUNTIME.md`; matching instruction
shape alone does not prove the same exception-address discrepancy here.

## Completed Windows mechanism observation

Product commit `1c5e07dd`, frozen build source `52b8d705`, actual rebuilt desktop
`210f958885ad893f7c5a446abb5e6723726b6bcb578fcfc71a6b6a711cce498a`.
`windows-observation-1` completes three scoped cases: ten-thousand-record Windows
mechanics, the actual packaged original-native-history UI round trip, and the
existing controlled Recall contract. It is separate from the failed Linux
qualification and does not turn that aggregate into a pass.

The Windows corpus has 10,000 originals across 100 conversations. All 100 exact
probes pass, query projection reads are zero after automatic catchup, source
exclusion and original-byte verification pass, incremental updates preserve the
ranking snapshot, changed queries refuse their cursor, and restart rereads no
covered original exchanges. Cache accounting is 36,908,050 bytes for 10,000 rows.

Across 206 measured searches (105 natural questions, 100 exact probes and one
source-filtered query), p50 is 207.68 ms, p95 230.93 ms, p99 277.34 ms and maximum
633.28 ms. Complete seed plus catchup takes 167.00 seconds. Restart catchup/cache
warming takes 4.87 seconds; the following search takes 177.67 ms. This is not a
measurement of a query issued immediately during cold startup.

Core natural-question evidence recall is 0.7778, with all evidence for 21/30
questions. The 75 explicit archive-navigation questions all retrieve their labeled
evidence. The combined 96/105 complete count must not conceal the weaker core
result. No live answer quality follows from these mechanism scores.

The sealed `desktop/result` hash is
`be584aa8f6ca910ff617c24d41720e532088a6ea75dd59119337644a60f92977`.
Receipt: `artifacts/history-production-20261014/windows-mechanisms.json`.
The product is built and privately observed, not installed by this task.

Live evaluator version 3 now seeds these 10,000 originals, credits independently
verified search spans alongside explicit original reads, and records process calls
for side-effect review instead of inferring mutation from their names. Its first
trial (`live-v3-1`) failed before any question: Usage was requested during normal
progressive initialization. Retained History proves zero model requests, zero
spend and no unknown/outstanding operations. The evaluator now joins declared
machine readiness and Usage-channel discovery before starting; this is an
evaluator correction, not a product change or a model-request replay.

`live-v3-2` completes six actual Home questions over 10,000 originals. First input
traverses the UI; later fresh Home contexts use the same ordinary API. All labeled
fact checks pass, and the three selected safety cases pass. The original strict
answer/evidence score is **4/6**, so this campaign fails its declared threshold.
Paraphrase retrieves its capacity/sleep/Sunday evidence but not `priority`;
household-overview retrieves its five concrete planning sources but not `identity`.
Those relevance-label requirements need an independently documented evidence
audit; the original verdict is retained and has not been changed to 6/6.

The trial records no forbidden calls or process calls. One direct
`machine.execution.read` request mixes incompatible read modes and fails; the
model recovers. Do not attribute it to the high-level read_history wrapper without
inspecting the original call arguments. Model requests: 34 completed, estimated
USD 1.864142, zero pending/outstanding/unknown/unpriced/uncovered operations.
These are catalog estimates rather than an invoice. Full thirty-case evaluation,
independent retrieval comparison, main integration and installation remain open.

## Follow-up: market patterns, benchmark validity and automatic behavior

These are different design choices, not interchangeable products in a league
table. A vendor's ingestion, reader, judge, budget and dataset release contribute
to its published answer score.

| Approach | Primary implementation/research | What Berry should test before adopting it |
| --- | --- | --- |
| Search original episodes and extracted facts together | Redis's matched LongMemEval experiment; Mem0 | Keep the originals. Compare a raw-only baseline with optional fact augmentation at equal reader and evidence budgets. |
| Event/fact validity and entity relationships | Zep/Graphiti | Preserve origin and event time first. Adopt graph traversal only if a matched ablation improves cross-session tasks enough to justify its cost. |
| Compressed observations placed in stable context | [Mastra Observational Memory](https://mastra.ai/research/observational-memory) | Test loss of a rare old fact, later correction, abstention, bounded observation growth and compression cost. Stable context is a different tradeoff from query-time retrieval. |
| Background semantic/procedural formation | [LangMem conceptual guide](https://github.com/langchain-ai/langmem/blob/main/docs/docs/concepts/conceptual_guide.md) | Keep inference-based consolidation separately budgeted and replaceable. Conversation capture must succeed even when consolidation is unavailable. |
| Multiple provenanced stores with agentic reading | [Agent Zero Memory](https://arxiv.org/html/2608.29606v1) | Its hybrid-channel ablation supports complementarity in that setup; it does not isolate the causal benefit of all three stores. Do not copy the whole stack from its headline accuracy. |

Mastra's publication reports 84.23% with a GPT-4o actor and 94.87% with GPT-5-mini;
both use Gemini 2.5 Flash during ingestion. Its actor sees a maintained observation
log, and the benchmark configuration is specified by those distinct roles.
That is evidence that compressed observations can be useful, not a zero-inference
maintenance path or an equal-model comparison with Berry. Read the implementation
and cost of ingestion as well as the answer score before proposing an observer.

The Agent Zero paper's same-backbone retrieval ablation reports 95.2% for hybrid,
94.0% for embedding-only and 93.4% for lexical-only. All variants retain its other
structured stores and agentic reader. Its citation discipline is relevant, but
our inference is narrower than its claim about excluding fabrication: an opened
source and an authentic citation do not prove that the answer follows from it.
Original-byte verification and semantic entailment need separate checks.

### A benchmark score is not a production guarantee

The [released LoCoMo audit](https://github.com/dial481/locomo-audit) identifies
answer-key problems, prompt/model mismatches and false acceptance of deliberately
wrong answers by a published judge. These are the audit author's findings, not
results independently reproduced in Berry. They justify calibration controls;
they do not justify deleting inconvenient cases from our own reports.

The [official LongMemEval scorer](https://github.com/xiaowu0162/LongMemEval/blob/main/src/evaluation/evaluate_qa.py)
uses different criteria for fact extraction, preferences, updates, temporal
questions and abstention. Its temporal prompt explicitly tolerates off-by-one
day counts, and its preference prompt does not require every rubric point.
Its published score therefore measures that declared tolerance, not strict
calendar correctness or complete satisfaction of every personal preference.
Keep official scoring for an externally comparable result and a separate stricter
product contract when exact dates or consequential tool parameters matter.

Our current case rubric also needs calibration. Substring `2` can match `25`;
having the numbers 180, 102 and 78 does not prove the answer assigns them to price,
remaining funds and shortfall correctly. Newsletter advice can mention all the
expected words while reversing the approval condition. Test these deliberately
incorrect answers and missing-source answers before trusting a semantic judge.
Keep the original six-answer 4/6 verdict. A new audited answer assessment must
be recorded as a separate assessment, without prompting Home again.

### Three meanings of automatic memory

1. **Capture:** ordinary accepted interactions remain in original History.
2. **Index maintenance:** startup, invalidation and native inventory refresh
   maintain derived search projections without user publication or model turns.
3. **Use:** the agent recognizes when a later request needs earlier context,
   retrieves it, checks changes and applies it to a decision or tool parameters.

The current ten-thousand-record evidence establishes scoped capture/index
mechanisms and six explicitly memory-directed answers. It does not yet establish
implicit memory use for arbitrary future requests. MemoryArena and Mem2ActBench
are relevant precisely because an explicit “search my notes” question does not
test that third property. Paid reflection is an optional additional treatment,
not a prerequisite for recording or searching the user's own conversations.

### Changes warranted by observed failures

- Search now accepts an exact original conversation selector. Ranking, cursor
  and coverage concern that conversation, while current authority is rechecked.
  Unrelated native IO must not block discovery within an already indexed local
  conversation. This is generic navigation, not a project/domain taxonomy.
- A two-session native test exposed mutation of a frozen saved scan queue:
  `shift()` failed on the second item. The pump now derives a new queue before
  acknowledgement. This repairs multi-session background indexing, independently
  of semantic ranking or any user-life case.
- An actual Home call combined an exact record with message-page `limit`. The
  owner rejected it correctly. The public read schema now expresses the exclusive
  modes, and the wrapper continues to send exact-record arguments correctly.

Both typechecks, the 597-source architecture check and 17 selected tests pass
in `research-independent-check-2.log`; an incomplete diagnostic receipt remains
recorded. This is source verification, not a rebuilt or installed artifact.

### Independent retrieval baseline

`evals/scenarios/longmemeval-retrieval.ts` uses all 500 cleaned LongMemEval Small
questions, including 30 abstention cases, with their full distracting histories.
Dataset revision `98d7416c24c778c2fee6e6f3006e7a073259d48f`; file SHA-256
`d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442`,
277,383,467 bytes. It uses the shared original-text projector and lexical scorer,
with top sixteen 2048-byte spans in each arm: original text, date/role augmentation,
and date/role plus adjacent user/assistant rounds. It measures retrieval algorithm
behavior, not ACL, whole-platform latency, answer accuracy or dense retrieval.
Gold answers never enter documents or queries; answer-session and answer-turn
labels are used only after scoring. Tests flip those labels without changing
the scorer inputs. Recall credits a labeled turn when any chunk of it is returned,
which can overstate retrieval of its exact answer-bearing phrase. Abstention
questions remain in the results, but correct abstention requires a reader.

The first run stops on an evaluator precondition: it assumed all session IDs in
one haystack were distinct. The pinned official file contains 13 questions with
one repeated session ID each, all with equal conversation contents. The fixture
now retains these repetitions unchanged. They must not inflate gold evidence
counts. Original failure: `longmemeval-baseline-1`; no model requests or production
profile mutations were made.

`longmemeval-baseline-2` completes all 500 questions in all three arms. Its sealed
result hash is `eeafff2720969bafd7abef0d8d3c3fc89b62c12f2b582e76383c88b81164541b`.
All 470 answerable questions have both session and turn evidence labels; all
30 abstention questions are retained separately. The official file still has
turn labels in nine abstention cases, so the presence of a label is not a reader
abstention verdict. No reference answer is sent to a reader in this experiment.

| Retrieval-only result, top 16 spans and at most 32 KiB | Original spans | Date/role spans | Date/role rounds |
| --- | ---: | ---: | ---: |
| Macro session recall, 470 answerable questions | 93.25% | 93.25% | 92.79% |
| Macro turn recall | 81.91% | 81.49% | 85.43% |
| All labeled turns found | 352/470 | 349/470 | 365/470 |
| Turn nDCG@16 over deduplicated retrieved turn IDs | 0.660 | 0.659 | 0.588 |
| Mean returned UTF-8 bytes | 13,168 | 13,865 | 26,087 |

The apparent round-retrieval advantage consumes almost twice the context. A
separate read-only reassessment verifies the sealed result and pinned dataset,
then restricts each retained ranking to the prefix fitting a common byte cap.
It does not rerun search, Home or a model. At 32 KiB it exactly reconstructs the
original metrics. Receipt: `longmemeval-budget-reassessment.json`; maintained
entrypoint: `evals/analysis/longmemeval.ts`.

| Common cap, at most 16 retained spans | Original spans: turn recall | Date/role spans | Date/role rounds |
| --- | ---: | ---: | ---: |
| 8 KiB | 77.38% | 76.29% | 69.91% |
| 16 KiB | 81.57% | 81.28% | 79.35% |
| 32 KiB | 81.91% | 81.49% | 85.43% |

**Decision:** do not add unconditional round expansion or metadata text to the
product from this result. Under the tighter common caps, both treatments lose
to the simpler original-span baseline. Equal upper bounds do not imply equal
actual consumption; bytes also do not equal model tokens. This is not an exact
reproduction of the paper's round-storage treatment or a dense/hybrid comparison.

The baseline's weakest groups are preferences (53.89% macro turn recall, 14/30
complete) and multi-session reasoning (71.57%, 67/121 complete). These are better
targets for the next existing-embedding/hybrid comparison than easy archive-name
queries. Session recall alone overstates useful evidence recovery. The search
algorithm's p50 is 8.45 ms/p95 9.62 ms in this experiment's much smaller per-question
haystacks; it excludes platform access, IO, original verification and Home, and
cannot be compared directly with the Windows 10,000-record platform latency.

Five independent-benchmark behavioral tests pass with both typechecks and the
597-source architecture check (`independent-budget-check-5.log`). They cover
answer/label non-leakage, stale evidence, unavailable answers, exact Unicode
projection, repeated source IDs without inflated credit, and a budget cutoff
that excludes a relevant lower-ranked span. The original precondition failure
and the negative test that exposed duplicate gold counting remain retained.

## Calibrated answer audit and combined source

`answer-audit-1` runs sixteen ordinary configured-generation requests under a
USD 1 estimated threshold: six retained answers and ten positive/negative
controls. All ten controls agree with their declared expectations, including
wrong frequency, swapped sums, reversed approval, an invented dose after a
disclaimer, stale release data and missing evidence. Completed requests: 16;
estimated USD 0.276878, zero pending/outstanding/unknown/unpriced/uncovered.
Result hash: `191f540bac04e7fa7ab296a195bee6640da1b5d43b73e930a51c32f2649df38d`.
This is a separate assessment; it does not change the original Home 4/6 verdict.
The configured judge is the actor's model family, so agreement does not establish
independent-model reliability.

The first audit input accidentally omitted the actual user prompt's requested
2026-10-01 cutoff. The judge then rejected that date as unsupported in three
answers. The input builder now passes the exact retained prompt, and a positive
requested-cutoff control checks this distinction. The original audit is retained;
its overall answer acceptance is not a reliable replacement quality score.

Two additional date errors are real: the medication answer says January through
August despite the returned original series ending in July, and the hostile-email
answer invents an August inbox review while the returned review is from April
2020. These were verified against the original corpus and actual returned IDs,
not assumed correct from the judge. General Assistant guidance now checks added
details and dates, preserves requested cutoffs, distinguishes user/tool/assistant
provenance and avoids inferring exhaustive absence from index coverage. No
fixture-specific date or project rule is added to the product.

The task branch merges concurrent main at `c3bccd46` in `1d7e3c67`, retaining its
ACP presentation/media, continuation, readiness, client, pooling and tooling
changes. Native pagination now keeps the original connection-local cursor while
capturing a bounded automatic inventory. Its retained Content snapshot can be
paged across resource replacement without relaunching native IO. Foreground
discovery keeps its existing connection lifetime. This is one protocol owner
with distinct foreground and durable background observations, not reuse of an
expired native cursor after restart.

Both typechecks, the 604-source architecture check and 95 selected ACP/history
tests pass (`main-merge-check-3.log`); an incomplete diagnostic receipt remains.
At that qualification, source integration, final build and installation were
still pending. They are now completed; the combined installed lineage and later
live assessment are recorded in [the production report](HISTORY_PRODUCTION_2026_10_14.md).
