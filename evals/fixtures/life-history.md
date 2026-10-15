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

`evals/scenarios/life-history-windows.ts` in `evals/suites/history-recall.json`
applies the mechanism checks to the 10,000-original extension of this corpus
(`life-history-large.ts`, 100 conversations) on packaged Windows. The fixture
admits original public messages to an ordinary Machine. Startup and
new-message invalidations drive the real HistorySearch owner automatically;
the evaluator only observes readiness. No publication or index-update request is
sent. All 10,000 projected texts must equal originals. One hundred exact-text
probes cover all conversations. The scenario also checks denied-source exclusion,
appended notes, refusal of stale cursors and restart without rereading already
projected originals.

The natural-question baseline searches with the exact question and reports
relevant-source recall among up to 16 hits. This is not an embedding benchmark.
A mechanism pass does not turn a low recall score into a quality pass.

```sh
npm run eval -- plan evals/suites/history-recall.json --cases evals/scenarios/life-history-windows.ts
npm run eval -- qualify evals/suites/history-recall.json --cases evals/scenarios/life-history-windows.ts --output /absolute/new-directory
```
