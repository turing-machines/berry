---
name: seam-audit
description: Audit the seam between the deterministic harness and the stochastic model on a round's traces, passing ones included. Every generation is classified by what decided it — a ritual, a reading after an act, a chain with no choice in it, a refused prior, a blind probe, a loop, or a real decision — and every class but the last names a mechanism. Use when asked what to move from the model to a mechanism, where to grow a mechanism along the model's priors, where to fold several tool calls into one call or one receipt, or which afferent or efferent signal to fix. The output is a ranked list of mechanisms with the generations each saves, measured on the traces.
---

# Seam audit

The model decides; the body does everything else. A trace is a line of
generations, and a generation is bought at a fixed price whatever it
carries: on WebArena (2026-09-16, 693 generations) 4.1 s before the first
token plus 6.9 s per thousand output tokens, with 89 % of the input served
from the prompt cache, so the window's size cost no time and the count of
generations was the only lever. The seam is the place where the body hands
the model a situation and takes back an act. A seam is efficient when the
generations are decisions and nothing else: no generation spent on what the
body knew, could have done, or could have carried in the receipt before it.

Efficiency of a trace = decisions / generations. A passing trace at 15
generations with 6 decisions is a seam defect nine generations wide, and
the audit reads passing traces for exactly that reason.

## The one question, seven verdicts

For every generation ask: **given what the window showed, could a
deterministic mechanism have produced this act, or made it unnecessary?**
The answer is one of seven classes. Each class names its mechanism; only
the last is the model's.

| Class | On the trace | The mechanism | Berry organ |
|---|---|---|---|
| **R ritual** | the same act at the same place in nearly every trace (load the skill, open the browser, take the first snapshot) | the body makes the act itself before the first generation, and its receipt stands in the window as the machine's own invocation | `Composition.prelude`, `World.settle`, `Machine.settle` (a run with no generation admitted) |
| **A reading after the act** | a call whose only purpose is to see what the last act did (a snapshot after a click, a read of the file just written, a look at the process just spawned) | the act's receipt carries its consequence: the page after the click with what changed, the file's address, the process's state | the tool's receipt (`world/*.ts`, `seed/mcp/client.ts`) |
| **C chain** | B follows A with arguments computable from A's receipt and no choice between them (open then snapshot; connect then catalog; click then the row count; N reads of N pages one per generation) | one call returns what the chain would have; or A's receipt includes B's answer; or the call takes a list where the prior sends one at a time | the tool's contract and its receipt; never the site's procedure |
| **P refused prior** | the reader refused a shape the model's prior produces, and the next generation repeats the act (words before the JSON; `ref` where the tool wants `target`; a fenced value; arguments the router lost) | the reader is total: it reads the prior's shape and states what it did; a mechanical repair is performed, never asked for | `processor/processor.ts` readers, the model dialect (`adapters/models/*`), the tool's argument reader |
| **B blind probe** | the model searches or guesses for a fact the body holds (did the page change; how many times was it read; what does this computer host; where did the file land; did the process exit) | the body states the fact where the model looks: in the receipt, in the observation, in the refusal | `seed/mcp/client.ts` (`page`, `readings`), `world/receipt.ts`, `processor/gauge.ts`, the observation in `machine.ts` |
| **L loop** | repeated readings of a state that did not change, each a generation | a counter as a fact, never a verdict: "7 calls have read this page since it last showed a change, at call 12" | the receipt or the observation |
| **D decision** | a choice among alternatives from true facts: which filter, which product is the one named, what the answer is | the model's; count it | — |

A wrong decision on true facts is **D**, not a seam defect: the model's, or
the deployment's vocabulary (its contract). A decision made on a false or
withheld fact is **B**: the body lied or kept silent, and the fix is the
signal.

## Grow the mechanism along the prior

The model's habits are its priors: one call per generation; a typed URL
where a click would do; `evaluate` for data and the snapshot for structure;
a snapshot after every act; a sentence of narration before the value;
keyword search over a grid. A prior is not a fault to instruct away. It is a
specification for the mechanism, and there are three ways to grow along it,
in this order:

1. **Accept the prior's shape.** The reader takes what the prior produces
   (the trailing JSON is the return, the words before it are notes; `ref`
   and `target` name the same thing) and states what it read.
2. **Make the prior's move cheap.** One call does what the prior does in
   three: the open returns the page; the click returns what changed; a read
   takes a list of pages.
3. **Make the prior's move unnecessary.** The receipt carries the fact the
   prior would go and look for, so the next generation is a decision.

A seed sentence against a prior is a patch: it costs generations of
forgetting, it is not in the window after a fold, and the prior returns.
Write the sentence only for a residue no mechanism closes, and say in the
sentence what the mechanism now does, so the model uses it.

## Compress the trace, not the window

Under a cache the window is nearly free and the generation is not. So:

- Fold **calls**, not bytes: a receipt may be large when it saves the
  generation that would have read it (a 96 KiB page inline beats a 4 KB
  preview plus a snapshot generation; measured, not assumed).
- One call per **concept of the body**: page, file, process, connection.
  Never one call per concept of the site (a "filter the orders grid" tool is
  the site's procedure and belongs to the model's decisions or to the
  deployment's own tools).
- A list where the prior sends singletons: the machine admits several calls
  per generation, and the model sends one; a tool that takes a list of
  targets reads N pages in one generation without asking the model to
  change its habit.
- The body's own acts land in the record as the machine's receipts, in the
  window, never silently: what the model cannot see it will do again.

## The signals, both directions

Afferent (the world and the body's state reaching the model): a fact, not a
verdict; in the model's units; at the tail, at the moment of decision;
with a road when it refuses; complete, nothing the body knows withheld.
Efferent (the model's act reaching the world): the tool description is
true to the mechanism, including its limits; a whole act is never lost and
a partial one never made; the receipt is the model's only memory of its
act and states what happened; one gesture per intent.

The seam defect of a signal shows as a class above: a withheld fact as
**B**, a refused shape as **P**, an incomplete receipt as **A**, a
description that hides a limit as a repeated act at the limit.

## Measure first

1. **The cost model of a generation**, per provider: fit
   `ms = a + b·input_tokens + c·output_tokens` over the round's
   `model.generate.end` records (`usage`, `ms`), and read `cachedTokens`.
   With a cache, `b ≈ 0` and the lever is the count; without one, the
   window's bytes are a second lever and superseded receipts fold to their
   address. Never decide between the two by taste.
2. **The wall split**: model, tools, harness (sum of `model.generate.end.ms`,
   sum of `machine.tool.end.ms`, the rest). Harness above a few percent is a
   defect of its own.
3. **Per tool**: count, total, median, p90 (`machine.tool.begin/end` paired
   with the names in `processor.output.invocations`), and the result size.
   A fixed cost per call (a server's post-action wait) is a chain's price.
4. **The sequences**: per task the list of tool names in order, from
   `processor.result` events; adjacency rules give the first draft of the
   classes (snapshot after an action → A; open then snapshot → C; the same
   reading tool three times without an action → L; a rejection followed by
   the same act → P; `find`, `ls`, `ps`, `docker` on the host → B).
5. **The words**: the class of a generation is settled by reading it, not
   by the rule. Replay the window with `scripts/window.ts <task>/.berry
   --outputs` and read every generation of every trace, passes included.

## The procedure

1. Fold the round: every trace, every generation, the four measures above.
2. Classify every generation; keep the table per task: total, D, and each
   other class with its seconds.
3. For each class with weight, name the mechanism: the organ, the law in one
   sentence, the generations it saves on these traces, what it could break
   and the trace that would show it, the test that pins the class, and the
   decisive experiment: the same tasks on the new commit, generations and
   passes counted, the margin declared before the run.
4. Rank by generations saved per unit of work. Build from the top. A
   mechanism that saves under one percent of generations waits.
5. Run the paired round; fold again; the classes that remain are the next
   audit's input. A class that did not shrink was misattributed.

## Worked classes (WebArena, 2026-09-16, 34 traces)

- **R** 105 of 693 generations: load, open, first snapshot in 31 of 34
  traces → the prelude; verified at 0 of 3 on the next round.
- **P** 22: words before a schema-valid JSON refused → the trailing value is
  the return, the words its notes; verified at 0 refusals.
- **A** 31: a whole-page snapshot after a click whose reply carried the
  page → the reply names what changed (URL, title, lines added and removed);
  verified at 1 of 8 traces.
- **L** 49 generations in one task reading an empty list → readings counted
  in the receipt.
- **B** ~40 generations in two tasks hunting the store's database on the
  host → a fact of the deployment stated in its contract; a general body
  would state what it hosts.
- **C** open then snapshot, connect then catalog: folded by the prelude's
  receipts; N review pages read one per generation remain (a list argument
  is the next mechanism).
- **A** on another site (Postmill, 2026-09-17, 6 of 9 traces): the server's
  click ran, its 5 s wait for the navigation after it did not, and it answered
  an error; the model read the page again. First fix: the client read the
  page and appended it with a note beside the server's error text; 5 of 8
  traces still read the page again, because the reply *led* with the error.
  Second fix: the reply *is* the page after the act, the timed-out wait its
  note. The signal's order is part of the signal: what the reply leads with
  is what the model acts on.
- A prelude's first run found a lifetime law: a connection's process lived
  as long as the run that made it, not the connection. A mechanism that
  moves an act before the first generation exposes every lifetime tied to
  a run.

## Do not

- No instruction where a mechanism can stand; no mechanism the model cannot
  see in its receipt.
- No verdict in a signal ("stuck", "done"); counts and facts only.
- No site knowledge in the harness; the site's procedures are the model's
  decisions or the deployment's contract.
- No byte counting where the cache pays; no generation counting where it
  does not. Measure the cost model first.
- No fix from one trace: the class count across the round decides.
- No repair of a partial act; no mask of a refusal as success.
