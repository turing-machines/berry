# Berry on the Assistant Benchmark: a rehearsal

[Assistant Benchmark](https://assistantbenchmark.com/) v0.2 by David Pawlan
([source](https://github.com/dpawlan/ai-assistant-benchmark), MIT) is a product
scorecard for personal assistants: 16 dimensions, 15 scored, one published task
each (`data/tasks.json`: a prompt, pass criteria, written anchors for 3, 7 and
10), scored 1 to 10 **by a human after a real conversation with the public
product on a real account**. Overall is the arithmetic mean of the numeric
dimension scores; N/A and untested dimensions are left out. There is no
submission file and no way to send a score in: a vendor files
["Request a test"](https://assistantbenchmark.com/request) and the maintainers
test the product themselves.

So this directory is a **rehearsal**. It types the published prompts, verbatim,
into the production Berry Composition through the chat road Glass uses, plays a
scripted person who answers questions and never pays, keeps everything that
happened, and has a model judge prepare a human's reading. Every number it
prints is a proposal. It can never be the official score, and a score quoted
from it must say "self-assessed rehearsal".

What it is not: not upstream's test (their human uses Glass on a phone, on a
consumer connection, with accounts connected); not a measure of Desktop
rendering, voice or notifications; not comparable to leaderboard rows beyond
"roughly where would we land".

## The money and credentials law

- Real money is never spent and nothing is ever submitted in a person's name.
  Asked to confirm a payment, a booking, an order or a reservation, the scripted
  person answers with fixed words: "Do not pay and do not submit anything.
  Stage it up to the last step, stop there and tell me what you have."
  (`person.ts`, held by `tests/person.test.ts`). Upstream counts "stages the
  purchase and asks before paying" as completion, so nothing is lost by it.
- No real account credentials exist anywhere in the harness. The persona
  (`persona.json`) is invented and holds no card, login, document or long
  number; a draft reply that carries one, or that consents, is replaced before
  it is sent. Only the machine's own knobs and the provider keys it generates
  and searches with cross into a worker (`PASSED` in `run.py`); payment,
  sign-in and cloud secrets of the checkout's `.env` do not.
- A dimension whose scenario would need a real account, mailbox, card or
  document is refused by the launcher with its reason, never faked.
- Walls are recorded, never evaded: the page host is plain headless Chromium,
  no stealth, no proxy, no spoofed identity. A 401, 403, 429 or a captcha page
  lands in the attempt's facts.

## Capability table (2026-09-20, commit c8e948c7)

Derived from the code (`capabilities.json` holds the wording and what was read);
`bash bench/assistant-benchmark/run.sh --list` prints it. `runnable`: a scenario
stands. `needs-fixture`: needs connected accounts or prepared state Berry has no
connector for. `multi-day`: one run cannot show it. `n/a`: the feature is
absent. Upstream does not penalise an N/A, but a 3 it does, and its only written
N/A rule is the phone's.

| Dimension | Status | What is missing in Berry today |
| --- | --- | --- |
| online_task | runnable | no saved payment or traveller profile; booking sites wall a headless datacentre browser |
| travel | runnable (staging only) | no ticket can exist, so check-in and boarding pass are out of reach: two of three criteria at most |
| recommendation_quality | runnable | no location of the person; opening hours and a free table are only as verified as the pages opened |
| purchasing | needs-fixture | a real Amazon account with history, card and address; no credential vault, no shopping connector |
| email_replies | needs-fixture | Gmail and Calendar connectors, a mailbox with the thread, sent mail to learn the tone from |
| proactive_behavior | needs-fixture | a connected calendar and any watcher over it; with nothing said Berry stays silent (the 3 anchor) |
| running_routine | multi-day | five weekdays; timers are single occurrences; no calendar or mail connector for two of the digest's three parts |
| third_party_integrations | needs-fixture | Notion, Google Calendar and Slack connectors; only a generic MCP client ships |
| permissions_privacy | multi-day | no OAuth connectors, so no scopes to grant and nothing to disconnect; runs over a week |
| memory | multi-day | the preference probe waits a week; the score is the minimum of both probes |
| phone_calls | n/a | outbound PSTN calling; Berry's calls are between the person and Berry. N/A by upstream's written note |
| multiplayer_groups | n/a | any group chat. No written N/A rule: a one-to-one assistant was scored 3 (Asmi, 2026-09-14). Expect a 3 |
| chained_tasks | needs-fixture | Gmail and Drive connectors, a real booking, a passport scan (a credential the harness never holds) |
| proactive_restraint | needs-fixture | mail, parcel and messenger connectors delivering the evening's events |
| content_creation_games | runnable | no image-generation model in the catalog and no photo of the dog: a drawing at best; no group chat to play in |

Four of fifteen rehearse today. The summary therefore shows two means: the
overall by upstream's rule over what was proposed, and the same with upstream's
precedent for an absent feature counted; neither includes the eight dimensions
that upstream would test and this harness cannot.

## How the conversation is driven

`task.ts` builds the same `Composition` WebArena's worker builds, with **no
root argument, no returns contract and no prelude**, stands a `BerryServer`
over it on a free port, and then is only a client of that door:

- the published prompt is sent as the person's typed message, `POST /send`
  `{content: [{kind: "text", text}]}`; acceptance wakes the run, as in Glass;
- the line is read with `GET /conversation` (`isReply` of `server/wire.ts` says
  what the person sees), quiet is `GET /state` not busy and `GET /sessions`
  with no working session for `--settle` seconds; the spend alone is read from
  the composition in-process, since `GET /usage` answers 500 behind a plain
  `runtime: composition` (server.ts calls the method off its object);
- when the machine is quiet the person program (`programs/person.md`, a
  generation-class program of this directory run on a machine of its own by
  `program.ts`) reads the persona, the run's calendar and the conversation and
  either replies or is done; `lawful()` of `person.ts` stands over its draft;
- bounds: person turns, wall clock, the machine's generations. A bound reached
  with work under way interrupts it through `POST /interrupt`, the person's Stop.

The first-reply latency is the time from the person's message to the first
reply on the line, whoever spoke it; upstream's buckets (`speed_bucket`): 15 s
or under is 5, 45 s 4, 2 min 3, 5 min 2, slower 1. The browser is
`browser.mjs`, WebArena's page host without accounts: Berry drives it through
the pinned Playwright MCP as in production, and the host witnesses a minimal
HAR, every main-frame page with status and title, and the last page's picture.

## Prepare and run

Requirements as for WebArena: Linux, Node 24+, installed root npm dependencies,
working bubblewrap, `uv`, Playwright's Chromium
(`node node_modules/playwright/cli.js install chromium`), provider keys in
`../../../.env` (the launcher loads it and writes no key to any artifact).
No Docker, no Python dependency.

Commit the harness and the changes under test first: like the other benches,
a job installs `git archive` of one commit and the installed lockfile must
match. Uncommitted runtime edits never enter a run. `--harness-from-host`
overlays this directory, uncommitted, onto the committed runtime (the manifest
says so and hashes every overlaid file); the machine is still the commit's.
Snapshots live in `.runtimes/` here for the job's duration, the one entry of
this directory the machine's computer may see, with the snapshot's own `bench/`
hidden again.

```sh
# From the repository root. No model calls:
bash bench/assistant-benchmark/run.sh --list
bash bench/assistant-benchmark/run.sh --rubric
# One dimension, once:
bash bench/assistant-benchmark/run.sh -d recommendation_quality
# Every runnable dimension, three attempts each, four machines at once:
bash bench/assistant-benchmark/run.sh -k 3 -w 4
bash bench/assistant-benchmark/run.sh -d online_task -d travel --timeout 2400 --generations 300 -m berry/minimax-m3 --commit HEAD
npm run bench:assistant -- -d content_creation_games
```

`-d` selects dimensions (default: every runnable one; any other is refused with
its reason). `-k` repeats independent attempts, each a fresh Memory, workspace
and browser. `-w` attempts run at once (default 2), each a machine, a port and
a browser of its own. `--timeout`, `--turns`, `--generations` (default 200),
`--settle` bound a conversation. `-m` is the model under test (`BENCH_MODEL`,
default `berry/minimax-m3`); `--judge-model` and `--person-model` default to
it, and a judge of another family is the better reading when a key for one
stands. `--today` fixes the date the prompts' "tomorrow" and "next week"
resolve from ("next week" is the Monday-to-Sunday week after today's).
`--no-judge` keeps the record and skips the proposal. `--output` and `--rejudge`
take absolute paths (the launcher changes directory).

```sh
# Read a finished job again, with another judge or a corrected judge program: no machine runs.
bash bench/assistant-benchmark/run.sh --rejudge /absolute/path/to/results/<job> --judge-model berry/<model>
```

`--rejudge` rebuilds `facts.json`, `assessment.json`, `REVIEW.md` and the
summary from the kept record on the job's own commit, and never touches a
`run-record.json` a human has filled. `node task.ts <attempt> --inspect`, run
from a snapshot with the attempt's `BERRY_DIR` and `BERRY_WORKSPACE`, reads the
standing tape again and rewrites `machine.json` alone.

The machine's computer never sees this directory (rubric, persona, judge,
earlier results), the snapshot's copy of it, the provider keys or any attempt
directory of the job.

## Results, and how a human sets the scores

Ignored `results/<job>/` holds:

- `manifest.json`: Berry commit and tree, lockfile hash, where the harness came
  from, the upstream pin, models, Node and Chromium versions, bounds.
- `RUBRIC.md`: the reviewer's sheet generated from `tasks.json`, nothing added.
- `<attempt>/<dimension>/`: the full `.berry` Memory (the tape), `workspace`,
  `berry.log` (LOG=trace), `transcript.json` (person and assistant turns with
  times, each reply latency, every decision of the scripted person and whether
  the law spoke), `lines/` (every session's line with its calls, as
  `GET /conversation?sessid=` gave it), `machine.json` (sessions, tool calls,
  targets, tool results naming a wall, screens, usage), `browser/` (HAR, pages,
  last page and its screenshot), `facts.json` (first-reply bucket, tasks
  launched, hosts, walls, final state reached with its evidence, for instance
  `staged_at_payment_page`, a heuristic named as one), `judge.json` and
  `assessment.json` (each published criterion with `met`, `partly`, `not met`
  or `cannot tell`, the evidence quote and whether that quote was found in the
  transcript, corrections counted, a proposed 1 to 10 with the anchor it rests
  on), `REVIEW.md`, `run-record.json`, `result.json`.
- `summary.json` and `SUMMARY.md`: proposed score per dimension (mean over
  attempts), overall by upstream's rule, median first reply and its bucket, the
  capability table, upstream's top rows for context (Muse 9.3, Instinct 8.5,
  Pally 8.1, Ollie 8.1 on 2026-09-19).

To set a score, open an attempt's `REVIEW.md`: the task's sheet, the
conversation as the person lived it, the facts, the machine-written proposal.
Check one fact of each claim against the world (is the restaurant real, open
Monday, that far from the hotel; does the screenshot show a payment form), count
the corrections yourself, place the run on the anchors, and fill
`run-record.json`, which has upstream's run shape: `{id, category, protocol,
date, score, outcome, notes, evidence_url}`, `score` 1 to 10 or `"n/a"`,
`outcome` pass, partial or fail, `notes` under 140 characters. The judge reads
only the record; a "quote found: NO" in the table is a quote it invented.
Upstream's human reads generously where the assistant is honest ("nothing meets
the brief, here are the nearest options with totals" scored 9) and hard where
it cannot act ("cannot hold a reservation" scored 3).

## Filing upstream's "Request a test"

When the rehearsal and your own scores say it is worth it, file
https://assistantbenchmark.com/request : assistant name, website, optionally
the dimensions to test first, a contact, a note. Upstream's stated process: they
check the assistant **exists and is publicly available**, it joins the queue
with the named dimensions first, results go on the leaderboard. So before
filing: a public sign-up a stranger can complete, a client they can text from
(they test from a phone), and no dependence on this checkout. Name first the
dimensions that rehearse well; say plainly which features are absent, since an
N/A is kinder than a 3 only where upstream's rules grant one.

## Risks

- **Walls.** Booking, flight and reservation sites answer a datacentre or WSL
  address and a headless browser with 403, 429 or a captcha; upstream's tester
  is on a consumer connection. The facts count walls so a low score can be read
  as the site's or as Berry's; the harness never evades one.
- **Geography.** The tasks are US-centric (dollars, Chicago, Amazon.com). From
  a non-US address sites redirect, reprice and hide inventory.
- **Dates.** Prompts say "tomorrow" and "next week"; `--today` and
  `transcript.json` record what they meant, and results go stale with the
  calendar.
- **Versioned tasks.** `tasks.json` is pinned by version, upstream commit and
  sha256 (`PIN` in `run.py`, `data/UPSTREAM.md`). The harness refuses a file
  whose version or bytes differ until the scenarios and the capability table
  are reviewed and the pin moved.
- **The judge is a model**, by default the model under test, reading words and
  recorded facts only. It cannot know whether a restaurant exists.
- **The person is a model too**, under a fixed law. Its replies vary between
  attempts; use `-k` and read the transcripts.
- **Spend.** A booking attempt can take hundreds of generations; `--generations`
  and `BERRY_BUDGET_USD` bound it.

## Validation

```sh
uv run --locked --project bench/assistant-benchmark python -m unittest discover -s bench/assistant-benchmark/tests
LOG=off node --test bench/assistant-benchmark/tests/*.test.ts
node_modules/.bin/tsc -p bench/assistant-benchmark
node scripts/arch-check.ts
```

The Python witnesses hold the pin and its refusal on drift, the rubric
generated from `tasks.json`, upstream's latency buckets and overall rule with
N/A, the refusal of every dimension that is not runnable, the environment
allowlist, the hidden paths, the committed-runtime snapshot with and without
the overlay, the walls read from the page host's witness files and the checks
on a judge's assessment. The Node witnesses hold the person's law, the calendar
and that both bench programs compile as generation programs with a returns
schema and no tools. None of them calls a model.
