User rule (2026-10-14, execution efficiency): Reach the requested result with
minimal overhead. Prioritize code changes and avoid unnecessary operations.
Complete a coherent implementation before running its tests; then fix failures
and rerun only the affected checks. Do not alternate routine edits with repeated
intermediate test runs. Required final checks, builds and delivery verification
still apply. Keep communication brief.

# Berry contributor instructions

User rule (2026-10-14): Work on code. Do not create or update documentation,
write-ups or narrative reports unless the user explicitly requests them. Keep
communication concise. Required tests, builds and delivery verification still
apply. An explicit request to save a rule authorizes updating instruction files.

Use this file for the standing working rules. [PROJECT_NOTES.md](PROJECT_NOTES.md)
preserves the full prior instructions, user decisions, subsystem contracts and
delivery evidence verbatim. Those decisions remain applicable to their subjects;
read the relevant sections before changing a subsystem. New explicit user
instructions take precedence over older records. Recorded completion is evidence
of its exact scope, not a claim about the current working tree or installation.

Keep this entrypoint below 16 KiB so scoped instructions also fit the loading
budget. Put task receipts in their artifact directory and relevant reference
documentation, not a growing preamble here. Locate relevant reference sections
with `rg -n` and read those sections; do not load the entire chronology for an
unrelated task.

## Scope and source ownership

- Work in the new implementation at `/home/costa-al/berry` and its task worktrees.
  `berry/` is the protected legacy reference: do not modify, move or delete it,
  its configuration, nested repositories, worktrees or runtime state without the
  user's explicit permission. New code must not depend on it.
- Preserve concurrent edits. Use an isolated worktree when appropriate, apply
  focused changes with `apply_patch`, and stage only owned qualified changes.
  Do not use destructive Git commands without explicit user authorization.
  Integrate completed changes into main; an isolated capture is not integration.
- New worktrees must start from current main to inherit shared tooling fixes.
  Existing worktrees do not inherit another checkout's uncommitted files. Never
  patch a frozen qualification source or silently change its evaluator on resume.
- Preserve user History, configuration, credentials, grants, preparations,
  workspaces, resource identities and accepted effects. Do not hand-edit user
  databases, reset a user's machine to repair a test, migrate retained bindings
  implicitly, or invent aliases for unavailable historical identities.
- Keep source, built, installed and running versions distinct in every delivery
  claim. Read the relevant delivery records and inspect the actual target before
  replacing an installation; preserve concurrent delivered fixes.

## Focused verification

Choose the narrowest boundary that proves the changed behavior. Stabilize source
and fixtures before the final qualification. A scoped pass is not a full-platform
pass. Preserve original failed attempts and report their limits honestly.

Before performance claims, inspect `npm run dev:time -- --session current` and
[development timing](evals/DEVELOPMENT_TIME.md). Keep overlapping wall time and
unattributed intervals explicit; missing timing is not evidence of model latency.

| Need | Command |
| --- | --- |
| Inspect planned checks without execution | `npm run check -- --plan --suite <suite.json>` |
| Check affected test files with both typechecks and architecture | `npm run check -- tests/<feature>.test.ts` |
| Run affected behavioral tests | `npm test -- tests/<feature>.test.ts` |
| Static checks only | `npm run check -- --static` |
| Qualify a maintained source/evaluation scope | `npm run eval -- qualify <suite.json> --output <new-directory>` |
| Select affected scenarios before desktop admission | `npm run eval -- plan <suite.json> --cases <comma-separated-paths>` |
| Continue unchanged captured qualification | `npm run eval -- resume <qualification-directory>` |
| Deliberate full regression | `npm run check -- --all` or qualification `--check full` |

Bare `npm test` and `npm run check` intentionally refuse. Select affected files or
a maintained suite; full regression requires an explicit reason and scope. Do
not repeat successful unchanged checks, builds or trials merely because another
task/capture started. Static/build reuse requires matching inputs and verified
outputs. Selected behavioral tests still execute. Resume verifies the unchanged
capture, toolchain, artifact and successful receipts; changed source needs new
qualification. Live/paid evaluations are not resumed by that command.

Read [evals/README.md](evals/README.md) before adding scenarios or changing the
harness. Use existing trial ownership, isolated profiles, bounded evidence and
grading. Model-quality claims need an appropriate live-model evaluation; controlled
providers prove only their declared lifecycle/mechanical scope. Regrading does
not re-execute the subject. A failed aggregate is not a clean pass after a retry.

Test output is compact by default. Follow the printed `tests.tap`/`run.json` path
for detailed evidence; `BERRY_TEST_OUTPUT=tap` explicitly streams full TAP. Do not
rerun a successful test just to recover output that is already retained.

## Workload and test isolation

- Use the existing workload guard and respect the user's current
  Guarded/Unrestricted selection. Unrestricted removes capacity/sensor admission
  limits, not cancellation, deadlines, exact ownership or writer exclusion.
- Test concurrency stays at most eight files and within the available host bound.
  Do not raise it, run suites in loops or start several suites simultaneously.
  GPU temperature is telemetry only; do not restore an old GPU stop threshold.
- Independent desktop evaluations use private profiles and cache-use leases.
  Do not restore blanket desktop/laptop queues. Explicit leases remain necessary
  for genuinely shared devices/accounts and output writers.
- Test with separate History, State, workspace, accounts and client profiles.
  The user's running machine is a delivery destination, not a test fixture.
  Start only the resources needed by the scenario; stop only resources you own.
- Do not test iOS builds or run iOS simulators unless explicitly requested.
  Focus mobile testing on Android.
- Delete memory dumps; do not compress or retain them. Keep textual reports and
  analysis, including original failures and uncertainty.

## Desktop completion and delivery

Whenever a task changes a desktop client, ALWAYS rebuild the actual desktop
distribution from the final task sources before declaring completion. This
includes shared frontend/UI code, generated UI catalogs, assets, shell/preload and
packaged runtime integration affecting the client. Tests, typechecks, a browser
export or an earlier candidate do not satisfy this requirement. Any later relevant
change requires another rebuild. Only an explicit user instruction to defer the
build suspends this task-level gate.

Verify the rebuilt packaged app and retain its source revision/artifact identity.
When delivery or making the user's app ready to test is in scope, finish canonical
installation and verify the actual running artifact too. Preserve user data and
combine concurrent fixes. A blocked build/delivery leaves the task unfinished;
name the concrete remaining step. Do not ask whether to perform an already
authorized required build.

Runtime-only, harness and documentation work does not automatically require a
desktop build or UI journey. Choose the appropriate boundary; a packaged-client
change or authorized delivery still requires its final exact artifact.

The user explicitly authorizes stopping and replacing the target running Berry
application for an authorized update, including interruption of active agent
work. Do not require idle work, manual Exit or another confirmation. Stop only
that installation and its owned runtime, wait for exit, retain writer exclusion
while replacing files, restart and verify the installed/running artifact. This
does not authorize data deletion or stopping unrelated builds, evaluations or apps.

Use root `ui:build`, `client:build`, `desktop:build` and `desktop` entrypoints.
Read [scripts/AGENTS.md](scripts/AGENTS.md) before build/delivery work. Use the
current main installer with `--source <verified-distribution>` for a frozen build.
The installer stages WSL/UNC candidates in the native Windows cache and verifies
there before stop. Do not scan the full installation/candidate across WSL/UNC,
copy installer dependencies manually, bypass the guard, invoke packagers directly
or launch Berry with an installer's altered environment. Differential delivery
preserves unchanged files and user state.

## Architecture and implementation

Read [MANIFESTO.md](MANIFESTO.md), the governing subsystem contract and applicable
sections of [PROJECT_NOTES.md](PROJECT_NOTES.md) before architectural changes.
The legacy architecture is reference material, not the new implementation's law.

- Keep one shared machine for local and hosted use. Environment differences
  belong in adapters; host policy is composed explicitly.
- One concept has one name and one owner. Objects own meaningful state,
  invariants and lifetime; plain data/functions express algorithms. Prefer
  explicit narrow dependencies and replaceable collaborators to deep inheritance,
  ambient service locators or duplicated state channels.
- Keep agent/application/provider policy in compositions and routines. Machine
  mechanisms own admission, authority, budgets, recording and recovery. An agent
  is an ordinary composition/workflow, not a special core execution category.
- Reuse existing Components, Resources, Computer/process/stdio, Services,
  Content/Ports, History/State, Schedules, Secrets and Usage contracts before
  introducing a new mechanism. Capability access never follows from reach alone.
- Use current vendor SDKs and protocol standards (including MCP, ACP, A2UI and
  AG-UI) through their existing owners. Do not rebuild protocols or add provider-
  or agent-specific shortcuts to the core. OpenRouter uses the official OpenAI
  SDK; model catalogs remain validated YAML, credentials remain outside catalogs.
- Use established AI-era names from primary sources; do not coin synonyms for
  existing entities. Look up and cite the canonical name before adopting it;
  ask when that evidence conflicts with an explicit user naming decision.
  Fact-check code/results by inspection or execution and external claims against
  current primary sources. Subagent summaries alone are not verification.
  State what is unverified.
- Every wait/retry has cancellation or a terminal bound. Preserve accepted
  receipts and uncertain outcomes; reconciliation must not repeat an external
  effect blindly. Never weaken durable acknowledgement to claim faster work.
- Remove superseded forms in the new implementation when refactoring. Do not add
  legacy aliases, fallback readers or parallel representations unless the user
  explicitly requests them. This never permits deleting protected legacy code or
  rewriting the user's History.
- Run the maintained architecture check after moving imports or responsibilities.
  Update governing laws and meaningful behavioral witnesses with the change.

## Toolchain and content

- Node 24+, ESM and native TypeScript stripping. Backend relative imports include
  `.ts`; use erasable syntax. Keep strict/exact optional and indexed-access checks.
- No semicolons. Prefer readonly contracts; comments explain invariants or failure
  history. Do not add a root npm dependency for an existing capability.
- All authored repository/product content is English: code, prompts, UI, errors,
  comments, examples, tests and documentation. Preserve original user/protocol
  data and evidence verbatim. Communicate with the user in their language.
- Never print or commit `.env`, provider keys or custody material. Check both the
  configured environment and root `.env` for credential presence before declaring
  a key unavailable, without disclosing values.

## Finding the governing owner

Use the existing repository structure and each owner's README/design document.
Search the retained notes for the named subsystem and its newer explicit decisions
before changing its contract. In particular:

| Area | Start with |
| --- | --- |
| Execution, authority, History and storage | `machine/`, `adapters/stores/`; retained workflow authority, binding, recovery and content-storage decisions |
| Agent authoring and model/provider behavior | `native/`, `bundles/`, `assemblies/`, `adapters/models/`; retained authored-language, model-admission and composition contracts |
| Components, Computer/processes, MCP and Services | `components/`, `composition/`; retained Resource, Computer, service-lifetime and MCP-layer decisions |
| Client, generated UI and attachments | [clients/AGENTS.md](clients/AGENTS.md), `clients/shared/`, `clients/app/`, `clients/ui-kit/`; retained UI publication, input-authority and viewer contracts |
| Harness, workloads, builds and delivery | [evals/README.md](evals/README.md), [scripts/AGENTS.md](scripts/AGENTS.md), `evals/host/`; exact retained source/artifact and installation receipts |

Read any applicable subtree `AGENTS.md` before editing there, even when your
working directory is the repository root. Consult actual current source and
runtime observations; do not turn a historical delivery record into a current
readiness, compatibility, performance or quality claim.
