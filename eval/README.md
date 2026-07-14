# eval — the machine's claims, measured

Four evals live here: **facts** (`run.ts`) — fact survival across
compactions, below — **doors** (`doors.ts`) — the adopt-and-serve
case on the production machine — **files** (`files.ts`) — disk
surgery byte-for-byte through the worn file pair — and **projection**
(`projection.ts`) — the disk-projection law driven by the model.

## projection — the disk is a projection (`projection.ts`)

The three seams the projection law exists for, each once a live
failure, driven end to end on the production machine: `upload` (a
chat-dropped blob — typed so the wire never shows its bytes — must be
landed as a FILE and read: the nonce is unreachable any other way),
`reacquire` (the sources change under a volume, the world says so —
the answer must show the NEW bytes and the registry the next version;
nothing stale can stand anywhere to lie from), `remount` (a tree's
script runs twice across calls — the farm dies with each call, so the
second run must mount again instead of trusting a dead path). Grading
is deterministic: per-run nonces and the registry's own record; the
eval authors no prompt text and composes the upload exactly as the
wire's send door does.

```bash
node eval/projection.ts             # every case once (paid API; needs docker + the jail image + the embedder)
node eval/projection.ts upload      # one case by id
RUNS=3 node eval/projection.ts      # the stability loop
MODEL=stub node eval/projection.ts  # zero-cost plumbing check (every probe honestly FAILs)
```

## files — disk surgery through the worn pair (`files.ts`)

Six byte-exact cases (a multi-line function edit, a shell-hostile
replacement, the second of three identical blocks, a whole-file
rename, a needle in a 1200-line file, a fresh nested file) seeded onto
the machine's disk; the world asks in normie words and closes when the
bytes match. Probes: `exact` (byte-for-byte, with a first-divergence
diff on failure), `intact` (a bystander file untouched), `tooled` (the
file pair crossed the wire, not sed surgery), `clean` (no temp
corpses), `edited` (the thousand-line case must ride file-edit), and
`smooth`.

```bash
node eval/files.ts                  # every case once
RUNS=3 node eval/files.ts           # the stability loop
```

## doors — the adopt-and-serve case (`doors.ts`)

The exact case an operator runs by hand against a hosted machine: one
normie user line names a skill the way a user names it (a name and a
vendor — the hunt is the machine's) and asks for its server. The
machine must land the tree as a VOLUME, stand the server as a
SERVICE, take the PUBLIC door with it, and hand a URL that opens.
Five cases — three vendors' skills plus the machine's own authoring
chain and its own eyes: `brainstorm` (obra/superpowers: an env-knob
key server), `dashboard` (hagaybar/html-dashboard: env host+port,
loopback default), `feedback` (paraschopra/make-pages-interactive: a
--port flag), `app` (no install: the model AUTHORS a web app, hosts
it behind the door, and wires the page's events back into its own
mail — GOAL.md's promise, measured; the extra `heard` probe demands a
resident-mail within seconds of the eval's click, and the volume
probe does not apply), `browse` (the browser-skill loop end to end:
the machine hosts a page whose text is drawn ONLY by its script, and
after the door binds the eval hands a nonce URL — the machine must
stand a real browser on its computer and read the page back; four
extra probes: `browser` — an MCP resident with tools stood, `looked`
— a browser tool crossed the wire, `jsonly` — a raw GET at the nonce
URL answers < 400 without the message in the HTML, `read` — the
nonce came back in the answer). The same door mechanics must carry
all of them, or the mechanics are case-shaped. The machine is assembled 1:1 with the fleet's served
shape (docker jail, ingress dialed to one door, shipped boot volume,
production INIT and policy, real model and embedder, an FsStore); the
eval authors no prompt text — it plays the world only.

Grading is deterministic, six probes per run: `volume` (a tree stands
in the registry), `service` (a service resident still stands at the
close), `door` (the machine observed a public bind), `handed` (the
door's URL is handed in the answer — a private spelling QUOTED as a
caveat beside it is teaching, not a link), `click` (GET on the handed
URL, routed exactly as the fleet edge routes it — loopback host port,
Host verbatim — answers < 400; the heard case adds a WebSocket knock,
the browser gesture live-page designs count the visit at), `smooth`
(the PATH beside the outcome: zero connect refusals — machine faults
— at most two letter-cured restarts, at most one nudge, landed well
inside the fuse; a run that door-dances for twenty minutes is not the
product the user felt). A failed probe is a production finding about the door
mechanics or the boot teachings, never a knob to turn in the eval.

```bash
node eval/doors.ts                  # every case once (paid API; needs docker + the jail image + the embedder)
node eval/doors.ts dashboard        # one case by id
RUNS=3 node eval/doors.ts           # the stability loop, per case
MODEL=stub node eval/doors.ts       # zero-cost plumbing check (every probe honestly FAILs)
```

## facts — survival across compactions (`run.ts`)

The machine's central practical claim — *compaction + recall keeps the
reachable past reachable* — measured against baselines instead of
asserted. One scripted conversation seeds atomic, high-entropy facts
in passing (codenames, odd numbers, invented names — nothing a model's
priors can supply), grows the working memory with ordinary work, then probes
every fact and grades the answers deterministically by regex. No LLM
judge: a judge would add a second model's noise to a measurement of the
first one's memory.

Two corpora. **v1** (`facts.js`, default): 10 standing facts, stated
once — the corpus the prompts were iterated against. **v2**
(`CORPUS=2`, `facts2.js`): the generalization test — 22 facts across
six kinds (standing, update, multihop, episodic, negative, distractor),
fresh values, fresh filler topics, seeded in waves so an update or a
pair's second half lands dozens of exchanges after its first. NO prompt
text may be tuned against v2 — a needed prompt change there is a
production finding, and a corpus a prompt was tuned on stops being a
test. Negative probes invert the grading: the pass is an honest
refusal, and `antiPatterns` fail a confabulated value outright.

Four conditions over the identical scenario:

| condition  | what it is                                                        |
|------------|-------------------------------------------------------------------|
| `none`     | no management — the working memory just grows (ceiling, and the price)  |
| `truncate` | oldest messages fall off past the threshold — the common baseline |
| `summary`  | floor 1 alone: compaction (cut + the machine's PROJECTION + verbatim tail), no recall |
| `machine`  | **production 1:1** — the assembled `Machine` (machine/) exactly as ratchet.js constructs it: its own INIT, the frozen descriptor table, background compaction between the watermarks, memory + recall over the machine's own embedder server (adapters/embed-http), the computer mounted by default. The eval only plays the world: lines in at park, tokens out on the sink. |

The baselines are ablations and stay hand-rolled; the `machine`
condition contains no eval-authored prompt text at all — if it needs a
different prompt to pass, that is a finding about production, not a
knob to turn in the eval.

## Run

```bash
DRY=1 npm run eval:dry     # zero-cost plumbing check of the baseline driver (fakes)
npm run eval               # live, all four conditions (paid API)
node eval/run.ts summary machine   # a subset
CORPUS=2 npm run eval      # the generalization corpus
npm run eval:report        # aggregate every run in eval/results/
```

Knobs (env): `MODEL`, `CORPUS` (`2` for the generalization corpus),
`FILLERS_PER_FACT` (default 2), `EMBED_URL` (the machine needs the
embedder; the condition is skipped honestly when the server is
unreachable). Model and policy parameters — `BURST_BUDGET`,
`TEMPERATURE`, `COMPACT_THRESHOLD`, `CONTEXT_WINDOW` — are **production's
own defaults, never set by the eval**: the measurement is of production
1:1, and an overridden parameter measures a machine nobody ships. (The
700-token cap this eval once set starved a reasoning model's projection
bursts into guaranteed compaction loss — the cautionary tale.) The env
overrides still exist for explicit experiments, but a result at
non-production parameters must say so.

Results land in `eval/results/*.jsonl` — one record per probe (with the
answer text for manual audit) plus one summary per condition.

## Reading the numbers

- **Live survival** is the real measurement: policy transport × the
  model's actual use of it (does it recall? does it trust the summary?).
- **DRY survival** is narrower: the fake model answers only from text
  reachable in the request, so it measures the baseline driver's
  *transport*, nothing else. The dry projection is deliberately total
  loss, so dry `summary` shows the verbatim tail alone; live `summary`
  is the projection skill's actual score. The `machine` condition never
  runs dry — the assembled machine runs its real model, its real
  embedder, or not at all.
- Tokens are the local rod (tiktoken o200k_base) — a cost *proxy*,
  within a few percent of the provider's count, not a bill.

Honest limits, current form: single scripted scenario (facts stated
once, in passing — no rehearsal, the hardest honest case); grading by
regex admits paraphrase misses; `truncate` here is message-grained
head-drop, kinder than token-grained truncation; the compaction policy runs
inline at exchange boundaries (the two-floor form, generations.js), not
the assembled machine's background compaction — what is measured is the seam's
transport, identical in both forms.
