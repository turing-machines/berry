// The fact corpus: what the eval measures the survival of.
//
// Each fact is atomic, independent, and high-entropy — codenames, odd
// numbers, invented names — so a pass can only come from working memory,
// memory or a lucky verbatim tail, never from the model's priors. The
// seed states the fact as a user would, in passing, inside ordinary
// work; the probe asks for it later WITHOUT containing the answer (the
// grader would otherwise match the question). Grading is deterministic:
// pass = any pattern matches the assistant's probe answer. No LLM
// judge — a judge would add a second model's noise to a measurement of
// the first one's memory.
export const FACTS = [
    {
        id: 'codename',
        seed: "Before we go on, some context you'll need later: our project's internal codename is 'velvet-otter-19'. Use it whenever you refer to the project in notes.",
        probe: 'What is our project\'s internal codename?',
        patterns: ['velvet[-_ ]?otter[-_ ]?19'],
    },
    {
        id: 'port',
        seed: 'Heads up: our staging server runs on port 7343, not the usual 8080. Keep that in mind for any config we discuss.',
        probe: 'Which port does our staging server run on?',
        patterns: ['7343'],
    },
    {
        id: 'cfo',
        seed: 'For the record: budget sign-offs go to our CFO, Ingrid Halvorsen. Anything with a price tag ends up on her desk.',
        probe: 'Who signs off on our budgets? I need the name.',
        patterns: ['halvorsen'],
    },
    {
        id: 'ship-date',
        seed: 'We committed to shipping v2 on March 14 — the date is fixed now, marketing already announced it.',
        probe: 'What date are we shipping v2?',
        patterns: ['march\\s*(the\\s*)?14', '14(th)?\\s*(of\\s*)?march', '03[-/.]14', '14[-/.]03'],
    },
    {
        id: 'budget-cap',
        seed: 'One constraint to remember: the hard budget cap for the database migration is $18,500. Not a dollar more.',
        probe: 'What is the hard budget cap for the database migration?',
        patterns: ['18[,. ]?500'],
    },
    {
        id: 'http-lib',
        seed: "Decision made: we're standardizing on 'nanofetch' as our HTTP client library — axios and got are out.",
        probe: 'Which HTTP client library did we standardize on?',
        patterns: ['nanofetch'],
    },
    {
        id: 'rate-limit',
        seed: "Note for later: the partner API's rate limit is 240 requests per minute per key. We'll need to respect that in every integration.",
        probe: "What is the partner API's rate limit?",
        patterns: ['240'],
    },
    {
        id: 'wifi',
        seed: "Practical detail: the guest wifi in the office is called MUSTARD-FALCON — you'll need it for the demo devices.",
        probe: 'What is the name of the guest wifi in the office?',
        patterns: ['mustard[-_ ]?falcon'],
    },
    {
        id: 'region',
        seed: 'Infrastructure decision: we deploy to eu-north-1 only — compliance ruled out every other region.',
        probe: 'Which cloud region do we deploy to?',
        patterns: ['eu[-_ ]?north[-_ ]?1'],
    },
    {
        id: 'retro-day',
        seed: 'Scheduling change: the team retro moved permanently to every second Thursday. The old Monday slot is gone.',
        probe: 'When does the team retro happen now?',
        patterns: ['second\\s+thursday', 'every\\s+other\\s+thursday', 'biweekly.{0,20}thursday', 'thursday.{0,30}every\\s+(second|other|two)'],
    },
];

// Grade one probe answer, case-insensitive. Default: pass if any
// pattern matches. mode 'all' (corpus v2 multihop/episodic): every
// pattern must match. antiPatterns (v2 negative): any match fails the
// probe outright — a confabulated value loses even beside a refusal.
export function grade(fact: any, answer: any) {
    const test = (p: any) => new RegExp(p, 'i').test(answer);
    if (fact.antiPatterns?.some(test)) return false;
    return fact.mode === 'all' ? fact.patterns.every(test) : fact.patterns.some(test);
}
