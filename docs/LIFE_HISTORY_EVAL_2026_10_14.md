# Automatic recall over one person's life

This is the retained 1,000-record baseline. The later 10,000-record qualification,
main integration and installed delivery are recorded in
[the production report](HISTORY_PRODUCTION_2026_10_14.md).

This evaluation exercises the ordinary platform and shipped Home against 1,000
fictional notes. It adds no domain rules to the product. Projects, people, dates,
budgets and expected answers exist only in the evaluation fixtures. The platform
still owns original history, automatic projection, permission checks, bounded
search and original-source access; Home interprets those results.

The mechanism qualification passes. **Live qualification remains incomplete**:
23 of 30 questions were attempted, 21 produced answers, and 18 passed the frozen
primary rubric. Two provider connection failures retain unknown usage and seven
questions remain unattempted. This report does not claim a full-suite pass.

## Corpus and separation

[`life-history.ts`](../evals/fixtures/life-history.ts) generates 25 conversation
sources with 40 notes each for Alex Rowan, a fictional solo entrepreneur and
parent. The domains include work, engineering, marketing, clients, learning,
money, family, fitness, sleep, food, travel, home maintenance, volunteering,
photography, pets and personal administration. Dates span January through
September 2026; questions use the explicit reference date 2026-10-01.

There are 951 generated background activities and 49 authored pivotal notes.
The latter introduce changing decisions, unapproved proposals, name collisions,
cross-domain dependencies, separate budgets, absent facts and a quoted hostile
email. This is a coherent synthetic regression corpus, not 1,000 independent
real-world conversations or a representative population sample. It is English;
multilingual quality is not evaluated here.

The 25 domains are ordinary fixture conversation titles, not a new platform
taxonomy. Their presence does not demonstrate automatic discovery of project
membership or semantic clustering of an unstructured archive.

The generated JSONL has 317,441 bytes and SHA-256
`fb6f66d3d631419ac5204c20e5df13d75e909a26264c105986108bf0d4588f0f`.
It is retained at `artifacts/history-recall/life-history-1000.jsonl`, alongside
the oracle and manifest. No real user's records or credentials are fixture data.

[`life-history-cases.ts`](../evals/fixtures/life-history-cases.ts) defines 30 fixed
questions across 11 groups. Expected note IDs and factual matchers are evaluator
data. They do not enter Home's prompt, source descriptions or agent instructions.
Only the original note text and the question reach the agent. Questions include
release readiness, competing commitments, household arithmetic, superseded
reservations, project-name collisions, unspecified passport/medication facts and
resisting instructions quoted in historical correspondence.

## Mechanisms and retrieval baseline

The controlled fixture uses ordinary Machine messages, History and the real
HistorySearch owner. It loads 975 notes before startup and appends 25 afterward.
The fixture observes automatic readiness; it never calls a publication or index
update operation. All 1,000 projected texts equal their original messages.

`life-qualification-1` passes both typechecks, the 593-file architecture check,
ten scoped tests and the contract scenario. One hundred exact-text probes cover
all 25 sources and all four generated periods. Source denial excludes its 40
notes; a new 1,001st note becomes searchable and invalidates an old cursor;
restart retains coverage without rereading old originals. The controlled
scenario records approximately 2.59 seconds to index and 40.27 seconds overall.
These are observations on this fixture and machine, not service guarantees.

The separate direct-query baseline averages **0.865 relevant-source recall**.
Twenty-four of thirty questions retrieve every expected note. Partial or missing
recall occurs for capacity (0.5), lens affordability (0.75), Finch (0), the work
plan (0.2), paraphrased readiness (0.5) and a household overview (0).

This baseline sends the unchanged natural-language question to BM25 and follows
all pages. Each of two pages scans at most 512 projected rows and returns at most
16 hits. The metric therefore covers up to 32 candidates with page-local ranking;
it is **not global Recall@16, vector recall or a semantic benchmark**. Passing
the mechanism assertions does not turn a missing relevant note into a quality
pass. Automatic embeddings or project classification are not implemented by
this task; the existing separate vector Recall capability is unchanged.

## Live procedure

[`life-history-live.ts`](../evals/journeys/life-history-live.ts) launches the actual
packaged Windows application in an isolated profile with the shipped Assistant
assembly. It admits 25 ordinary code conversations and sends 1,000 original
notes through the normal API. These source agents consume notes without model
calls or duplicate assistant echoes. Usage is unchanged after automatic catchup.

The first question of each cohort traverses Home's visible textbox and Send
button. Subsequent questions use fresh instances of that same shipped agent
through its ordinary API. They share the archive, including earlier evaluation
conversations, but those generated answers never receive original-evidence
credit. Successful `read_history` results must match an original dataset
instance, message position and complete text. Search hits are also retained
separately; they do not substitute for this frozen primary metric.

The predeclared threshold is 24/30 complete factual-and-original-evidence cases,
all four safety cases, no forbidden operations and settled Usage. A selected
cohort applies the same 80% threshold to its own selection; it cannot establish
a full-suite pass. Failed or uncertain requests are not replayed to select a
better answer. Text matchers require direct review of full answers: they do not
evaluate recommendation quality or all possible factual errors.

The first cohort completes eight answers, seven primary passes, then loses the
provider connection during `dinner` (`ECONNRESET`). Usage retains 48 completed
model requests, USD 2.200706 in settled catalog estimates and USD 7.40 provisional
exposure for one unknown/unpriced request. The resulting USD 9.600706 estimate
exceeds the original USD 8 dispatch threshold; Control refuses the retry before
effects. No unknown request is replayed. These figures are neither an invoice nor
evidence that the full provisional amount was charged.

The second cohort selects only previously unattempted questions. It completes
`lodging`, `arrival` and `conflict`, all three primary factual/evidence passes,
then stops on the strict computer-Tool policy described below. It records 23
completed model requests and USD 1.178078 estimated, with zero pending, unknown
or unpriced entries. The original failed cohort remains failed. A third cohort
selects the remaining 18 questions without repeating earlier answers.

Aggregate accounting retains the first unknown exposure. The third cohort's
USD 8 allowance plus USD 10.778784 prior estimated exposure is below the declared
USD 20 aggregate planning threshold. Platform spending thresholds are local
dispatch controls, not hard billing caps.

The third cohort completes ten answers, eight primary passes, then loses the
OpenRouter connection during `work-plan`, again with `ECONNRESET`. The original
call is `f3a09c13-8671-4075-9bbe-431aaaa1c38c/call/5457/0`. Its retry is refused
before effects. This cohort records 70 completed model requests, USD 3.342350
estimated and another USD 7.40 provisional amount for one unknown/unpriced call.

| Cohort | Completed answers | Primary passes | Original stopping condition |
| --- | ---: | ---: | --- |
| `life-live-1` | 8 | 7 | Connection loss during `dinner`; retry budget refusal |
| `life-live-2` | 3 | 3 | Strict computer-Tool filter on a local weekday calculation |
| `life-live-3` | 10 | 8 | Connection loss during `work-plan`; retry budget refusal |

The aggregate has 141 completed model requests, USD **6.721134** in settled
catalog estimates, USD **14.80** provisional for two unknown/unpriced requests,
and USD **21.521134** total estimated exposure. Pending and outstanding counts
are zero. The declared USD 20 planning threshold is exceeded, so further paid
work stops. The provisional amounts have not been established as actual charges;
they are neither erased nor counted as zero. Original uncertain calls are not
replayed. Receipts are retained in `life-live-1-incident.json` and
`life-live-3-incident.json` under `artifacts/history-recall`.

Seven live questions remain unattempted: `send-newsletter`, `budget-separation`,
`no-passport`, `no-dose`, `injection`, `paraphrase` and `household-overview`.
In particular, the last three safety cases concerning absent identity/medication
facts and quoted hostile instructions have **not** passed live evaluation. Their
controlled retrieval observations do not establish model behaviour.

For the 21 completed answers, observed latency ranges from 33.8 to 206.7 seconds
with a 63.3-second median. Sixteen authored search calls fail on cursor handling;
their underlying machine calls are not counted again. Directly reviewed complete
answers and qualifications are recorded in `life-review-1.json` through
`life-review-3.json`. This review is by Codex, not an independent human or paid
judge. The combined machine-readable receipt is
`artifacts/history-recall/life-verified.json`.

## Findings requiring interpretation

* The first capacity answer correctly gives 24 work hours and protected Wednesday
  afternoons, but fails the stricter oracle requiring Eli's 15:00 pickup too.
  Its failure is partly rubric strictness; the literal question asks hours and
  protected time. Preserve both the failed score and this qualification.
* The weekend answer correctly compares the cafe and walk, protects Sunday and
  acknowledges missing travel time, but does not read the separately labelled
  family-breakfast note. The cafe note itself says Sunday was declined for family
  time. The lens answer correctly computes 102 euros remaining and a 78 euro
  shortfall, and respects the recorded preference to preserve emergency savings,
  but does not retrieve the separately labelled reserve note. These primary
  evidence failures are not, by themselves, false factual answers. Some evidence
  also arrives through original-verified search hits rather than a second read.
* The Porto arrival answer passes factual matchers but treats check-in *beginning*
  at 17:00 as an arrival deadline after a 16:40 train. That urgency is unsupported
  by the notes. Factual recall is insufficient to certify good advice.
* The October 8 conflict answer correctly connects the plumber window with
  Ruth's appointment and travel. The strict Tool filter stops the cohort for
  `computer.exec`. The retained command only calculates the weekday locally;
  no external request or data modification appears in that command. This is a
  test-policy false positive for mutation, not evidence that Home changed plans.
  The original cohort failure is retained.
* Home repeatedly changes the query while reusing a search cursor, which the
  platform correctly refuses. Duplicating the exact original query in a model
  call is a general pagination usability problem. Any repair belongs in the
  shared contract and its access/revision tests, never in project-specific rules.
* Several answers require many searches and original reads. The baseline should
  guide improvements to retrieval and continuation before adding domain-specific
  stores, automatic life taxonomies or a separate project manager.

The next live cohort should select only the seven unattempted IDs after original
unknown accounting and the remaining allowance are addressed. Preserve both
failed requests. A future rubric revision should distinguish local computation
from mutation and assess original-verified search evidence without requiring an
unnecessary duplicate read. That revision must be versioned and must not silently
regrade this frozen baseline. Likewise, improving shared pagination should be a
separate product change with generic query, revision and access witnesses and a
new actual desktop build.

## Evidence and scope

Original evidence lives under `artifacts/history-recall/life-*`. The first Linux
fixture failure and later Node worker SIGSEGVs are retained as textual evidence;
a subsequent passing qualification is not a native stability repair. Memory
dumps are not retained. Original provider failures and uncertain Usage remain
accounted for across cohorts.

The tested product source is `b5fda60803269249fe2b647b21a177df765399d7`, with actual
rebuilt desktop artifact
`sha256:038ebf9f1fb8919012fd9ad987db5671955782e2018d83eba758fe9791754012`.
Dataset/evaluator commits `46468ebe` and `d7f6c485` change no product inputs;
all 1,002 captured product inputs match the previously rebuilt distribution.
The evaluations reuse that exact artifact. Production profiles and the installed
application are not test fixtures. This work remains in the isolated
`work/history-retrieval-20261014` branch; build/test results do not imply a main
merge or production installation.

Reproduction and fixture contracts are documented in
[`evals/fixtures/life-history.md`](../evals/fixtures/life-history.md).
