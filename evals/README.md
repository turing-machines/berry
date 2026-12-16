# Repository evaluations

A scenario exercises a public operation in an isolated runtime. A grader reads the recorded evidence. To test an agent package with the installed CLI, use [package evaluations](../docs/evaluations.md).

## Run a scenario without a model

Use the [development setup](../CONTRIBUTING.md) and run these commands from the repository root on Linux. For process isolation, install `bubblewrap` and allow its namespaces. Run only trusted repository scenarios.

```sh
npm run eval -- plan evals/suites/smoke.json --cases evals/scenarios/finite.ts
npm run eval -- suite evals/suites/smoke.json --cases evals/scenarios/finite.ts
```

The plan lists the selected scenario, its limits and required graders. The second command runs the scenario. It starts two child calls, restarts the host and checks that retrying the same request recovers the original session. Look for `"status": "pass"` and the run directory. To inspect the record, pass that directory to `npm run eval -- status DIRECTORY`. Keep the original report when investigating a refusal or uncertain effect.

`suite` runs scenarios. A suite may also select repository tests for `qualify`. Use `plan` to review both before running a qualification.

## Evaluate a packaged CLI

The `cli-model-sessions` case in [cli-developer.json](suites/cli-developer.json) installs a local CLI artifact for this platform. Supply the absolute directory containing `release.json` and the platform folder from a CLI build. A source checkout alone does not include that artifact.

Save the following as `cli-input.json` outside the checkout, replacing the path with your build directory.

```json
{"artifact":"/absolute/path/to/cli-build","sessions":18,"concurrency":2}
```

Pass the path to the input file from the repository root.

```sh
npm run eval -- run evals/scenarios/cli-model-sessions.ts --input /absolute/path/to/cli-input.json
```

The controlled provider exercises successful and refused orders. The scenario restarts the host and compares the stored results with the original session receipts.

## Write a scenario

Declare the model mode, deadline, evidence limit and graders in the [scenario contract](scenario.ts). Register the case in a [suite](suites/). Record visible actions with [Steps](steps.ts). Use controlled providers for mechanics and explicitly budget live model runs for quality.

The [nightly catalog](nightly/catalog.ts) selects campaign cases. Preparing its API campaign requires a preinstalled Linux image for the [workspace volume test](../tests/workspace-disk.test.ts). Set `BERRY_TEST_VOLUME_IMAGE` to its immutable `sha256:…` image ID. The [volume scenario](scenarios/workspace-volume.ts) needs Node, Python, util-linux, e2fsprogs and permission to run privileged containers. Use a dedicated test host.

The [workload limits](host/limits.json) configure concurrency. See [test design](../tests/AGENTS.md) for coverage selection.
