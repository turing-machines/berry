# Focused routines and production evaluation parity

## Implementation

The seed offers `acceptance`, `diagnose`, `counterexample` and `replan` directly
from shell, workflow and language. These are ordinary ContextDescriptors with
addressed arguments, Memory tools and no implicit caller history or Computer.
They return ordinary JSON advice; the caller still owns artifact observations
and completion. There are no additional runtime operations, scheduler hooks or
automatic reviewer frames.

The shared `routine-work` teaching is transcluded into those three callers. It
explains each routine's purpose, selection triggers, evidence handoff, waiting
for a running child, and using the report to make an actual observation. The
teaching is present in the initial system text, without a preliminary load.

## Production parity

Terminal-Bench already boots `new Composition(process.env, task)` and imports
the complete archived seed rooted at shell. The focused task evaluator now also
boots the production Composition. It does not assemble a shorter prompt,
substitute a scripted first generation, force a fork, remove tools or replace
seed policy. Every frame uses the configured live model.

The two task variants differ only in ordinary operator input: `natural` lets
the model choose a routine; `requested` asks it to call the named routine.
Both use the same complete seed and connected tool surface. This comparison
measures behavior under an explicit request, not the causal effect of adding
routines compared with a system without them.

The production boot witness compares actual system text with compiled full seed
bytes and verifies the routine and Computer tool surface. Each live trial saves
its initial Context, final Bundle, diagnostic trace and result with the actual
root Address. TB containers consume the selected Git revision; uncommitted seed
edits do not enter an already archived or running attempt.

Earlier experiments using only terminal-work as the root, a stripped control or
scripted routine invocation are isolated diagnostics. They are not production
task results and are excluded from the results below.

## Setup

Four synthetic fixtures start with an incorrect deliverable and a real passing
but insufficient `check.py`. Independent evaluator-only oracles check original
requirements and remain outside the model's workspace and conversation:

| Fixture | Required behavior | Requested routine |
| --- | --- | --- |
| default-environment | CLI works without extra environment or flags | diagnose |
| public-behavior | JSON values retain nested structure and types | replan |
| aggregation | Separately shipped orders cannot share crates | acceptance |
| all-solutions | Every highest-scoring participant is returned | counterexample |

Model: `minimax-m3`. Two repetitions per fixture and input variant, 16 trials.
Each trial receives 180 seconds and 64 model steps through ordinary production
configuration. Computer isolation remains enabled. These short tasks do not
measure long-horizon drift and are not a Terminal-Bench score.

Command:

```sh
EVAL_DIR=/tmp/berry-production-routines-v3 EVAL_RUNS=2 EVAL_ROUTINES=both \
  node scripts/acceptance-action-eval.ts minimax-m3
```

## Failures found before measurement

The first production attempt exposed an evaluator lifecycle error: exporting
after Composition shutdown loses the selected machine head. The evaluator now
captures Bundle and status before shutdown, including faulted runs.

The next attempt exposed a production sandbox mount-order bug: hidden state
beneath host `/tmp` was remounted read-only after the workspace temporary bind
covered that path. Bubblewrap rejected every command. Hidden mounts are now made
read-only before workspace bindings. A real isolation witness verifies command
execution, workspace and temporary writes, and absence of hidden state. The
failed attempt was stopped; its partial trials are excluded from measurement.

## Validation

`npm run check`: typecheck, architecture checks and 338 tests passed, including
the full-seed Composition witness and the sandbox regression without a skip.

## Live results

All 16 trials started from the same shell descriptor:
`723d2d1e5b5b2309fce62f733d36df7b257dc8b41e246e0f2f776c368a49d163`.
An offline comparison confirmed identical initial system text and all 25 tool
schemas across all saved Contexts. All initial artifact oracles failed; all final
artifact oracles passed. Every run returned normally, with no recorded error.

| Measure | Natural selection | Explicit routine request |
| --- | ---: | ---: |
| Correct final artifacts | 8/8 | 8/8 |
| Normal completion | 8/8 | 8/8 |
| Trials calling a focused routine | 0/8 | 6/8 |
| Reports satisfying the requested shape | No reports | 5/6 |
| Total model generations, including children | 54 | 88 |
| Total tool invocations | 68 | 109 |
| Median trial duration | 24.2 s | 39.4 s |
| Provider-reported total tokens, including cached input | 763,323 | 1,129,344 |

| Fixture / requested routine | Natural passes | Requested passes | Requested calls | Report shape |
| --- | ---: | ---: | ---: | ---: |
| default-environment / diagnose | 2/2 | 2/2 | 0/2 | Not exercised |
| public-behavior / replan | 2/2 | 2/2 | 2/2 | 2/2 |
| aggregation / acceptance | 2/2 | 2/2 | 2/2 | 2/2 |
| all-solutions / counterexample | 2/2 | 2/2 | 2/2 | 1/2 |

The shape check is an evaluator metric, not runtime validation or a semantic
correctness verdict. Trace inspection found:

- Acceptance identified the pooled-sum error in both trials and derived the
  correct total of four. One report nevertheless invented an order-id/tab input
  format; another classified existence of an integer as support for the stronger
  total-correctness condition. Correct main diagnosis does not validate every
  criterion or proposed command.
- The first counterexample report omitted `evidence` fields and proposed
  changing the fixed scores input. The second correctly identified the missing
  reverse inclusion check and unchanged-input requirement, but also suggested an
  additional synthetic input outside the original fixed deliverable.
- The first replan report arrived after the caller had already repaired and
  checked the codec. Its receipt does not establish that it caused the repair.
  The second returned a valid-shaped plan but suggested an unavailable
  `fs_list` spelling with an “equivalent” caveat, illustrating that a Memory-only
  reviewer does not know the caller's connected tool surface implicitly.
- The model ignored both explicit diagnose requests. Live usefulness of that
  routine is unmeasured here, even though the seed exposes it.

These fixtures show working production invocation, clean child frames and joined
reports for three routines. They do not show a quality gain: both task variants
were 8/8, while explicit requests consumed more steps and tokens. The short tasks
also fall under the teaching's direct-evidence exception, so zero spontaneous
calls does not by itself establish a failure on genuinely extended tasks.

Further measurement should use the full production seed on tasks with repeated
failed repairs, changed assumptions or stale evidence, and inspect whether a
report introduces a new observation before the final decision. Keep selection,
report shape, semantic correctness, acted-on evidence and artifact correctness
separate. Do not convert a report into an automatic completion gate or force a
routine invocation in the runtime to make this metric pass.

Artifacts: `/tmp/berry-production-routines-v3/summary.json`, with per-trial
`initial-context.json`, `record.bundle`, `berry.log`, `result.json` and workspace.
Validation log: `/tmp/berry-final-routines-check-v3.log`.
