# Testing and evaluation workflow review

Reviewed 2026-10-11. Scope: the public repository's local checks, evaluation
runner, packaged Windows qualification and the handoff to delivery. Private
Cloud implementation, protected `berry/`, live model quality and the user's
running machine are outside this change. This is a documentation/source review
of the products below, not a comparative performance benchmark.

## What went wrong here

At `05fcc24e`, with concurrent uncommitted work preserved, a bounded inventory
found 112 immediate task directories under `artifacts/` and 778 executable
scripts directly inside them (`.py`, `.ps1`, `.mjs`, `.ts`, `.sh`, `.js`, `.cjs`).
It excluded nested snapshots and dependencies. These are file counts, not 778
distinct mechanisms or a measurement of money spent.

The shared runner already had isolated trials, source capture, original History,
separate graders, Windows process ownership and reassessment. The missing part
was the everyday path between those mechanisms. Representative task scripts in
`artifacts/agent-builder-iteration-2026-10-11/` separately captured source,
built a distribution, checked packaged files, ran acceptance, searched the tray,
delivered, and inspected the running version. Similar scripts occur in the
workspace, Gen UI, Reset and video tasks. Rewriting this glue for each change
made each release another programming task.

A concrete repeated setup failure appears in
`artifacts/routing-production-2026-10-11/result.json`: all ten requested trials
failed with the same unavailable `berry/ffmpeg@2` selection. The installed
FFmpeg implementation's internal revision was mistaken for the distribution's
published package suffix (`berry/ffmpeg@1`). An earlier October 10 routing report
records the same mistake. These are setup failures, not agent-quality results;
the reports alone do not establish a paid-inference cost. Current FFmpeg test
setups now resolve the exact selector through `Distribution.selector`. The
ordinary runner stops repetitions on the original evaluator error, preserving
its report, while completed quality failures remain valid observations.

| Finding | Concrete trigger and consequence | Correction owner |
| --- | --- | --- |
| One scenario per ordinary CLI experiment | Several journeys require repeated snapshots, cache preparation and manual result aggregation. | `runner.ts`: one finite case selection, one snapshot and desktop preparation, independent trial state. |
| No maintained source-to-artifact qualification command | Task-specific scripts reconstruct build provenance and validation every time. | `qualification.ts`: fixed check/build/verify/scenario sequence using existing owners. |
| Weak aggregate operational status | A normal experiment's final JSON lacked a terminal status and preparation duration; operators reconstructed progress from files. | `runner.ts` and `scripts/eval.ts`: explicit status, current trial, timings and read-only inspection. |
| Testing and installed-app delivery are conflated operationally | Repeated tray searches and a running user's work enter the critical path of a test. | Existing `DesktopSession` owns test instances; `desktop.ts` remains a separate delivery operation. |
| Automation lives in evidence directories | Later tasks cannot discover or reliably reuse the implementation. | Maintained scripts, scenarios and JSON case selections; evidence directories contain outputs. Preserve historical evidence. |
| Expensive lanes are too easy to mix | Live model execution is used while fixing infrastructure or graders. | Controlled suites omit provider credentials and reject live scenarios; budgeted campaigns and offline reassessment remain separate. |

These findings concern A01/A03 (one implementation/owner), A15/A16 (bounded
lifetime), A17/A20 (original failure and accounting), A21 (observed completion),
A27 (actual isolation) and A32 (limited qualification claims) in the platform
alignment document. They do not justify another production registry or scheduler.

## Industry comparison and decisions

| Primary source, checked on the review date | Observed practice | Berry decision |
| --- | --- | --- |
| [Electron automated testing](https://www.electronjs.org/docs/latest/tutorial/automated-testing) | Describes WebdriverIO and Playwright automation, including programmatic application launch and shutdown. | Keep installed Playwright and `DesktopSession`. Generic cleanup calls the owned application's lifecycle; tray interaction belongs only to a specific tray acceptance test. |
| [Playwright fixtures](https://playwright.dev/docs/test-fixtures) and [projects](https://playwright.dev/docs/test-projects) | Reusable setup/teardown and explicit groups of tests avoid per-test infrastructure assembly. | Case selection is data; reuse one source/build and fresh trial state. Do not create another custom browser framework. |
| [Playwright retries](https://playwright.dev/docs/test-retries) and [recording options](https://playwright.dev/docs/test-use-options) | Retries distinguish flaky outcomes; traces can be retained on failure. | No hidden replay of agent work. Keep original failure diagnostics. An explicit observation retry is different from sending another request. |
| [Anthropic agent evaluations](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) | Distinguishes tasks, trials, graders and outcomes; recommends stable isolation, deterministic graders where possible and inspection of transcripts. | A controlled mechanism test cannot certify agent quality. Regressions become maintained cases with independent observations. Compare all original attempts, not the best one. |
| [Inspect scoring workflow](https://inspect.aisi.org.uk/scoring-workflow.html) | Saved executions can be rescored without repeating generation. | Use existing `assess` when the grader changes. Never regenerate a film or rerun an agent just to repair result parsing. |
| [LangSmith evaluation](https://docs.langchain.com/langsmith/evaluation) | Separates curated offline experiments from production evaluation; real failed traces can become regression examples. | Keep a small controlled regression selection and explicit live campaigns. Optional external result viewing must not own machine execution. |
| [Braintrust experiments](https://www.braintrust.dev/docs/evaluate/run-evaluations) | Organizes evaluations as experiments with code/UI/CI workflows and analysis. | Adopt reproducible, inspectable experiment records. A hosted service is not required to automate our local build or close an Electron process. |
| [Promptfoo assertions](https://www.promptfoo.dev/docs/configuration/expected-outputs/) | Provides explicit deterministic and model-based output assertions. | Use deterministic checks for exact effects and state; reserve paid judging for genuinely semantic criteria. |
| [Bazel caching](https://bazel.build/remote/caching) | Cache correctness depends on declared inputs; concurrent input edits can invalidate build results. | Freeze actual dirty source and record artifact identity. Reuse that artifact across cases. Do not introduce a cache keyed only by Git HEAD or by a successful previous test. |
| [Google SRE release engineering](https://sre.google/sre-book/release-engineering/) | Repeatable build and release processes reduce manual operational work. | A maintained local command carries qualification through its stages. Delivery remains explicit and cannot interrupt accepted user work. |

The naming follows the existing evaluation contract and Anthropic's terms
“trial” and “grader”; a suite is an ordinary finite selection of cases, as in
established test runners. There is no new agent execution engine. Replacing the
working Node/Playwright infrastructure with a vendor service would not remove
the missing local lifecycle and would add integration and custody work. That is
why no new dependency or service subscription is introduced here.

## Operating process

1. Define the observable regression and the narrowest boundary that proves it.
   Use targeted `npm test -- ...` during edits. Do not repeatedly run the whole
   repository or pay for a model to check a deterministic protocol.
2. Maintain reusable cases in `evals/scenarios/`, UI actions in `evals/journeys/`
   and fixtures under their existing owners. Select cases through a JSON suite.
   Choose feature-specific cases as well as smoke; smoke is not full coverage.
3. Run one final qualification on captured source. It runs `npm run check`,
   builds Windows once when the selection contains desktop cases, verifies
   captured and packaged bytes, and runs cases against that exact artifact.
4. Read the failed stage and its original log/report. Correct a grader with
   `assess`. Start another trial only for an intentional new execution. A failed
   or interrupted qualification stays failed; missing cases never count as pass.
5. Deliver only when delivery is requested and the user's runtime can be released
   under its existing rules. A test never needs to quit the installed app.
   Built, tested, installed and running are distinct facts.

`artifacts/` is output, not an alternate source tree for active automation.
Historical scripts remain original evidence; do not delete them or failed
records to improve a count. Disposable caches remain governed by the existing
host storage policy. Do not delete evidence or enlarge thermal/CPU limits to
make a run appear faster.

## Acceptance and measurement

The implementation must demonstrate a mixed case selection with one captured
source and one completed artifact, independent profiles, automatic owned
shutdown, original failures, early stop, source mutation refusal, and omission
of provider credentials. Retain required static/full checks and an actual local
packaged journey. Record preparation and per-trial/qualification stage times.
No percentage speedup or money-saving figure is claimed without matched trials.

The historical standalone UI/live scripts have domain-specific assertions;
they are not all migrated merely by adding a suite command. New work uses the
shared runner, and an existing witness is migrated when its fixture/journey is
needed. The nightly runner already owns live campaign admission and accounting;
this change must not duplicate it or imply live quality from controlled passes.
An active user process, unavailable resource, interrupted check or failed build
is a concrete incomplete stage, not permission to bypass the guard or a success.
