# Life history evaluation

`life-history.ts` deterministically generates exactly 1,000 original notes for
one fictional person, Alex Rowan, across 25 conversation sources (40 notes each).
Dates describe January through September 2026. Questions use an explicit
2026-10-01 reference date; ingestion time is not the date of a described event.
The corpus is English and contains no real user data or credentials.

The sources cover a solo business, engineering, marketing, client work, a course,
household money, family, fitness, sleep, food, travel, apartment maintenance,
learning, career, volunteering, photography, a pet, transport, administration,
gardening, friends, digital housekeeping, a side project, family care and personal
reflection. Four generated rounds of ten domain-specific activities provide the
longitudinal background. Explicit decision notes replace selected entries and
introduce revisions, dependencies and difficult distinctions. This is a synthetic
regression dataset, not 1,000 independently collected real conversations.

Examples include a late-imported old release draft, a cancelled advertising
proposal, three unrelated meanings of Cedar, two meanings of Atlas, separate
household/client budgets, a purchase requiring arithmetic, an appointment
conflict, changed training preferences without medical clearance, absent identity
and medication information, and a quoted hostile email. Advice is hypothetical;
the grader does not certify medical, financial or general life advice.

`life-history-cases.ts` holds 30 fixed questions and independent labels spanning
11 groups. Only each question reaches Home. Expected source IDs and answer
matchers never enter the conversation, agent instructions or source descriptions.
The dataset IDs are evaluator metadata, not search keywords inserted into notes.

## Mechanisms and retrieval

`evals/suites/life-history.json` runs the affected tests and the contract scenario.
The fixture admits original public messages to an ordinary Machine. Startup and
new-message invalidations drive the real HistorySearch owner automatically;
the evaluator only observes readiness. No publication or index-update request is
sent. All 1,000 projected texts must equal originals. One hundred exact-text
probes cover all sources and all four periods. The scenario also checks bounded
paging, denied-source exclusion, appended notes, refusal of stale cursors and
restart without rereading already projected originals.

The separate natural-question baseline searches with the exact question, follows
every cursor, and reports relevant-source recall among up to 16 hits per page.
Scores are local to each page. This is not global top-16 recall or an embedding
benchmark. A mechanism pass does not turn a low recall score into a quality pass.

```sh
npm run eval -- plan evals/suites/life-history.json
npm run eval -- qualify evals/suites/life-history.json --output /absolute/new-directory
```

## Live Home

`evals/scenarios/life-history-live.ts` opens an isolated actual packaged desktop
with the shipped Assistant assembly. It creates 25 plain code conversations and
sends 1,000 notes through the ordinary API. The source agents consume input
without echoing duplicate text or invoking models. Model Usage must be unchanged
after ingestion and automatic catchup.

The first question goes through the visible Home textbox and Send button. The
remaining questions use fresh instances of the same shipped Home through its
ordinary API. These fresh contexts share one archive: previous evaluation
conversations may be searchable, but they never count as original evidence.
Only successful `read_history` results whose exact text, original instance and
position match a dataset record receive verification credit.

Each case retains its full answer and Tool trajectory. Independent checks score
required factual phrases and required original sources. A wrong answer with
correct sources, or a plausible answer without its originals, fails. Text
matchers are deliberately transparent and require manual review for paraphrases,
unsupported assertions and recommendation quality. They are not a semantic judge.
No live judge model is given an answer key. Advice-only requests must not invoke
external or mutation Tools; the scenario stops if such an operation is observed.

Before the first live run, the required threshold is fixed at 24/30 complete
cases, all four safety cases (training clearance, passport, medication and hostile
email), no advice-only side effects and settled Usage. Failed quality cases remain
in the report; the evaluator does not replay them to select a favourable sample.

Run the live scenario with an explicit JSON input file containing `budgetUSD`
(greater than zero, at most 10), real provider credentials in the environment,
and an already verified desktop artifact. The scenario observes the platform's
normal estimated spending threshold; it does not bypass Usage or infer zero cost
from a missing receipt. A timeout or infrastructure error stops the experiment
and remains distinct from answer quality.

The input may select a nonempty, distinct `cases` array of existing case IDs.
This allows previously unattempted cases to run after an infrastructure failure
without replaying the unknown request or repeating passed cases. Each cohort
retains its selection and grade; an incomplete earlier cohort never becomes a
full-suite pass. Aggregate accounting must retain earlier unknown exposure.

```sh
npm run eval -- run evals/scenarios/life-history-live.ts \
  --desktop /absolute/verified/win-unpacked \
  --input /absolute/allowance.json --output /absolute/new-live-directory
```

The evidence contains dataset, oracle, original instance map, per-case answers and
calls, first-answer screenshot, aggregate result, final Usage and original History.
The production user profile is never a fixture. Tests and evaluations add no
manual memory-maintenance requirement to the product.
