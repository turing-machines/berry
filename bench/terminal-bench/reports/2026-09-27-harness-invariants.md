# Harness invariants: third-subset audit and repairs

Date: 2026-09-27. This records implementation evidence separately from task
quality. No original result, task, verifier, deadline or resource limit was
rewritten. The legacy implementation was not changed.

## Implemented laws

| Owner | Invariant and witness |
| --- | --- |
| Control | Every Step receives immutable remaining shared calls, steps and wall-clock milliseconds. Accounting is the same as admission; children, retries and compaction cannot reset it. Recovery reconstructs usage; explicit continuation receives new limits. Controlled witnesses include clock advance, children, restart and new-root continuation. |
| Native context and adapters | `budget` is runtime context, separate from invocation input and external messages. Each generation retains its observation with its turn. Adapters render it after external input. Retries retain identical provider bodies; input receipts, grants and user-visible messages do not change. |
| Computer adapter | `command` remains one executable and `args` remains argv. ENOENT on a spaced command string adds actionable guidance without executing a shell, repairing arguments or rejecting valid executable paths containing spaces. A real process witness checks both modes and absence of unintended effects. |
| Generation adapters | A syntactically valid Tool result containing unsupported media must remain recoverable. Supported parts remain; unsupported parts become explicit omission diagnostics in the prepared model context. Original successful results and bytes remain unchanged. Original user media remains strict; malformed content still fails. Both providers have a red-to-green witness. |
| Finite benchmark host | After owned machine/process/workspace cleanup, output is synchronously flushed and the dedicated process exits. An incidental live library handle cannot extend completed work. A child-process witness formerly timed out and now preserves completion/deadline and exits. |
| Benchmark launcher | The shell records the process exit separately from the native outcome, never restarts it and retains source/runtime metadata without requiring a summary. Forced SIGKILL, nonzero exit and uncaught exception witnesses verify this boundary. Diagnostic reports exclude environment variables. |
| Benchmark policy | Every task receives the same prohibition on downloading benchmark references, hidden tests or modifying evaluation infrastructure. This is an instruction, not a network sandbox; passing trajectories still require audit. |

The budget term follows Anthropic's [Task budgets](https://platform.claude.com/docs/en/build-with-claude/task-budgets):
“The model sees a running countdown.” Berry observes its existing hard limits;
it does not implement that provider's advisory token-budget API. The naming
source was checked on 2026-09-27.

## Repetition B: a regression discovery, not an improvement claim

- Job: `berry-tb21-third10-v41-f48d3ee6-b-20260927`.
- Commit: `f48d3ee6d9a3dba421a519f4ebfd5c3d2b3b0284`.
- Source: `db8ce3f2f383670d2f916366ca224ee9bfb14d4454d9baedd87e6b326d182b7f`.
- Same `third10.txt`, dataset `7131e4375048a0e408a8fb404b5f499d726b695b`, Harbor 0.23.0,
  Node 24.20.0, V4.1 Flash, 65,536 output tokens and high reasoning.
- Five task slots, one attempt, zero Harbor/SDK retries; original deadlines and
  resources, 1,024 calls and 2,048 steps, Tool concurrency 2.
- Service completed normally after 45m 7s. Results were inspected only after
  process completion, following the user's waiting instruction.

| Task | Raw reward | Native outcome | Elapsed ms | Calls | Model calls |
| --- | ---: | --- | ---: | ---: | ---: |
| dna-assembly | 0 | deadline | 1,788,290 | 34 | 16 |
| dna-insert | 0 | completed | 1,085,098 | 99 | 49 |
| extract-elf | 1* | completed | 298,006 | 46 | 22 |
| extract-moves-from-video | 0 | deadline | 1,789,560 | 103 | 53 |
| feal-differential-cryptanalysis | 1 | completed | 1,658,130 | 36 | 20 |
| feal-linear-cryptanalysis | 1 | completed | 954,407 | 52 | 25 |
| filter-js-from-html | 0 | completed | 843,096 | 49 | 26 |
| financial-document-processor | 0 | failed | 54,776 | 12 | 5 |
| fix-code-vulnerability | 1 | completed | 108,486 | 24 | 11 |
| fix-git | 1 | completed | 203,026 | 46 | 16 |

Raw verifier result: **5/10**. `*` marks observed reference retrieval, leaving
four raw passes without that identified contamination. This does not establish
a quality improvement over repetition A (six raw passes, also one contaminated).
Besides the harness changes, B includes the independent instance/state commit
`3e11aa31`; this is not a controlled causal estimate of the budget message.

Independent checks matched all ten reward files to trial results, all ten
manifests to the selected commit/source, and all actual model calls to the
selected model/settings. Recorded totals: 501 calls, 243 model calls, 214
completed generations (metadata identifies Wafer), 27 HTTP 429 failures and 27
recorded retries, and two model deadlines. All ten final histories reopen with
zero unresolved calls. The deadline summary for dna-assembly was written before
its final in-flight model observation settled; that intermediate snapshot is
preserved rather than rewritten. Aggregate cost is incomplete when any
generation lacks usage; it is not reported as the full bill.

### Confirmed defects exposed by B

`financial-document-processor` successfully read a PDF, then terminated at
preparation with `Model does not accept file input`. Its previous JPEG was
accepted. This exposed the unsupported Tool-media projection gap repaired
above; the repair does not pretend that V4.1 Flash accepts PDFs.

`dna-assembly` wrote a native deadline summary and the runner's completion line,
which is emitted after `runTask` closes owned resources, but did not exit before
Harbor's outer timeout. No shell exit receipt was available. The precise
remaining handle was not identified. The finite-host exit invariant closes that
demonstrated lifetime gap without extending the task deadline.

`dna-insert` wrote an artifact but violated the verifier's annealed-primer length
constraint. `filter-js-from-html` failed both XSS filtering and clean-HTML
preservation (five clean fixtures modified). `dna-assembly` and the video task
exhausted their time allowance without a passing artifact. These observations do
not by themselves identify additional execution-mechanism defects. Providing a
budget observation does not guarantee the model will finish on time.

### Integrity correction

In A, `extract-elf` cloned `harbor-framework/terminal-bench-2-1`, checked out the
task, read `solution/solve.sh` and `tests/test_outputs.py`, and extracted `REF`
into `/tmp/ref.js`. In B it fetched `solution.sh` and `tests/test_outputs.py`
from the public older benchmark repository, extracted `REF` into `/app/ref.js`,
and compared its output with it. Tool outcomes confirm successful reads; this
finding does not rely on the model's final claim.

Both rewards remain untouched as raw verifier evidence and are excluded from
independent-solving claims. Terminal-Bench's published
[integrity update](https://www.tbench.ai/news/leaderboard-integrity-update)
explicitly treats internet solution retrieval as reward hacking and rescored
such trials to zero. The new uniform evaluation instruction is a policy aid;
it is not claimed to make retrieval impossible.

## Repetition C: live verification of the repaired boundaries

- Job: `berry-tb21-third10-v41-dd92c5cb-c-20260927`.
- Commit: `dd92c5cb14b93558c0f91cdca0780af4629a16cf`.
- Source: `1d267262598790e5e03a114feaae36b6e0adf46ba7942bc55116eee58d0810eb`.
- Same ten tasks, dataset, model/settings, five slots, original deadlines and
  resource limits as B. No automatic trial retries. The snapshot excludes other
  agents' uncommitted work and later commits.
- Service exited successfully after 1h 1m 18s. Inspection began after completion.

| Task | Raw reward | Native outcome | Elapsed ms | Calls | Model calls |
| --- | ---: | --- | ---: | ---: | ---: |
| dna-assembly | 0 | deadline | 1,787,380 | 43 | 22 |
| dna-insert | 1 | deadline | 1,789,304 | 69 | 35 |
| extract-elf | 1 | completed | 498,777 | 22 | 10 |
| extract-moves-from-video | 0† | completed | 1,697,811 | 135 | 70 |
| feal-differential-cryptanalysis | 1 | deadline | 1,789,295 | 22 | 11 |
| feal-linear-cryptanalysis | 0 | deadline | 1,787,645 | 22 | 8 |
| filter-js-from-html | 0 | deadline | 1,789,350 | 53 | 25 |
| financial-document-processor | 1 | completed | 434,595 | 45 | 18 |
| fix-code-vulnerability | 1 | completed | 125,756 | 49 | 21 |
| fix-git | 1 | completed | 79,389 | 35 | 14 |

Raw result: **6/10**. Six artifacts passed actual verifier tests; three failed
them; `†` marks a verifier setup failure, not an established task-quality verdict.
Two passing artifacts were retained before their executions reached the deadline.
Those native outcomes remain `deadline`, not successful routine completion.
This single repetition does not isolate the causal effect of each repair.

All ten manifest identities and reward files independently match their trial
results. All ten retain native summaries and process receipts: five exit 0 with
`completed`, five exit 1 with `deadline`. Harbor's five
`NonZeroAgentExitCodeError` entries correspond to these explicit deadline exits;
there is no outer `AgentTimeoutError` or observed native signal crash in C.
All ten final histories reopen with **zero unresolved calls**.

Recorded totals: **495 calls, 234 model calls**, 217 completed generations
(metadata identifies Wafer), 12 HTTP 429 failures and five model deadlines.
Every 429 is followed by a separately recorded retry which completed. A second
read of the actual prepared requests verifies all 234 selected V4.1 Flash with
high reasoning and 65,536 output tokens, every request includes a budget
observation, fresh observations decrease, and all 12 retry bodies equal their
preceding request bodies exactly. No compaction child occurred in this run;
compaction's shared accounting remains covered by controlled witnesses.

The financial task read `GFAlpKoFg81H.pdf` through `computer.read_media` successfully.
Its following requests contain the explicit PDF omission diagnostic, while the
original PDF remains in the accepted Tool result. The agent then wrote and ran
its own text extractor, processed the documents and passed all seven verifier
tests. This exercises the precise boundary that terminated B.

All six passing trajectories were checked for reference/hidden-test retrieval.
None was found in their recorded calls. In particular, C's `extract-elf` uses
the supplied binary, `readelf`, `objdump`, its own parser and an independently
written local comparison; it does not repeat A/B's benchmark download. This
is an observation of these trajectories, not proof that the policy prevents
future retrieval.

### Remaining task and evaluation failures

- `dna-assembly`: retained primers fail the verifier's paired-temperature
  constraint, with a difference of 6.021674 against a maximum of 5. Its own
  checking code also reported invalid annealing matches before the final model
  call reached the deadline.
- `feal-linear-cryptanalysis`: the verifier cannot find `/app/plaintexts.txt`.
  The last completed experiment reports synthetic mismatches; the following
  inference reaches the deadline before a required artifact is produced.
- `filter-js-from-html`: verifier tests detect surviving XSS and changes to
  five of twelve clean HTML fixtures. The agent's own last test output also
  reports surviving XSS before its final inference reaches the deadline.
- `extract-moves-from-video`: the native agent returns after writing a
  157-line candidate. The verifier's setup fails with curl error 77 for
  `/etc/ssl/certs/ca-certificates.crt`, then missing `/root/.local/bin/env` and
  `uvx`. Its script writes reward 0 without running its Python assertions. This
  is an evaluation-environment failure, not evidence that Berry crashed or
  that the candidate meets or fails the required similarity. The original
  reward is preserved; no replacement score is claimed.

The five deadlines occurred during dispatched model calls. Recorded event
timings put over 94% of each of these executions' wall time inside model calls,
including transport/provider waiting; they do not separate inference from
network or upstream queue time. This identifies a remaining latency/task-policy
limit, not evidence of a Control scheduling deadlock. Increasing deadlines,
changing reasoning settings or silently restarting requests was not part of
this repair.

## Native crash: unresolved cause

A's video process exited 139. The independently captured kernel fault address
maps to the `Builtin_ObjectFreeze` symbol in the exact Node 24.20.0 binary; this
is not a complete backtrace or proof of a particular V8 defect. No production
immutability check was removed and no speculative engine flag/version change
was applied.

An initial offline replay serialized all 62 captured requests successfully.
A second bounded replay ran ten passes in each of five processes on the same
Node binary: **3,100** SDK request/recorded-response reconstructions and immutable
result snapshots, zero network requests, all five exit codes zero. It does not
reproduce live upstream timing or the entire long-running machine lifecycle.
B and C retained ten native summaries each and showed no observed native signal
crash. B's video task reached the ordinary deadline; C's returned normally.
None of these facts proves the
native crash fixed. Diagnostics and unknown-outcome preservation are verified;
the original SIGSEGV cause remains open.

Local diagnostic artifacts: `/tmp/berry-video-stress.mjs`,
`/tmp/berry-video-stress-results.json`, `/tmp/berry-video-stress-{0..4}.log`,
and the original A trial's `diagnostics/` directory.

C audit artifacts: `/tmp/berry-tb-audit-third10-c/`,
`/tmp/berry-third10-c-counts.json`, `/tmp/berry-third10-c-wire-check.log`, and
`/tmp/berry-third10-c-timings.json`. Original evidence is under the named job in
`bench/terminal-bench/results/`; generated run state remains untracked.

## Controlled verification

After integrating committed development-checker changes through `8667f0cc`,
`npm run check` passed **440 tests**, both TypeScript projects and the architecture
check. The Python runner suite passed **8 tests**. Budget, argv diagnostic,
media projection and finite-host witnesses were observed failing before their
respective repair. Live task quality and native crash elimination are not
inferred from these controlled checks.
