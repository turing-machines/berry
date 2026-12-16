An evaluator is a Berry agent composed of routines. For each trial its scenario drives a fresh session of the agent under test. After the scenario finishes, Berry seals the recorded evidence and calls the grading routines. Each grade explains its verdict and names the observations that support it.

## Create your first scenario

Start with the two [Echo starter files](/reference/echo) and save the [four evaluation files](#adapt-the-example-to-your-agent) under `evals/` in that project. A Berry checkout already includes all six files in `examples/echo`. The scenario sends Ada's name, waits for the session outcome, and checks the greeting without a model call.

### Run it and check the result

```sh
berry eval .
```

You should see `1/1 run passed` and the path to `report.json`. In the Echo function, change `Hello,` to `Goodbye,` and run the same command again. The grader shows the expected greeting and the observed outcome. Compare the two report paths with this command.

```sh
berry eval compare /path/to/first/report.json /path/to/second/report.json
```

The greeting case should show `regressed`. Comparing reads the saved reports without running the agent again. Comparisons require matching suite, grader and evaluation conditions.

### Adapt the example to your agent

The files below are already in `examples/echo/evals`. The suite supplies Ada’s name. `greet` runs the scenario and `grade` checks the observed greeting.

<!-- echo evaluation files -->

- Add a named entry under `cases` in `evals/suite.json`. Put the public data under `input` and any private rubric under `parameters`. Cases can share scenario and grading routines. Put shared settings, fixtures or graders in `defaults`. Each case can override a field. Select a case with `--cases NAME`.
- Declare the scenario and grader under `entries` in `evals/berry.json`. Point `run` at the scenario entry. It receives `{input, parameters}`. Call `ctx.call("subject", command)` and wait for its outcome to start the agent, send a message, end input, read output, check status or restart the subject host.
- Add `until: 'output'`, `'text'` or `'outcome'` to await the corresponding public event or a terminal outcome. Give the operation a `step` name to time it from the user action to delivery. Use `ctx.call("record", {name, value})` and wait for its outcome to save each named observation once.
- Point each grader's `assess` at its callable export. Its `reads` array selects JSON evidence by name. The routine receives `{evidence, input, parameters}` and returns `{status, explanation, evidence}`. A missing observation yields an inconclusive grade. A trial must start its subject to pass.
- Set `modelMode` to `none` for a code-only agent or `live` to measure a real model. For a repeatable test, `fixtures` can bind a subject requirement to a routine exported by the evaluation package, for example `[{"requirement":{"kind":"web.search"},"routine":"search"}]`. A fixture can import `fixture_input` to read the public case input. A live scenario can also supply fixed search results while exercising the actual research agent. The package excludes the `evals/` directory from the deployed agent.

### Use a model as a grader

`assess` selects any callable export that returns the grade contract. The example uses a generation routine with a finite output schema so each verdict returns a fixed result object. Berry resolves the evaluator’s model requirements before the run, including when the subject uses no model, and records the selections for reassessment. For example, record a claim and passage under `citation`, select `assess: 'judge'` with `reads: ['citation']`, and export this routine as `judge` in `evals/berry.json`.

```markdown title="judge.md"
---
name: judge
outputSchema:
  oneOf:
    - title: supported
      const:
        status: pass
        explanation: The passage supports the claim.
        evidence:
          - citation
    - title: unsupported
      const:
        status: fail
        explanation: The passage does not support the claim.
        evidence:
          - citation
---
Decide whether the passage in evidence.citation supports the supplied claim.
```

Select a [generation model](/models#choose-a-model) that supports structured output for this example. The evaluator calls the routine in its own session after evidence collection. The agent under test cannot call it.
For an open-ended rubric, use `kind: generation` with the appropriate model,
instructions and output schema. Cases can reuse a grader by supplying different criteria. The evaluation plan lists the grader’s model under **Evaluator**.
The assessment records its session ID, the original evidence hash and the costs
reported for reviewer calls. A model failure cannot certify the answer.

## Run a live evaluation

From your project directory, run `berry eval .`. To repeat a specific case, use its name from `evals/suite.json`.

```sh
berry eval . --cases CASE --repetitions 2
```

Berry shows the selected cases and models before asking for the total evaluation budget in USD. Two cases run twice with `--budget-usd 0.25` share **$0.25 across all four runs**, including agent, scenario and grader calls. A model grader uses this budget even when the agent itself runs entirely in code. Each paid request must reserve funds before dispatch. A pending charge keeps its reservation. In `report.json`, `settings.budgetUSD` records the limit, `budgetUsage.usd` records spend and `budgetUsage.reserved_usd` records outstanding reservations.

On the local runtime, use `berry runtime models generation` to choose a default generation model. To override it for one evaluation, pass `--provider PROVIDER --model MODEL`. The default is one run per selected case, with up to 100 planned runs per experiment. For automation, supply the budget and request JSON.

```sh
berry eval . --cases CASE --repetitions 2 --budget-usd 0.25 --json
```

During an interactive run the terminal shows the active case, elapsed time and current wait. Press **d** for recent events, **p** to pause after the active run, **r** to resume, or **Ctrl+C** to cancel. Completed results stay in the report.

## What Berry measures

| Measurement | How to read it |
| --- | --- |
| Run result | **PASS** means the run finished and its required checks passed. **FAIL** records a demonstrated violation. **INCONCLUSIVE** means the evidence could not settle the question. **ERROR** identifies a problem running or grading the case. A cancelled run can be **INTERRUPTED**. |
| First response | Duration of the first successfully completed measured step. In Echo this is time to the greeting. If your step waits for a full research report, it measures delivery of that report. An unobserved step has no latency measurement. |
| Duration | Elapsed time for the entire trial, including execution, evidence collection and assessment. Individual named step measurements are also available in the report. |
| Agent cost | Confirmed spend for the agent under test. |
| Grader cost | Spend on model calls that judge the recorded evidence. This column appears when the evaluation plan includes a model grader. |
| Total cost | Agent, scenario and grader spend combined. In the summary, `Evaluator cost` includes both scenario and grader calls. An unpriced call leaves the affected total unknown. |
| Repeatability | The summary counts passed runs against all requested runs and shows how many cases passed every repetition. A case with one pass in two runs appears as `1/2 passed`. Interrupted or unstarted work stays in the denominator. |

The terminal displays every USD amount to four decimal places. Berry adds the exact amounts before rounding. For example, if the agent and grader each cost `0.000051` USD and the scenario is free, each cost column shows `$0.0001` and `Total cost` also shows `$0.0001`. The JSON report retains the exact total of `0.000102` USD.

Time to first response measures delivery of the first observed response. Total duration covers the whole trial. To measure time to first streamed text, end a named step when that text arrives.

For an interrupted experiment, read the denominators in the JSON report. If you requested four runs and got two passes, one failure and one unstarted run, `completionRate` is 2/4, `assessmentCoverage` is 3/4 and `assessedSuccessRate` is 2/3.

The JSON report also includes the mean duration of each delivered step, timeouts, fulfilled and unresolved requirements, and any numeric metrics returned by your graders. With complete, assessable repetitions of the same variant, each case includes `reliability`: for each group size `k`, the fraction of possible groups of observed runs in which every run passed or at least one passed.

From the Berry source checkout, `npm run eval -- assess <trial-directory>` grades the saved evidence again. The new assessment has its own ID and session history. The original judgment stays available and the subject runs only once.

Open a trial directory beside the report to inspect the saved evidence and grader explanations. Use `--output-dir PATH` to choose the parent directory for new experiments and `--timeout MILLISECONDS` to set a deadline for the CLI invocation. When a package scenario launches a native process, the evaluation host uses Linux with bubblewrap to isolate the grading evidence. See the [CLI reference](/reference/cli) for all evaluation options.
