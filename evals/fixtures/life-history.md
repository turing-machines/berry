# Life history evaluation

[life-history.ts](life-history.ts) deterministically generates exactly 1,000 original notes for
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

[life-history-cases.ts](life-history-cases.ts) holds 30 fixed questions and independent labels spanning
11 groups. Only the question reaches the subject. Expected source IDs and answer
matchers never enter the conversation, agent instructions or source descriptions.
The dataset IDs are evaluator metadata, not search keywords inserted into notes.

## Lexical retrieval

[The retrieval scenario](../scenarios/life-history-retrieval.ts) uses the shared BM25 scorer on the
10,000-note extension of the corpus. An exact passage from each of the 100
conversations must retrieve its original in the top 16. For the 105 natural
questions the grader reports mean recall against held-out note IDs.
