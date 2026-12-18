---
name: runtime
description: Build Berry agents, run them locally or on a self-hosted runtime, and evaluate changes. Use for authoring routines, exercising sessions, writing package scenarios and graders, running berry eval, and comparing results across revisions.
---

# Berry Runtime

Build the agent around the user's input, the decision it must make and the observable result. Start with one routine. Run it on the requested runtime and inspect what it actually did.

## Set up access

Run `berry --version` to check for an existing installation. If Berry is missing, run the [installer](/quickstart#install-berry) for the current platform. Open a new terminal if needed, then verify the installation with `berry --version` and `berry runtime current` in the project.

<!-- installation -->

For development from a Berry checkout, follow the [source setup](/quickstart#run-from-source). Running `npm run cli` isolates each checkout in its own development profile automatically. Use `git rev-parse HEAD` in the checkout to identify the source.

Use `berry COMMAND --help` for available options. Find a page in the [documentation index](/llms.txt) or search through the [MCP endpoint](/api/mcp). Read the page as Markdown and check its [source revision](/publication.json) when comparing it with a checkout. [Read Berry docs from an agent](/markdown/agents)

- **Local.** New projects use this computer by default. Use `berry runtime models` to connect a provider or change a default model. To supply a local provider key from a secret source, use `berry runtime models --provider PROVIDER --key-stdin`. Run a package from its directory with `berry run .`. Local BYOK works without a Berry account.
- **Berry Cloud (TBA).** Managed runtimes, Cloud workspaces and Berry Gateway are unavailable in this release. Use a local runtime or the user's own server.
- **Direct connection.** For a self-hosted listener, select its URL with `berry runtime use URL` and supply the session credential `BERRY_SERVER_TOKEN`. Management operations such as installing a package or listing models require `BERRY_MANAGEMENT_TOKEN` for the same listener. Keep operator and provider credentials in their private stores. Give an agent interface only the scoped connection supplied at launch.

## Author and connect routines

Run `berry init` in an empty directory. Its `berry.json` selects `agent.md` as the default routine. Edit the instructions, then run `berry run . --input "Summarize the change"`.

Read [the runtime overview](/markdown/overview) for the execution model. Check [native operations](/markdown/tools) and [host tools](/markdown/external-tools) against the target routine’s `operation_list`.

Declare callable targets in `entries` and imports in `dependencies`. A Markdown routine lists tools by name and can constrain a model decision with `outputSchema`. A JavaScript routine starts a child with `await ctx.call(name, input)` and reads the outcome with `await child.wait()`. [Routine syntax and examples](/markdown/routines) · [Package manifest](/markdown/packages) · [Model slots](/markdown/models)

Use `berry check .` to check the manifest and pack its directory. Run the package on representative input to exercise its tools and grants. Use `berry build .` to write a distributable archive or `berry deploy . --json` to register its name on the selected runtime.

## Handle messages and restart

Session ports let a terminal, browser or service send input while a routine works. In code, use `ctx.io.read()` and `ctx.io.write(value)`. For a continuing Markdown conversation, set `interactive: true`. Set `stream: true` to publish partial answers. [Port semantics](/markdown/ports) · [Berry Shell and Berry Code](/markdown/shell)

A child thread has its own address within the session. Use `thread_spawn` for a declared routine, `thread_send` to deliver follow-up input and `thread_read` to observe completion. For a persistent JavaScript wait, return the continuation and the state the named resume function needs. [Threads](/markdown/threads) · [Restart walkthrough](/markdown/recovery)

Use a sandbox on a host that supplies and grants the required template and operations. Retain the original call receipt when a command's external effect is uncertain. [Sandboxes](/markdown/sandboxes)

## Run and inspect

For a continuing agent, run `berry run . --persist --background --json` and keep the full `sessionId`. For an installed binding, `berry session start NAME --persist --json` also returns on acceptance. Check `berry session read SESSION_ID --json` for status and the root call outcome. For a conversation, `berry session open SESSION_ID` opens the agent interface or its text conversation. For scripts, use `berry session input write SESSION_ID --input Hello --json`. If the entry needs input at start, pass `--input`. Berry assigns an identity to each submission. If the CLI reports an uncertain submission, use its retry arguments with the original input. For an uncertain external effect, reconcile the original receipt with its destination before repeating the action.

Use `berry session events SESSION_ID` to follow ordered output and `--after POSITION` to reconnect. Use `berry session input close SESSION_ID` when all senders are finished. It closes the session input for every client. To branch a persistent session from a committed history position without altering the original run, use `berry session fork SESSION_ID --from POSITION` (start with `--record-workspace` when forks need isolated workspace copies, and pass `--ancestors` to `berry history entries` to read shared ancestor history). [Fork a saved session](/sessions#fork-a-saved-session)

For manual verification, use one fresh private `BERRY_CONFIG_DIR` across all commands in a test, including host startup. Verify the user's success condition there with representative input. For a durable approval, observe `waiting-for-input`, restart your test host with the same store, submit the decision and inspect the final result. Repeating that input with the same request ID should leave exactly one `io.input` in History. For model decisions, exercise both the expected case and a boundary case on the selected model. Inspect the result, recorded calls and any actual external effects. Report the observed result, the exact cause of any refusal and which boundaries remain unverified.

## Write and run package evaluations

When building an agent, author a scenario for the outcome the user asked for. When fixing one, turn the user's counterexample into a regression case. Set the expected result from the request and independent evidence. For example, if the user wants revenue per product, give the researcher a disclosure with product ARR for one product and only parent-company revenue for another. Check that the delivered report gives the first figure with a supporting passage and explicitly identifies the second as unavailable. An industry forecast should fail that check.

Declare scenarios under `cases` in `evals/suite.json`. Each case has a unique name, routine exports and case data. For a working example, save the [Echo starter](/markdown/reference/echo) and the [four evaluation files](/markdown/evaluations) in the paths shown. The scenario sends Ada’s name and the grader checks the delivered greeting. In a matching checkout the complete project is in `examples/echo`.

Declare the scenario and grading routines in `entries` in `evals/berry.json`. Select their names in the case's `run` and `graders[].assess`. Declare the sealed records each grader consumes in `reads`. In the scenario, use `ctx.call("subject", command)` to drive the agent and `ctx.call("record", {name, value})` to save each observation. Wait for each call’s outcome. Use a named `step` on the operation that observes delivery. The evaluator runs in a separate session. Check each rubric with a plausible wrong answer.

## Run, diagnose and compare

In the package directory, run `berry eval .` for the full evaluation. To work on one case, select it by name, for example `berry eval . --cases greeting` in `examples/echo`.

Choose a controlled model to verify interaction mechanics and a live model to measure answer quality. Berry shows the selected cases, repetitions and models before asking for the total evaluation budget. The agent and evaluator share it across all runs. Press `d` for recent activity, `p` to pause after the active run, `r` to resume and Ctrl+C to cancel. For automation, pass an authorized `--budget-usd AMOUNT` and `--json`. Use `--repetitions N` for independent runs of each case. See [Evaluations](/evaluations) for a runnable scenario and the meaning of each measurement.

1. Keep the baseline `report.json` at the printed path. Read confirmed successes against **all requested trials**, then check how many were assessable. A single run per case leaves repeatability unmeasured. Compare user-step latency, whole-trial duration and confirmed subject and grading costs separately.
2. For a failed trial, follow its grader explanation and evidence names to the delivered result. A demonstrated violation is `fail`. Missing evidence can yield `inconclusive`. For `error`, inspect the trial's phase errors to locate a broken fixture, runtime or grader before editing the agent. An interrupted run can also have unstarted cases.
3. Change the owner of the observed defect. Rerun the same cases, inputs, graders, models and budget. Retain the candidate report and compare the two paths with `berry eval compare BASELINE/report.json CANDIDATE/report.json`. This reads finalized reports. If the expected behavior or grader changes, establish a fresh baseline under that protocol. After the focused case passes, run the suite to check for regressions.

In a Berry checkout, `evals/scenario.ts` defines the scenario and grader contracts, and `evals/README.md` describes evidence and report semantics.
