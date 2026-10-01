# Evaluation harness

One runner evaluates machine contracts and agents running on the machine.
A scenario defines interactions and criteria. Drivers own temporary resources;
graders read retained evidence. None of these introduce machine execution types,
change model admission, or replace the machine's History.

The design and primary-source research are in
[Evaluation harness architecture](../docs/EVALUATION_HARNESS_ARCHITECTURE.md).
`docs/` is intentionally ignored by Git; this tracked guide is sufficient to run
and extend the harness in another worktree.

## Run

Use Node 24 and installed repository dependencies. Build the renderer artifacts
once with `npm run ui:build` if they are absent. Run from this worktree's root.

```sh
npm run eval -- run finite --repetitions 5 --resource eval-laptop
npm run eval -- run resident --resource eval-laptop
npm run eval -- run conversation --input /tmp/request.json --resource eval-laptop
```

`finite` checks ordinary HTTP invocation, parallel native children, identical
request retry, independent input and reopening SQLite history. `resident` checks
ten isolated contexts, repeated port delivery and reopening while waiting.
These scenarios require no model credentials and do not grade model quality.

Example conversation input:

```json
{
  "agent": "assistant",
  "prompt": "Return exactly READY and nothing else.",
  "expected": "READY"
}
```

This uses the shipped assistant assembly and its catalog, with credentials from
the environment or `.env`. It tests the ordinary owner API and retained public
output. It is **not** desktop acceptance, exact-answer grading, or evidence that
a developer has built a working application. Supply a scenario-specific grader
for those criteria. An optional `assembly` selects another source-snapshot YAML;
`agent: "developer"` addresses the shipped developer on the same assembly.

To evaluate a previously built agent, use `bundle` with an input JSON file:

- `bundle`: complete UTF-8 bundle text; its bytes are retained independently.
- `entry`, `input`, `expected`: exact export and JSON outcome criterion.
- Optional `assembly` and `permissions`: explicit receiving resources and grants.
  The default assembly has no model or external Tool. Dependencies are never
  automatically granted. Resource-bearing assemblies may invoke live models.

All scenario IDs also accept a source path:

```sh
npm run eval -- run evals/scenarios/my-scenario.ts --input /tmp/case.json \
  --repetitions 5 --timeout-ms 3600000 --resource eval-laptop
```

The directory is printed before execution. The command waits for the run to
finish; it does not start another inference to obtain status. Exit code is zero
only when every requested trial passed. Failed attempts remain in the report;
the runner does not replace them with successful retries. Ctrl+C cancels the
trial, collects evidence when possible, and terminates its worker if it fails to
cooperate. Cancellation does not prove that a remote provider stopped billing.
POSIX supervision also terminates the worker's remaining ordinary process group
after a crash. Windows uses tree termination while the parent is alive; arbitrary
detached children and crash containment by Windows Job Objects are not provided.

## Ownership and reproducibility

An experiment captures Git-tracked and nonignored source once, with individual
content hashes, commit ID and a combined digest. The worker runs this snapshot,
not files being edited in the worktree. Local generated renderer artifacts are
also captured. `.env`, user databases, key files and protected legacy sources
are excluded. Scenario paths must belong to the source snapshot.

Every trial has its own workspace, profile, home/config directories, SQLite
history, ports and worker process. The user machine is never discovered or reused.
The Machine driver uses the normal assembly, Host and shared HTTP client. Retained
bundle preparation and invocation do not select an installed launcher entry.

Dependencies are linked to the installed `node_modules` directories. Their
lockfiles are captured; dependencies must not be installed or edited during a
run. This is a source snapshot with explicit host dependencies, **not a hermetic
container or a filesystem security sandbox**. Scenarios are trusted repository
code. A scenario's services must also keep authored files and data in its trial.
An external desktop artifact needs its own captured build identity; a source
digest does not identify a separately built executable.

Use the same `--resource eval-laptop` in both Codex sessions to serialize heavy
work on this computer. A second owner fails with the lease path instead of
stealing or terminating the first session's work. After an unclean supervisor
exit, verify the recorded owner has stopped before removing that lease. Separate
worktrees protect source changes; separate trials protect machine data. Neither
alone reserves the user's desktop or bounds total provider spending.
Leases coordinate processes using the same host temporary directory; they are
not a lock service between Windows, WSL and remote hosts.

## Evidence and assessment

```text
experiment.json                requested and actual trials, all outcomes, streak
source/snapshot.json           exact source hashes and parent commit
trials/001/manifest.json        input, scenario, source, runtime, deadline, variant
trials/001/lifecycle.jsonl      phase changes and errors
trials/001/worker.log           bounded, redacted process diagnostics
trials/001/evidence/index.json  named content hashes, completeness and gaps
trials/001/evidence/objects/*   immutable evidence bytes
trials/001/assessments/*.json   append-only versioned grading results
trials/001/report.json          run status separate from grading results
trials/001/machine.sqlite      isolated live owner's durable machine state
```

Machine evidence includes the exact assembly, accepted invocation IDs, public
execution views, nested call observations, and a full History closure exported
through the owner. `trajectory` decodes that closure with the existing History
and event decoders. It reports every intermediate unsuccessful call, repeated
unsuccessful target/argument pairs, all call statuses, and reported token counts.
Reasoning is not added to output tokens. Missing counters remain explicitly
counted; a zero subtotal is not a claim that unreported work was free.

Repeated calls are review candidates, not automatically bugs. A valid retry or
recovery can require them. Findings retain call IDs, evidence references, an
attribution layer and an observed/hypothesis distinction. Generic measurements
do not claim to know the optimal trajectory or a model's internal reasoning.

Required criteria produce `pass`, `fail`, `inconclusive` or `error`. The trial also
distinguishes `interrupted`. A subject failure and a broken grader are retained
separately. Collection/cleanup failure cannot become a successful run. Missing,
redacted, oversized or unsealed evidence cannot establish a complete pass. A
grader's evidence references and finite metrics are validated. Positive and
negative witnesses test the evaluator itself.

Evidence hashes detect accidental mutation, not adversarial rewriting by an
owner with access to both files and hashes. JSON/text evidence and diagnostics
are redacted; a changed evidence item records an explicit gap so redaction cannot
turn unequal business values into a false match. Exact binary evidence, including
History bundles, stays private with restricted local file permissions and is not
redacted or automatically uploaded. It may contain user data, prompts and model
continuations. Do not publish the raw directory as a public report.

Regrade without invoking the subject again:

```sh
npm run eval -- assess /tmp/berry-eval-EXAMPLE/trials/001
npm run eval -- assess /tmp/berry-eval-EXAMPLE/trials/001 \
  --scenario evals/scenarios/revised-criteria.ts
```

This captures the current evaluator source, verifies the original evidence and
appends another assessment. It does not replace the original trial result or
its failure in an experiment. A consecutive streak resets after failure or a
changed variant. Do not combine different revisions into five consecutive passes.

## Add a scenario

Export `scenario({...})` from a TypeScript module, with:

- A stable ID/version, description, boundary, model mode and explicit allowances.
- `run(context)` exercising realistic inputs and recording observable effects.
- Required outcome graders and optional diagnostic graders over `EvidenceReader`.

`MachineDriver` opens/reopens an isolated ordinary machine and exposes its `Api`.
`ProcessDriver` runs external clients/verifiers with bounded stdout/stderr and
registered cleanup. Register `context.collect` **before** the first potentially
failing action to retain useful evidence even when the scenario stops early.
Use `context.defer` for owned resources. The runner has one exercise deadline,
bounded finalization and an outer process supervisor; it never silently renews
the machine's own deadlines or repeats accepted effects.

Grade actual externally visible results, not the agent's statement of success.
For a builder scenario, retain the created bundle and prepared identity, then
independently exercise that exact result through its declared interface. A
calorie application needs UI upload → process → agent → recorded result and
persistence checks. A screenshot, compilation, expected phrase or successful
HTTP response alone is insufficient. Semantic graders can implement the same
interface; model selection, complete-input admission and costs must be recorded
explicitly. No universal model judge is enabled by this harness.

Assign repair ownership from evidence: machine invariant, adapter, composition,
client, provider or evaluator. Change policy/instructions only where the mechanism
already provides the required contract. Keep assertions about equivalent valid
paths separate from exact replay/identity invariants.

## Delivered boundary

The shared lifecycle, source capture, isolation, evidence integrity, regrading,
resource lease, process driver, trajectory audit and native API scenarios have
automated positive/negative witnesses in `tests/evaluation-harness.test.ts`.
Production imports of `evals/` are rejected by architecture checks.

Existing live and Windows product scripts remain available while their scenarios
are migrated. They are **not automatically covered** by the new runner. The new
contract/API witnesses do not establish Windows desktop acceptance or five live
builder successes. Distributed scheduling, universal performance scores,
automatic prompt optimization and a hosted report service are outside this
implementation. New sessions should add their scenarios here instead of copying
another lifecycle or introducing an evaluation path inside the machine.
