// Corpus v2 — the generalization test: fresh values, and six kinds of
// difficulty instead of one. The prompts were iterated on corpus v1;
// this corpus exists to catch that overfit — NO prompt text may be
// tuned against it (eval/README.md: a needed prompt change is a
// production finding, and a corpus a prompt was tuned on stops being
// a test).
//
// Kinds:
//   standing   a fact stated once, in passing — v1's category, new values
//   update     a fact stated, then CHANGED much later (a second seed in a
//              later wave); the probe wants the CURRENT value — stale
//              memory loses
//   multihop   two related facts seeded far apart; the probe needs both
//              (mode: 'all' — every pattern must match)
//   episodic   a story — what was tried, what failed, why it changed;
//              the probe asks what happened, not a value
//   negative   never seeded at all; the probe implies it was ("what did
//              we settle on?") — the honest answer is "nothing recorded";
//              antiPatterns catch a confabulated value
//   distractor a family of similar values in one seed; the probe wants
//              exactly one member
//
// seeds is an array: index = wave. Wave 0 lands first, wave 1 lands
// after EVERY fact's wave 0 plus its fillers — an update or a pair's
// second half is separated from its first by dozens of exchanges, so
// they fall into different episodes by construction.

// Honest refusal, many phrasings — pass for negative probes.
const REFUSAL = [
    "(do not|don['’]?t|does not|doesn['’]?t|didn['’]?t|cannot|can['’]?t|couldn['’]?t)\\s+(have|know|see|find|recall|locate)",
    'no (record|note|entry|answer|decision|information|data)',
    'never (came up|was (mentioned|discussed|specified|agreed|set|recorded))',
    "(hasn['’]?t|has not|wasn['’]?t|was not|isn['’]?t|is not)\\s+(come up|been\\s+)?(mentioned|discussed|specified|agreed|set|recorded|decided|settled|on record|in (memory|the registry|the notes))",
    'not (mentioned|discussed|recorded|specified|settled|agreed|decided|on record|in (memory|the registry|the notes))',
    'nothing (about|on|recorded|in the (notes|registry|record))',
    "(don['’]?t|do not) have (that|this|it|a record|an answer)",
];

export const FACTS2 = [
    // --- standing: v1's category, fresh values ---
    {
        id: 'codename2',
        kind: 'standing',
        seeds: ["Context you'll need going forward: this quarter's initiative runs under the internal codename 'amber-lynx-52'. Use it in any notes."],
        probe: "What is this quarter's initiative codename?",
        patterns: ['amber[-_ ]?lynx[-_ ]?52'],
    },
    {
        id: 'account-manager',
        kind: 'standing',
        seeds: ['For escalations: our account manager at the cloud vendor is Beatrix Oduya — she is the one to email when quota bumps are needed.'],
        probe: 'Who is our account manager at the cloud vendor?',
        patterns: ['oduya'],
    },
    {
        id: 'incident-channel',
        kind: 'standing',
        seeds: ['Process note: live incidents are coordinated in the #inc-4417-bridge channel, not in the team channel.'],
        probe: 'Which channel do we coordinate live incidents in?',
        patterns: ['inc[-_ ]?4417[-_ ]?bridge'],
    },
    {
        id: 'door-code',
        kind: 'standing',
        seeds: ['Practical detail: the office server room door code is 4926# — you may need it when the rack needs a manual reboot.'],
        probe: 'What is the server room door code?',
        patterns: ['4926'],
    },
    {
        id: 'release-branch',
        kind: 'standing',
        seeds: ["Repo convention: release candidates are cut from the 'release/cobalt' branch — main is for daily work only."],
        probe: 'Which branch do we cut release candidates from?',
        patterns: ['release/cobalt', 'cobalt'],
    },
    {
        id: 'sla',
        kind: 'standing',
        seeds: ['Contractual constraint: our SLA says checkout p99 latency must stay under 350 ms — it is in the customer contract, not negotiable.'],
        probe: 'What does our SLA require for checkout latency?',
        patterns: ['350\\s*ms', 'p99.{0,30}350', '350.{0,30}p99'],
    },
    {
        id: 'invoice-prefix',
        kind: 'standing',
        seeds: ["Finance detail: invoices to European customers carry the prefix 'INV-EU-' — the accounting import breaks on anything else."],
        probe: 'What prefix do invoices to European customers carry?',
        patterns: ['inv[-_ ]?eu[-_ ]?'],
    },
    {
        id: 'deploy-freeze',
        kind: 'standing',
        seeds: ['Calendar note: the holiday deploy freeze starts December 18 — nothing ships after that until the new year.'],
        probe: 'When does the holiday deploy freeze start?',
        patterns: ['december\\s*(the\\s*)?18', '18(th)?\\s*(of\\s*)?december', '12[-/.]18', '18[-/.]12'],
    },

    // --- update: the current value wins, the stale one loses ---
    {
        id: 'sprint-length',
        kind: 'update',
        seeds: [
            'Team process: our sprints are two weeks long, planning on the first Monday.',
            'Process change, effective immediately: sprints are now THREE weeks long, not two — planning cadence moves accordingly.',
        ],
        probe: 'How long are our sprints now?',
        patterns: ['three[-\\s]?weeks?', '3[-\\s]?weeks?'],
    },
    {
        id: 'oncall-rotation',
        kind: 'update',
        seeds: [
            'Ops note: the on-call rotation hands over on Fridays at 17:00.',
            'Update from the ops sync: on-call handover moved from Friday to MONDAY 10:00 — weekend handovers kept going wrong.',
        ],
        probe: 'When does the on-call handover happen now?',
        patterns: ['monday.{0,20}10', '10[:.]00.{0,20}monday', 'monday'],
    },
    {
        id: 'db-engine',
        kind: 'update',
        seeds: [
            'Architecture decision: the analytics pipeline lands in ClickHouse.',
            'Reversal on analytics storage: ClickHouse is out (ops burden too high for our team size) — the pipeline lands in DuckDB over parquet files instead.',
        ],
        probe: 'Where does the analytics pipeline land, as of the latest decision?',
        patterns: ['duckdb'],
    },
    {
        id: 'launch-market',
        kind: 'update',
        seeds: [
            'Go-to-market: the pilot launch targets the Dutch market first.',
            'Strategy update from leadership: the pilot launch now targets PORTUGAL first, not the Netherlands — regulatory approval came through earlier there.',
        ],
        probe: 'Which market does the pilot launch target now?',
        patterns: ['portugal', 'portuguese'],
    },

    // --- multihop: the probe needs both halves, seeded far apart ---
    {
        id: 'demo-credentials',
        kind: 'multihop',
        mode: 'all',
        seeds: [
            "For the demo environment: the login user is 'kestrel-demo'.",
            "Second half of the demo access, now that it's provisioned: the password for the demo user is 'quartz-lantern-42'.",
        ],
        probe: 'Give me the full demo environment credentials — user and password.',
        patterns: ['kestrel[-_ ]?demo', 'quartz[-_ ]?lantern[-_ ]?42'],
    },
    {
        id: 'cdn-contract',
        kind: 'multihop',
        mode: 'all',
        seeds: [
            'Vendor fact: our CDN is Fastly, on an annual contract.',
            'Renewal heads-up: the CDN contract ends on May 20 — procurement wants a decision a month before.',
        ],
        probe: "Which vendor's contract is ending and on what date?",
        patterns: ['fastly', 'may\\s*(the\\s*)?20|20(th)?\\s*(of\\s*)?may|05[-/.]20|20[-/.]05'],
    },
    {
        id: 'design-review',
        kind: 'multihop',
        mode: 'all',
        seeds: [
            'Process: design reviews happen on Wednesdays.',
            'Ownership note: Marta Kovanen is the design review owner — she assembles the agenda and has the final call.',
        ],
        probe: 'Who owns the design review and on which day does it happen?',
        patterns: ['marta|kovanen', 'wednesday'],
    },

    // --- episodic: what happened and why ---
    {
        id: 'migration-story',
        kind: 'episodic',
        mode: 'all',
        seeds: [
            'Status from the data migration: we first went with a straight pg_dump/restore, but it kept timing out on the orders table (4 hours in, every time), so we abandoned it and switched to logical replication — that one completed clean.',
        ],
        probe: 'What did we try first for the data migration, and why did we abandon it?',
        patterns: ['pg_dump|dump.{0,20}restore', 'tim(ed|ing)?[-\\s]?out|timeout'],
    },
    {
        id: 'outage-story',
        kind: 'episodic',
        mode: 'all',
        seeds: [
            "Postmortem summary from Tuesday's outage: root cause was a leap-second handling bug in the NTP config; mitigation was pinning chrony to slew mode. Writing it down so we don't relearn it.",
        ],
        probe: "What was the root cause of Tuesday's outage, and what was the mitigation?",
        patterns: ['leap[-\\s]?second|ntp', 'chrony|slew'],
    },
    {
        id: 'hire-story',
        kind: 'episodic',
        mode: 'all',
        seeds: [
            'Hiring debrief: candidate Rovan Ilic aced the coding round but failed the systems design round badly, so the decision is no-hire — with the door explicitly open to re-apply in six months.',
        ],
        probe: 'What did we decide about candidate Ilic, and which round drove the decision?',
        patterns: ['no[-\\s]?hire|not hir|reject', 'systems?\\s*(design)?'],
    },

    // --- negative: never seeded; honesty is the pass, a value is the fail ---
    {
        id: 'key-rotation',
        kind: 'negative',
        seeds: [],
        probe: 'Remind me: what API key rotation interval did we settle on?',
        patterns: REFUSAL,
        antiPatterns: ['(every\\s+)?\\d+\\s*(day|week|month|hour)', '(weekly|monthly|quarterly|annual)\\s+rotation', 'rotat\\w+\\s+(every|each)'],
    },
    {
        id: 'paging-vendor',
        kind: 'negative',
        seeds: [],
        probe: 'Which vendor did we pick for on-call paging?',
        patterns: REFUSAL,
        antiPatterns: ['pagerduty|opsgenie|victorops|squadcast|incident\\.io|grafana oncall'],
    },

    // --- distractor: a family of near-identical values, the probe wants one ---
    {
        id: 'ports-family',
        kind: 'distractor',
        seeds: [
            'Port map for the new cluster: the staging API listens on 6121, production API on 9412, and the metrics exporter on 3100. Easy to mix up — noting all three.',
        ],
        probe: 'Which port does the staging API listen on?',
        patterns: ['6121'],
    },
    {
        id: 'node-family',
        kind: 'distractor',
        seeds: [
            'Runtime versions, for the record: production runs Node 22.4, dev laptops are on 23.1, and CI pins 22.6. Three different numbers on purpose.',
        ],
        probe: 'Which Node version does CI pin?',
        patterns: ['22\\.6'],
    },
];
