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
B retained ten native summaries and showed no observed native signal crash;
its video task reached the ordinary deadline. None of these facts proves the
native crash fixed. Diagnostics and unknown-outcome preservation are verified;
the original SIGSEGV cause remains open.

Local diagnostic artifacts: `/tmp/berry-video-stress.mjs`,
`/tmp/berry-video-stress-results.json`, `/tmp/berry-video-stress-{0..4}.log`,
and the original A trial's `diagnostics/` directory.

## Controlled verification

After integrating committed development-checker changes through `8667f0cc`,
`npm run check` passed **440 tests**, both TypeScript projects and the architecture
check. The Python runner suite passed **8 tests**. Budget, argv diagnostic,
media projection and finite-host witnesses were observed failing before their
respective repair. Live task quality and native crash elimination are not
inferred from these controlled checks.
