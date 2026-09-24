---
name: seam-audit
description: Audit the seam between the deterministic harness and the stochastic models on real traces — benchmark rounds and product tapes (chat, tasks, calls), passing ones included. Every generation, the machine's own classifiers and compactors too, is classified by what decided it; every class but the decision names a mechanism. Use when asked what to move from the model to a mechanism, where to grow a mechanism along the model's priors, where to fold calls into one call or one receipt, why a trace spent more generations, seconds or tokens than its decisions needed, or which afferent or efferent signal to fix. The output is a ranked, measured plan of mechanisms and the paired round that proves them.
---

# Seam audit

The model decides; the body does everything else. The seam is where the body
hands a model a situation and takes back an act. A trace now holds several
models — the chat, the tasks it launches, a live voice model, the machine's
own classifiers and compactors — and each has a seam with the body; through
the body they have seams with one another (a request passed down, a return
delivered up, a verdict on a return). A seam is:

- **efficient** when every generation is a decision: nothing spent on what the
  body knew, could have done, or could have carried in the receipt before it;
- **correct** when every act is read as the act it was, and reaches its sink
  as that act;
- **cheap** when a decision that needs no generative model is made by
  something cheaper — a mechanism, or a classifier.

Efficiency of a trace = decisions / generations. A passing trace at 15
generations with 6 decisions is a seam defect nine generations wide: the audit
reads passing traces for exactly that reason, and reads all of them.

## Measure first: the cost model decides what a lever is

Fit per round and per route, never reuse: `ms = a + b·uncached_input +
c·output` over `model.generate.end` (`ms`, `usage` with `cachedTokens`), and
money = uncached input × rate + cached input × cached rate + output × rate
from the catalog. Then decide the lever by the numbers, never by taste:

- **Under a cache the count of generations is the lever.** WebArena
  (2026-09-16, 693 generations): 4.1 s fixed + 6.9 s per 1 000 output tokens,
  89 % of input served from the cache; the window's size cost nothing.
  Rounds 24–26 on the same code: 7.1 s + 4 s per 1 000, cache 83 %. The
  constants drift by route and host — refit every round.
- **Fresh bytes are paid once, as prefill.** Raising the reply bound from 48
  to 256 KiB cut no generations (17.4 vs 18.8) and raised seconds per
  generation from 5.0 to 6.5, with windows at 187–258 K tokens; measured, the
  bound settled at 96 KiB. "Fold calls, not bytes" holds up to the measured
  bound and no further.
- **A route that loses the cache makes bytes a lever again.** A router that
  spreads one conversation across hosts misses the cache unless the request
  pins it (a cache key, a session header). Read `cachedTokens` per route
  before any decision about window size.
- **Money can dominate where seconds do not.** One task's completion checks
  ran 63 times and consumed 14.46 M input tokens.
- **The wall split**: model, tools, harness (sums of `model.generate.end.ms`,
  `machine.tool.end.ms`, the rest). Harness above a few percent is a defect of
  its own. Per tool: count, total, median, p90, result size; a fixed cost per
  call (a server's post-action wait) is a chain's price; a batch of calls
  waits for its slowest member.

## The one question, ten verdicts

For every generation ask: **given what its window showed, could a
deterministic mechanism — or a cheaper classifier — have produced this act,
made it unnecessary, or read it correctly?** Each class names its mechanism;
only D is the model's.

| Class | On the trace | The mechanism |
|---|---|---|
| **R ritual** | the same act at the same place in nearly every trace (load the skill, open the browser, the first snapshot) | the body acts before the first generation; its receipt stands in the window as the machine's own invocation (`Composition.prelude` → `World.settle` → `Machine.settle`) |
| **A reading after the act** | a call whose only purpose is to see what the last act did (a snapshot after a click, a read of the file just written) | the act's receipt carries its consequence, and LEADS with it: the page after the click, the file's address, the process's state; a side note (a timed-out wait) follows it |
| **C chain** | B follows A with arguments computable from A's receipt and no choice between them (open then snapshot; connect then catalog; N pages read one per generation) | one call returns what the chain would have; A's receipt includes B's answer; the call takes a list where the prior sends singletons |
| **P refused prior** | a shape the model's prior produces was refused and the next generation repeats the act (words before the JSON; `ref` where the tool wants `target`; a fenced value; arguments the router lost) | the reader is total at the ONE admission point — the tool's schema and the Processor's admission, the dialect for the provider's own damage — and states what it read; a mechanical repair is performed, never asked for |
| **M misread act** | the act was read as another act: words that end a turn taken as the task's return (a mid-work note or a plan delivered as the result), a status reply taken as an ending, a JSON head the router filed under reasoning read as prose, a subject spelled like a reference that silently skipped a check | the act's kind is read from structure — a call, a declared return, a terminal status — never guessed from words; the door that judges an act logs which checks ran and, for each that did not, why |
| **B blind probe** | the model searches, guesses or asks the person for a fact the body holds (did the page change; where did the file land; what does this computer host); or decides on a false or withheld fact | the body states the fact where the model looks: in the receipt, the observation, the refusal (`seed/mcp/client.ts` `page`, `world/receipt.ts`, `processor/gauge.ts`) |
| **K carried by value** | the model retypes or paraphrases what the body holds by address: a request relayed in the delegator's words, a report copied into a message, bytes retyped from a receipt | the body binds the fact by address at the seam — the person's words derived from the record, links as addresses; the model adds only what is its own |
| **L loop** | repeated readings of a state that did not change; or the machine's own loop — a checker refusing, a router re-asking — each costing a generation | for the model: a counter as a fact, never a verdict ("7 calls have read this page since it last showed a change, at call 12"); for the machine: a terminal bound, and a refusal only on a machine-held ground it names |
| **X lost generation** | a generation whose output never landed or was redone: a wall cut on silence while the provider buffered tool arguments, a router-damaged call dropped, a provider fault read as final, a native schema that locked tools out on some hosts | a reflex falls only on an observed fact; one retry policy for every model call; a route pinned to hosts that stream; no channel locks out an act the program needs |
| **D decision** | a choice among alternatives on true facts: which filter, which item is the one named, what the answer is | the model's; count it — then ask whether it needed a generative model at all (below) |

Attribution: a wrong decision on true facts is **D** — the model's, or the
deployment's contract. A decision on a false or withheld fact is **B**: the
body lied or kept silent, and the fix is the signal. A generation of the
machine's own program (a compactor, a classifier) is classified like any
other: fourteen compactor generations in one live run were a seam defect, not
bookkeeping.

**Which decisions need a generative model.** A choice among a few named
options on facts the machine holds — route this request, is this return done,
speak now — is a classifier's: about 0.4 s and 0.00002 USD against a
generation's seconds, proven on a fixture AT the machine's threshold, run by
the machine before the generation. Never a tool the generative model calls: a
triage tool cost a generation to fill its arguments and failed its scenario.
The classifier's seam obeys the same laws: bounded, grounded, and silent
failure is a defect (a check skipped because its subject was misspelled
admitted returns unchecked on 10 of 18 trips).

## Grow the mechanism along the prior

The model's habits are its priors: one call per generation; a typed URL where
a click would do; `evaluate` for data and the snapshot for structure; a
snapshot after every act; a sentence of narration before the value. A prior
is not a fault to instruct away; it is the mechanism's specification. Three
moves, in this order:

1. **Accept the prior's shape.** The reader takes what the prior produces and
   states what it read (the trailing JSON is the return, the words before it
   its notes; `ref` and `target` name one thing).
2. **Make the prior's move cheap.** One call does what the prior does in
   three: the open returns the page; the click returns what changed; one read
   takes a list of pages.
3. **Make the prior's move unnecessary.** The receipt carries the fact the
   prior would go and look for, so the next generation is a decision.

Three placement laws, each bought with a trace:

- **One admission point.** A miscalled tool is fixed in its schema or in the
  one admission law, never by a new check in a dialect, an adapter or a
  tool's body.
- **The signal's order is part of the signal.** A reply that led with the
  server's error and put the performed page second was read again in 5 of 8
  traces; the reply that IS the page after the act, the error its note, was
  read again in none. What a reply leads with is what the model acts on.
- **A capability the program holds will be used.** The chat was told work is
  a task's, yet listed the work skills: it did the work itself in 2 of 2
  requests (15 calls on the root, no task, no check). Remove the capability
  and let the wall checker refuse the combination; a sentence against it is
  a patch.

A seed sentence against a prior is a patch: it costs generations of
forgetting, it is gone after a fold, and the prior returns. Write one only for
a residue no mechanism closes, and say in it what the mechanism now does.

## Compress the trace, not the window

- **Fold calls, not bytes** — up to the measured bound: a receipt may be large
  when it saves the generation that would read it.
- **One call per concept of the body** — page, file, process, connection,
  session. Never per concept of the site: a "filter the orders grid" tool is
  the site's procedure and belongs to the model's decisions or the
  deployment's contract.
- **A list where the prior sends singletons.** The machine admits several
  calls per generation and the model sent one in 298 of 333 generations; a
  tool that takes a list reads N targets in one generation without asking the
  model to change its habit.
- **The body's own acts land as receipts** in the window, never silently:
  what the model cannot see it will do again.
- **A delegation passes by address.** The launch carries the person's words
  from the record (a chat once turned seven words into a 1 353-byte
  specification that titled the task and was judged in their place); the
  delegate's return is the message the person reads, never regenerated by
  the delegator.

## The signals, both directions

Afferent (the world and the body's state reaching the model): a fact, not a
verdict; in the model's units; at the tail, at the moment of decision; with a
road when it refuses; complete. Efferent (the act reaching the world): the
tool description is true to the mechanism, limits included; a whole act is
never lost and a partial one never made; the receipt is the model's only
memory of its act; one gesture per intent. The anatomy of these channels and
the reflexes between them is `channel-audit`; the attribution rule and the
reader laws are `aci-engineering`. A signal's defect shows up here as a
class: a withheld fact as B, a refused shape as P, an incomplete receipt as
A, a description that hides a limit as a repeated act at the limit.

## Reading the traces

- **Benchmark rounds.** `node scripts/seam-audit.ts [--story] <round dir |
  task dir>...` prints the class table and, with `--story`, one line per step
  with what the reply carried. Its rules know the browser tools and walk the
  root line only: they draft the classes, reading settles them.
- **The exact window** a generation received:
  `node scripts/window.ts <.berry dir> --outputs`.
- **Product tapes** (desktop, phone through the dev Cloud, staging) hold
  several lines — the chat's root and every session's tip. Read every line,
  never the root alone; read a call along call line → task line → chat line.
  The machine log answers most "why" before the record does: `machine.launch`
  (how a request was routed), `routing.classified`, `door.generation` (which
  checks ran and why the rest did not), `processor.return`,
  `processor.rejection` (with its cause), `machine.model.failed`,
  `model.retry`, `model.generate.end` (usage, output, finish reason).
- **A classifier's verdict** is replayed from its logged facts through
  `npm run eval:classifiers` with an ad-hoc fixture before its criteria are
  touched; a machine-held ground beats tuning a threshold or a wording.
- **A trace the reader cannot read** (a content filter refuses it) is listed
  as skipped, and the audit goes on.
- **Organ names drift.** Grep the current name before a plan cites a file.

## The procedure

1. **Fold the round.** List every trace (the report states coverage: N of N
   traces, M generations read), fit the cost model, the wall split, the per
   tool table, and each task's sequence of acts.
2. **Read every generation of every trace, passes included** — storyboard
   first, the window where the words matter — and classify it. One table per
   task and line: total, D, each other class with its seconds and tokens.
3. **Write a manifest per class with weight**: the organ; the law in one
   sentence; the generations, seconds and tokens it saves on these traces;
   what it could break and the trace that would show it; the test that pins
   the class; the decisive experiment with its margin declared before the
   run.
4. **Rank by saving per unit of work** and build from the top; a mechanism
   that saves under one percent waits. When the request says to fix,
   implement the plan whole; otherwise present it and wait for approval.
   Model-facing text goes into the seed, never into code.
5. **Run the paired round**: the same tasks on the new commit, at most thirty
   minutes (8–10 tasks, one per template family, at the bench's own limits),
   one heavy job on the host at a time. Fold again. A class that did not
   shrink was misattributed; a mechanism that cost more seconds or tokens
   than it saved is reverted, whatever it was meant to do.

## Worked classes

WebArena (2026-09-16/17):

- **R** 105 of 693 generations — load, open, first snapshot in 31 of 34
  traces → the prelude; 0 of 3 on the next round, median 15 → 11.5
  generations per task.
- **P** 22 — words before a schema-valid JSON refused → the trailing value is
  the return, the words its notes; 0 refusals after.
- **A** 31 — a whole-page snapshot after a click whose reply carried the page
  → the reply names what changed; 1 of 8 traces after. On Postmill the reply
  led with a timed-out wait's error and 5 of 8 still read again; the reply
  that is the page, the error its note: 0 of 7.
- **L** 49 generations reading one empty list → readings counted in the
  receipt.
- **B** ~40 generations hunting the store's database on the host → a fact of
  the deployment stated in its contract.
- **C** N review pages read one per generation → one call reads a list of
  pages with one function; in the same commit grids fold to their head and
  count and ride whole (64: 48 → 16 generations; 185: 49 → 23).
- **Paired round 27**: the same eight tasks, 143 → 91 generations, decisions
  90 %, P, A and C at zero.

Product tapes (2026-09-19/23):

- **M** a site task returned "the only error is a missing icon; I will take a
  screenshot to check" and it was delivered as the result — the third such
  tape → the check judges on machine-held facts: the task made things and
  its return named or linked none of them.
- **K** the chat's paraphrase judged and titled the task → the person's words
  derived from the record; the paraphrase rides beside them as elaboration.
- **L (machine)** one search checked 63 times for 14.46 M input tokens; a
  finished page refused 12 times and never delivered; four `task` calls
  refused by routing at shares 0.61–0.69 → a declared continuation resumes a
  model at most twice between waking inputs, the third stop is admitted as
  `unconfirmed`, and each refusal names the unmet question with the facts it
  read; a routing classifier that answered never refuses — below the
  threshold the request starts new work.
- **X** an idle wall cut 4 of 4 long generations while the provider buffered
  a tool's arguments: 256 s, 42 % of the task → the wall counts the wire's
  bytes; it falls only on observed silence. A window never compacted grew to
  297 K tokens until the provider refused it → a refusal of the window's size
  compacts and generates again, at most three times in a row.
- **D → classifier** triage as a tool cost a generation and failed its
  scenario → routing decided by a classifier before the generation, 87 of 87
  on its fixture at the threshold, about 0.4 s.
- A prelude's first run found a lifetime law: a connection's process lived as
  long as the run that made it. Moving an act before the first generation
  exposes every lifetime tied to a run.

## Do not

- No instruction where a mechanism can stand; no mechanism the model cannot
  see in its receipt.
- No verdict in a signal ("stuck", "done"); counts and facts only.
- No site knowledge in the harness; a site's procedures are the model's
  decisions or the deployment's contract.
- No byte counting where the cache pays; no generation counting where it does
  not. Fit the cost model first.
- No fix from one trace: the class count across the round decides.
- No repair of a partial act; no refusal masked as success.
- No loop of the machine's own without a terminal bound; no refusal without a
  ground it names.
- No generative decision a mechanism or a classifier can make; no copy where
  an address can travel.
