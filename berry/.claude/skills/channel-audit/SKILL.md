---
name: channel-audit
description: Audit the harness as the model's sensorimotor system. The afferent channels carry the world and the machine's own state to a stateless model (receipts, the gauge, rejections, the window); the efferent channels carry its acts back (calls, arguments, Processor operations, the tool descriptions); the reflexes stand between them (walls, the reserve, salvage under a cut). Use when reading Terminal-Bench tapes for what the harness cost, when a tape shows waste without a visible failure, when deciding which channel a defect lives in, or before moving a budget constant.
---

# Channel audit

The model is a brain with no memory between generations: every generation
wakes knowing only what the body showed it. The body is the machine (the
record, the processor, the world layer); the world is the computer, its
processes and files, the network, the provider. Agent capability under a
clock is decided by the channels between them as much as by the brain, and
the channels are deterministic code, so they can be measured and fixed.
This skill is the audit of those channels. Load `aci-engineering` for the
attribution rule and the reader laws; load `kill-the-class` for the root-fix
discipline. This skill adds the anatomy, the laws per direction, the folds
and the procedure.

## The anatomy

| Channel | Direction | What it carries | Berry organ |
|---|---|---|---|
| Exteroception | afferent | what the world did in answer to an act: exit words, streams, the journal, liveness, replaced content | `world/computer-tools.ts`, `world/receipt.ts`, `world/process-attachment.ts`, `world/files.ts`, `adapters/computer/host-computer.ts` |
| Interoception | afferent | the body's own state before each generation: seconds and generations left, the pace, the closing stretch, live processes, the window's fill | `processor/gauge.ts`, the observation in `machine.ts`, `composition/governor.ts` (`pace`) |
| Nociception | afferent | pain with a road: the cut and its channel, the wall, the loop guard, a refused write, the last generation's call | `processor/processor.ts` (the reasons), `adapters/models/responses/responses-codec.ts` (`limit`), the refusals in every tool |
| Attention and working memory | afferent | what reaches the brain at all, in what spelling and order: the task in the system region, the observation at the tail, short references, folds, pictures by recency, the summary's place | `processor/compile.ts`, `processor/compaction.ts` |
| Motor map | efferent | what the brain believes its muscles do: tool descriptions, parameters, defaults, limits | the `definition` of every tool, `seed/*.md` for the residue |
| Motor path | efferent | the act itself: calls, arguments, Processor operations, the words | `adapters/models/responses/responses-codec.ts`, `processor/instruction.ts`, `processor/processor.ts` |
| Reflexes | neither | what the body does without the brain: the reasoning wall and its ceiling, the generation wall, the reserve, the return cycle, the compactor's admission, the released line, complete calls under a cut | `composition/governor.ts` (`walls`), `machine.ts`, `adapters/models/responses/responses-model.ts`, `processor/compaction.ts` |
| Instinct | neither | teachings for the residue no mechanism closes | `seed/*.md` |

## What a good afferent signal is

Five laws, each bought with a tape. An audit checks every afferent witness
against all five.

1. **A fact, not a verdict.** The signal states what the kernel, the shell or
   the provider said, in its own names; the brain judges. Liveness says
   "no CPU time since the last look; the youngest process, whiptail, is
   sleeping in n_tty_read, its stdin /dev/pts/0", never "stuck". A verdict
   in a signal is a classifier, and every classifier has a tape that
   refutes it (SWE-agent's 30 s kill loses compiles).
2. **In the brain's units.** Seconds and generations, not milliseconds and
   JSON; names, not ids; a 12-hex reference, not 64. The gauge speaks
   (f060cf4); the window speaks short (dc20d10).
3. **At the moment of decision, at the tail.** The observation rides the tail
   of every window, before the generation it governs, and nothing that
   changes rides the system region, so the cached prefix stands (the state
   rides the tail, af6f092; the prefix is stable, `tests/cache.test.ts`).
4. **With a road.** Every refusal and every rejection names the mending act
   in the same sentence: the journal road, the restore road, the road of
   parts, "decide in a few sentences, then act". A signal the brain can only
   escape by guessing shows on the tape as N identical retries.
5. **Complete.** Nothing the body knows is withheld: the receipt names the
   journal, a replaced write names what it replaced, the words a cut
   streamed rest as data, the calls that arrived whole before a cut are
   made, the cut names its channel. A withheld fact shows on the tape as a
   probe the brain had to make itself.

## What a good efferent channel is

1. **The motor map is true.** A description states what happens, including
   the defaults and the limits: past the wall the line goes on as a process;
   a file longer than a few thousand lines is written in parts; stdin on a
   released line reads to its exit. A map that omits a limit shows on the
   tape as an act that hits it (circuit-fibsqrt: a 95 KB argument lost).
2. **A partial act is never made; a whole act is never lost.** A cut argument
   is dropped and named, never repaired (a repaired cut says something
   else); a call that arrived whole before the cut is made; the argument
   text is the fact and the provider's status a label.
3. **Every act returns exactly what happened.** The receipt is the brain's
   only memory of its own act: the exit words, the bytes, the wall, the
   survivors, the cursor. A receipt that blesses what did not happen
   teaches a false world.
4. **One gesture per intent.** Two paths for one idea make the weaker path
   the workaround generator (run merged into bash; set_base removed; the
   character wall dropped under a clock).

## Reflexes

A reflex is the body's act without the brain: it must never fire within
normal motion, and its recovery must be measured.

- **The wall stands above the pace**: the reasoning wall is never below the
  machine's median generation; under a clock it is the share of what
  remains, under a ceiling that is a fold's number (b182a2e).
- **The reserve is measured**: the constant plus the median generation; a
  tool's wait is bounded by the remaining clock less the reserve.
- **The compactor is admitted under the clock**: only while the remaining
  clock covers the reserve and one more generation.
- **Salvage**: complete calls under a cut are made; the cut rests as data;
  the wall releases the line rather than killing it.

Two folds decide every reflex: the distribution of what productive
generations needed (the wall must stand above their p99) and what the
generation after the reflex did (productive, and how long).

## The procedure

1. **Fold the round.** From `bench/terminal-bench`:
   `python3 folds/trace-folds.py results/<job>` (per trial: commit, verdict,
   generations, the closing line and what followed, overrun, cache, drops,
   walls, released lines and stdin follow-ups, the second look, probes and
   leaks, batch spreads, loop refusals, read_file chains);
   `python3 folds/generation-folds.py results/<job>` (hidden time and output
   size of productive generations, cuts by channel, walls, the generation
   after each); `python3 folds/setup-gap.py results/<job>` (harbor's phase
   against the machine's span). Append the tables to
   `research/tb21-folds-<date>.md`.
2. **Pick the tapes.** Every failed trial, and for each regression the
   passing trial of an earlier round on the same task. A tape is
   `results/<job>/<trial>/agent/berry/`: `berry.log` (the trace at
   LOG=trace), `.berry/` (the record: `blocks/`, `heads/`, `journal/<process>/`
   with `launch`, `out`, `err`, `pid`, `exit`), `instruction.md`; the
   verdict and the verifier's words in `result.json` and `verifier/`.
3. **Timeline per tape.** Where the seconds went: per generation the
   remaining clock at admission (`machine.model`), the model's time
   (`machine.model.end`), the tool's time (`computer.launch` to
   `computer.exit`, `machine.tool.begin` to `machine.tool.end`), walls and cuts
   (`model.stream.end` with `end` other than `response.completed`), released
   lines (an exit later than the tool's end), compactions
   (`machine.compaction`), the second look (a second `world.run.begin`).
   `scripts/window.ts` folds the record into the exact window each
   generation received when the words matter.
4. **Witnesses by channel.** Every wasted generation, detour, repeat, probe
   and confusion is a witness even when nothing failed. Place each on the
   anatomy with the symptom table below, and name the law of the direction
   it breaks.
5. **Attribute.** Model (stochastic, absorbed not fixed), harness (owns by
   default: if the model behaved reasonably given its inputs, the defect is
   here), seed (only when the harness already tells the truth and the
   vocabulary was missing at the point of use). A seed sentence that
   compensates for a channel defect is a patch.
6. **Fix by invariant, with a manifest.** One law in one sentence, built
   once, no duplicate path, no constant moved without its fold; the words of
   a signal follow the five afferent laws; a reflex follows the two folds.
   Before the change, write its manifest in the plan: the evidence (the tape
   and the fold), the hypothesis, the owner and the law it changes, the
   expected benefit, what is at risk (the behavior the change could break,
   and the tape that would show it), and the decisive experiment with its
   criterion declared before the run. Pin the change with a test named after
   the class it kills. Execution, expectation and success are three facts:
   a signal states one of them and never infers another.
7. **Gate and measure again.** Typecheck, arch-check, the full suite,
   core-eval, no Cyrillic; commit; then the paired round: the first twenty
   plus the failing set, the job's commit pinned (`BENCH_COMMIT` in
   `run.sh`), the folds before and after on the same tapes. One repetition
   detects only conspicuous changes: between rounds f and g three tasks of
   twenty flipped on near-identical code, so a change smaller than four
   tasks needs k=3 (`-k 3`) and a paired, per-task reading, with the margin
   declared before the run; hold at least one task family out of the design
   loop, and report all-repeats success beside any-success.

## Symptom table

| On the tape | Channel | Suspect |
|---|---|---|
| N identical retries after a rejection | nociception | the rejection has no road, or names the wrong channel (a reasoning cut described as a call) |
| polls and probes of a running line (`which gcc`, `ls archives`) | exteroception, interoception | liveness withheld; the released line not read to its exit by default |
| a line's silence read as the line's fault | exteroception | the silent wall not named (a holding stage, buffering) |
| bytes retyped from a receipt | exteroception | the journal road not named, or the stream not addressable |
| the task lost after a compaction; a hallucinated task | attention | the task not pinned in the system region |
| a cache hit rate that drops between consecutive generations | attention | something mutable in the system region or the prefix; pictures whole in every request |
| a generation cut at the output limit with nothing visible | reflexes | the reasoning wall above the output limit (the ceiling missing or too high) |
| a wall that fires on ordinary generations | reflexes | the wall under the pace |
| a run ending after the deadline | reflexes, interoception | the reserve unmeasured; the wait not bounded by the clock; the wrong clock (wall clock slews) |
| a summary that rewrote the deliverable | attention, motor map | the compactor holding the computer (declare `surface: record`) |
| an argument lost at N characters | motor map, motor path | the limit absent from the description; the road of parts absent from the cut |
| a repaired call that wrote a truncated file | motor path | a cut inside a string repaired |
| a second path to the same act | motor map | one gesture per intent broken |
| an act blessed that did nothing | exteroception | the receipt states the hope, not the fact |
| a probe of `/tests` or `/logs/agent` | instinct | the brain lost; not a channel defect unless the task pin or the receipts withheld what it looked for |

## The report

One file per tape under `research/tb21-audit-<date>/<task>.md` in the
standing format: task, verdict and the verifier's words; the timeline with
where the seconds went; the witnesses by channel with the law each breaks;
the fix by invariant and the fold that measures its class; what is the
model's. One consolidated table per round with the folds' numbers before and
after. The plan's decisions go to `research/harness-fix-plan-<date>.md`.

## Do not

- No classifier, threshold or auto-kill in an afferent signal.
- No constant moved without its fold's number; no fold without the tape it
  reads.
- No seed sentence for a harness defect; no description that states less
  than the mechanism does.
- No second path; no continuation of a cut argument; no repair inside a
  string.
- No mutable word in the system region.
- No verdict inferred from a mechanical predicate: a satisfied expectation
  is not success, a cut is not useless reasoning, an equal receipt is not an
  unchanged world, and "completed with visible output" is not progress.
