# Nightly agent evaluations

Updated: 2026-10-05. The executable runner uses a bounded campaign: it runs the
complete selected core, then admits fresh seeded inventory and reconciliation
workloads until the deadline, budget or stop condition. The 32-family portfolio
remains a roadmap; implemented witnesses and remaining quality gaps are explicit.

## Run a prepared night

```sh
npm run eval:nightly -- prepare full --desktop clients/desktop/release/win-unpacked
npm run eval:nightly -- smoke /absolute/prepared-night-directory
npm run eval:nightly -- start /absolute/prepared-night-directory
npm run eval:nightly -- status /absolute/prepared-night-directory
npm run eval:nightly -- stop /absolute/prepared-night-directory
```

`prepare api` selects the API/contract portfolio without a Windows gate.
`prepare faults` selects controlled evaluator failure witnesses. Preparation
captures source including dirty files, pins the Windows distribution identity
and browser executable, pins the local Docker socket, checks credential presence and disk reserve, and creates
a private directory under `~/.local/state/berry-evals/nightly/`. It starts no
subject. `smoke` runs real finite/recovery, conversation, image-and-Tool request
and stream, Builder create/revise/reopen, and (for full nights) controlled and
live Windows conversation/restart checks, plus the web component-settings journey
using the pinned full Chromium executable. Docker sandbox and ext4 workspace
quota checks run against the explicitly pinned cached image. With the default concurrency it also
requires overlapping ready Windows applications with distinct processes,
profiles and client ports, using retained launch/close observations. A passing
smoke certificate must match the exact plan and snapshot. Profiled live trajectory grading checks
recorded connection IDs and completed provider model observations.

Defaults are eight hours and **USD 300 for model usage**, including smoke
attempts belonging to that prepared night. Override at preparation with
`--hours` and `--budget-usd`. Every generation selection is DeepSeek V4.1 Flash
through OpenRouter; classification retains Jev. Model selection happens before
build/preparation, including the packaged desktop's isolated assembly. The
normal user's Assistant selection is not changed. Usage remains the machine's
accounting owner: the supervisor reserves disjoint thresholds for concurrent
machines before starting them. Campaign admission divides remaining funds among
at least the unstarted core cases, so a few early uncertain charges cannot reserve
the whole night. Finite smoke batches divide funds among available concurrent
slots. A completed trial returns unspent allocation only after its machine closes
and final Usage is read from retained History. Allocations are not spending.
Linux and Windows observations contribute to one total without double counting.
Unknown/unpriced charges or accounting stale for 60 seconds cancel only the
affected trial, retain its full assigned threshold, and leave independently funded
trials running. `heldUSD` reports the extra unresolved reservation. An actual
shared budget exhaustion still stops admission and active work. This is the existing
estimated dispatch threshold, not an invoice or a hard provider spending cap;
in-flight requests can exceed it. Other accounts/runs and non-model provider
charges are outside this prepared night's accounting.

The detached supervisor survives the launching shell/chat process. It records
PID, boot ID and process start identity; duplicate launch is refused. It runs
with at most four allowed Linux CPUs, inherited by Linux workers and commands,
to avoid unrestricted all-core load on this laptop. Windows affinity is separate.
The default is **four simultaneous scenarios, including up to two Windows
applications**. Set `--parallelism` and `--desktop-parallelism` during preparation
to lower these bounds. Each Windows application has its own profile, backend,
ports and Job Object; Playwright addresses that instance. Windows itself does
not require serial trials. The two History timing benchmarks and Docker infrastructure cases declare
`exclusive` and run with no peer trials. Other API and Windows tasks overlap.

The supervisor reserves its own prepared campaign, preventing duplicate launches
of that campaign without excluding other worktrees. Independent Windows
applications retain cache use leases and overlap under the workload host.
An explicitly selected shared resource still has a bounded wait within the night
deadline. All outcomes are retained. An ordinary failed task does not skip the next independent task.
After the core is admitted, `repeat` families receive fresh deterministic seeds
and isolated machines. Several variants can run concurrently. These are new tasks;
original admissions, inputs, failures and unknown effects are never replayed or
replaced. A cap of 2,000 trials bounds a pathological rapid-failure campaign.
There is no automatic replay after a crash or unknown effect. Linux workers
have mount/PID namespaces and die with their supervisor; Windows resources use
the existing Job Object owner. Cancellation uses the exact worker channel to
allow evidence collection; unresponsive workers are killed after five seconds.
Workers entering collection receive a bounded cleanup/grading allowance. Windows
cancellation reaches DesktopSession before closing its Job Object pipe. Usage
polling rearms after failed observations and cannot rearm after its owner closes.
Finalization is bounded by the shared evaluator.
Ten GiB of free disk is reserved; time, stop-file and disk checks run every two
seconds. A WSL-owned Windows process prevents automatic idle sleep until close
or deadline, without changing power settings. Reboot, power loss, manual sleep
and lid closure are not prevented. This follows the documented
[Windows execution-state contract](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setthreadexecutionstate).

Read `night.json`, `report.md`, `coverage.json`, `heartbeat.json`, and each
trial's manifest, full retained History, assessments and diagnostics. `status`
includes every active machine's latest observed usage. Reports retain assigned
thresholds, start/finish times and peak total/desktop concurrency. A lost supervisor remains
explicit and is never reported as successful completion. Do not delete its
resource lease until the recorded owner and children have been inspected.

The Linux filesystem boundary hides the host home, temporary directories and
Windows drives, exposing only selected source/dependencies/browser assets and
the trial's own writable directory. Network is shared. Subject and evaluator
still share trial files; this is not a hidden-grader or adversarial security
boundary. Windows trials use independent profiles, not a VM security boundary.

The catalog includes substantial inventory and payment reconciliation Builder
workflows, delegated multi-file Assistant work, create/revise office applications,
actual presentations and photo editing, and targeted machine witnesses. Inventory
exercises more than 500 event submissions, concurrency, duplicate changed payloads,
revision and three host reopenings. Reconciliation exercises six independently
seeded batches, refunds, split payments, duplicates, three currencies and revised
reports. Acceptance uses deterministic reference behavior through public APIs.
The controlled context-retention witness executes 64 original effects with repeated
automatic compaction and a SQLite reopen. `unattended` uses the real Schedules clock.

`coverage.json` contains 35 reviewed machine-surface obligations plus the separate
external Terminal-Bench gap. Every machine row has executable mappings; tests reject
unmapped catalog cases and distinguish mapping, selection, actual execution and
required passing grades. This is 100% **mapping of that explicit inventory**, not
100% behavioral or line/branch coverage. A later failed variant prevents its family
from becoming a clean pass. Remaining limits include real email delivery, ASR
recognition quality/provisioned model deployment, protocol-specific visual journeys,
arbitrary live summary quality, adversarial grader isolation and migration of the
external Harbor benchmark. Controlled transport or canary success cannot erase them.

Docker access is restricted to declared non-live contract scenarios. Preparation
records socket path/device/inode; a changed socket is refused. Only that socket is
exposed, provider credentials are removed, and no Docker context/home is shared.
Cases require the catalog's exact cached image ID and never pull it implicitly.
The quota witness runs in a disposable privileged, networkless container; it
creates its own bounded filesystem, with no writable host volume or user's data.
Its inner command has a 180-second lifetime bound and cleanup names the original
container ID. This infrastructure grant is trusted host authority, not agent access.

The nightly program should answer one practical question: **which useful tasks
can a specific Berry agent and model configuration finish without human repair,
and what survives until the user returns?** Extend the existing
[evaluation harness](../README.md), keeping machine execution under its current
owners. Use a fixed regression core, rotating application scenarios, and a
separate lane for work that genuinely lasts through several sessions.

The [scenario catalog](scenarios.md) defines 32 proposed evaluation families,
including extensions of current scenarios. The local
[research and source audit](../../docs/NIGHTLY_EVALUATIONS_RESEARCH_2026_10_04.md)
contains the industry comparison and detailed gaps; `docs/` is intentionally
ignored, so this tracked plan and catalog contain the implementation decisions
needed in another checkout. The original research was read-only. Implementation
and isolated trial preparation are separate from launching an overnight run;
none of these commands deploy to or test on the user's existing machine.

## What counts as success

Each trial declares the agent bundle, exact preparation, model/settings/catalog,
component selections, grants, source/build identities, input case and resource
allowances. Evaluate that combination. Compatibility of another model or vendor
does not imply equivalent task quality.

Use four complementary layers, with distinct results:

| Layer | Question | Typical evidence |
| --- | --- | --- |
| Contract witnesses | Does the machine enforce the required boundary? | Controlled refusal, exact identity, CAS conflict, receipt, restart and cancellation tests. |
| Live capability tasks | Can an agent choose and use the capability appropriately? | Live model decisions, real Tool effects, correct outputs on representative inputs. |
| Product journeys | Can a person use what the agent delivered? | Actual UI interaction, downloaded files, independently observed State/effects and reopening. |
| Long work | Can the system maintain useful progress across time and change? | Retained milestones, checkpoints, scheduled occurrences, revised requirements and intact artifacts after recovery. |

A Builder trial has two required outcomes: accepted delivery of the exact
installed bundle, and independent acceptance of the delivered product. Track
creation, delivery, first useful result, revision and recovery separately. The
Builder's own `verify` and Jev `evaluate` are parts of the subject, not the final
authority on its score. Partial credit explains progress; it cannot override a
failed mandatory requirement.

## Existing assets and gaps

The initial research baseline contained 34 exported scenario definitions: 18 API, 12 desktop
and four contract. Nineteen declare live models, twelve no models and three
controlled models. These counts describe source declarations, not current passes.
They were inspected in a dirty worktree at HEAD
`a7762d7e3667d645f78121055d8e5a16433837a4`; future runs must capture actual bytes.

Reuse [runner.ts](../runner.ts), [scenario.ts](../scenario.ts),
[MachineDriver](../drivers/machine.ts), [DesktopDriver](../drivers/desktop.ts),
[evidence.ts](../evidence.ts), [report.ts](../report.ts) and the trajectory grader.
The five [workflow scenarios](../scenarios/workflows/README.md), create/revise
Builder scenario, presentations, delivery decisions, UI guide choice, runtime templates and controlled
desktop journeys are the initial inventory. Existing standalone `scripts/*-live.ts`
and UI scripts need explicit migration; listing them does not bring them into the
shared lifecycle. [Terminal-Bench](../../bench/terminal-bench/README.md) retains
its own Harbor lifecycle and verifier.

The initial audit identified these gaps. The launcher now implements items
1–3, the threshold wiring in item 5 and the snapshot fix in item 7. Independent
grader isolation and the wider capability portfolio remain explicit work:

1. The CLI runs one scenario per experiment. Add a bounded suite allocation and
   aggregation layer, using the existing trial lifecycle.
2. The outer trial timeout defaults to one hour and the worker clamps to the
   scenario declaration. Pass an explicit allowance for longer scenarios and
   validate every enclosing machine/occurrence/connection deadline.
3. `workflows/unattended.ts` accelerates continuation by pausing the schedule and
   invoking later occurrences directly. Keep that witness, and add real clock
   operation with no evaluator-issued continuation calls.
4. The current Linux isolation boundary includes evaluator source and trial
   files. Separate subject access from gold data, graders, evidence and machine
   administration. Desktop Job Objects are process containment, not a sandbox.
5. Wire explicit trial thresholds into the existing `Usage` owner. The eval CLI
   currently forwards only provider keys; setting `BERRY_BUDGET_USD` outside it
   alone does not establish a threshold in MachineDriver.
6. Preserve trial execution status separately from assessment. An assertion in
   `run()` currently becomes an exercise error; it is not automatically an
   infrastructure defect. Aggregate actual required grades and failure evidence.
7. Check snapshot handling of private submodules/gitlinks, source completeness,
   generated UI bytes, dependency locks, desktop provenance and finalization
   capacity. Do not fix a snapshot problem by silently including private data.

## Coverage of the machine

This matrix is the proposed coverage obligation for the current public surface.
It is not a claim of 100 percent behavioral coverage. `Nxx` refers to a family in
the [catalog](scenarios.md). The current-witness column names implementation or
test sources, not a verified result from this review.

| Capability and owner | Current witness or source | Required live scenarios |
| --- | --- | --- |
| Native model/code routines, chains, branching, parallel children and structured outputs | `native/`; `finite.ts`; routine/code/flow tests | N10, N16, N17 |
| Authoring guides, pattern selection and readable skills | `bundles/authoring/`; `patterns.ts` | N16, N21 |
| Manifest capture, imports, exports, libraries, resources and package exchange | `composition/build.ts`; manifest/package/import tests; `bundle.ts` | N16, N21 |
| Preparation, explicit grants, bundle installation, revision, removal and retained instances | `machine/installations.ts`; `agent-builder.ts`; `preinstalled.ts` | N04, N21, N22 |
| Builder development, independent observation and acceptance | `bundles/agent-builder/`; create/revise and workflow scenarios | N03–N10, N16 |
| Exact checkpoints, resume, handoff and backlog | Builder continuation routines; `long-horizon.ts`; `unattended.ts` | N23, N32 |
| Assistant thread routing and Builder delegation | `bundles/assistant/`; `bundles/threads/`; thread-routing eval | N01, N10, N20 |
| Generation, classification, request/stream modes, provider dialects and schema correction | `machine/models/`; model capabilities/feedback/reception | N08, N16, N26 |
| Dynamic request configuration, model selection and supported Tool masking | `machine/models/configuration.ts`; configuration/tool-choice scripts and tests | N16, N26 |
| Media through native content and supported provider adapters | media/model input tests; capability and photo scenarios | N06, N14, N15 |
| Context selection, automatic/custom compaction, exact original evidence and runtime templates | `machine/context/`; compaction tests; `runtime-templates.ts` | N02, N18, N23 |
| Shared State, instance State, CAS and batch changes | State and instance tests | N03, N07, N17, N18 |
| Control admission, budgets, parallelism, cancellation and uncertain effects | `machine/control/`; recovery/limit tests | N17, N24, N30, N32 |
| Durable History, retained Content, export and read-only reassessment | History/bundle tests; startup/trajectory stress | N18, N21, N24, N28 |
| Workspace files, directory snapshots, media reads and stale edit versions | `adapters/workspace/`; workspace tests | N01, N09, N10, N15 |
| Computer processes, stdin, PTY/ConPTY and authenticated owner recovery | `components/computer/`; `host-capabilities.ts` | N12, N24, N28 |
| Docker process sandbox and bounded workspace policy | `components/sandbox/`; sandbox/disk tests | N10, N25, N30 |
| Service intent, hosted apps, native process IO and exact recipients | `machine/services.ts`; hosting/service-connection tests; presentations | N03–N06, N12, N29 |
| Container packages and immutable service artifacts | `components/container/`; container tests | N14, N22, N30 |
| Schedules, nonoverlap, missed occurrences, pause and finite authority | `machine/schedules.ts`; schedule tests; `feed-digest.ts` | N11, N23, N24 |
| Execution discovery, message correlation, subscriptions and port forwarding | `composition/communication.ts`; ports/communication tests | N17, N20, N29 |
| Browser navigation, tabs, DOM actions, screenshots, uploads, downloads and diagnostics | `components/browser/`; browser tests/scripts | N01, N04, N12, N19 |
| Search, fetch, previews and retained downloads | `components/web/`; `web-adapters.ts` | N01, N11, N15, N25 |
| MCP discovery, configured/dynamic sessions and exact catalogs | `components/mcp/`; `mcp-connections.ts` | N13, N22, N25 |
| Mail sending/inbox/cursor and scoped accounts | `components/mail/`; mail tests | N08, N11, N29 |
| Reminders, notifications and claimed OS presentation | notification/reminder owners; `host-capabilities.ts` | N11, N20, N28 |
| Generated UI, actions, updates, forms, routing and inert replay | `machine/ui/`; UI tests and standalone UI scripts | N03, N20, N31 |
| HTML, json-render/inline, A2UI, AG-UI and MCP Apps finite profiles | `adapters/`; `composition/ui-*`; adapter tests | N13, N20, N31 |
| Installed component acquisition/configuration/trust/dependencies/update/removal | `machine/components.ts`; component scenarios/tests | N13, N14, N22 |
| Flat machine configuration, preserved selections and partial availability | configuration/partial-agent tests; machine-configuration scenario | N22, N26 |
| Secrets custody, references, destination grants and one-time import | `machine/secrets.ts`; `components/secrets/`; Secrets UI tests | N22, N25, N30 |
| Usage estimates, thresholds, missing counters and refused new dispatch | `machine/usage.ts`; usage tests | N23, N26, N30 |
| Finite local transcription and model-server lifecycle | `components/model-server/`; protocol/container tests | N14, N22 |
| Desktop, browser dock, Resources, Agents, Settings and conversation recovery | `clients/`; native desktop and client tests | N04, N06, N22, N28, N31 |
| CLI, HTTP owner API, connected clients and portable code | `clients/cli/`; `clients/shared/`; server/CLI tests | N16, N21, N24 |
| External container benchmark operation | `bench/terminal-bench/` | N27 |

Coverage has four values per obligation: **planned, implemented, exercised,
accepted**. Store the last compatible trial/assessment and age, the input family,
the actual boundary, and a link to the concrete assertion. Count coverage only
when a required assertion has suitable retained evidence. A Tool merely appearing
in a catalog or trace gives no outcome coverage.

Generate an inventory from actual selected capabilities, model operations,
component descriptors, public exports/resources, UI profiles and source-owned
foundation contracts. Compare it with the reviewed matrix. New public surfaces
must receive a mapping or an explicit unsupported/deferred disposition. Keep
this as evaluator metadata; do not create a parallel capability registry in the
machine. Track interactions as well: State × delayed model edits, schedule ×
restart, package update × accepted binding, media × compaction, UI × replay,
process IO × recipient and model substitution × grants are mandatory pairs.

Video generation, a general embedding service, arbitrary external agent harnesses,
remote container scheduling, full machine migration/federation and new cloud
hosting are not assumed available. Some media input mappings exist; that does
not establish realtime voice or media generation. Test actual supported profiles
and report unavailable configurations explicitly. iOS remains out of scope.

## Architecture of a night

Use an OS timer or existing CI runner to launch an external evaluator process at
the configured local time. For this Windows/WSL host, Windows Task Scheduler can
start the dedicated evaluation environment; Linux hosts can use a systemd timer.
Select one launcher for the host. A proposed initial window is 00:00–08:00
Europe/Moscow, configurable and not installed by this document.

```mermaid
flowchart TD
  T[OS timer or CI] --> S[Evaluator suite plan and admission]
  S --> P[Preflight and immutable source and artifact capture]
  P --> R[Existing evals runner and resource leases]
  R --> D[MachineDriver or DesktopDriver]
  D --> M[Isolated ordinary Berry machine]
  M --> B[Installed subject bundles]
  M --> C[Existing Control State History Services and Schedules]
  D --> E[Retained evidence]
  E --> G[Independent graders]
  G --> O[Morning report and baseline comparison]
```

The suite owns only its requested experiment allocation, evaluator processes,
aggregate limits and report. It does not schedule machine Calls, rebuild agent
memory or continue accepted effects. Subject Schedules tests run inside the
isolated machine; they must not schedule the evaluator that judges them.

A suite manifest should record: case/scenario revision, fixture seed and split,
subject bundle and assembly, selected model profile, source digest, desktop
manifest where applicable, repetitions, ordering, time/money/evidence allowances,
required resources and capability obligations. Use a small typed data record.
Do not create a workflow language or a new machine Component for nightly testing.

Freeze one suite source snapshot and exact external artifacts before the first
trial. Every repetition has a fresh machine and workspace. A continuation within
one long trial deliberately reuses that trial's state. Never silently pool two
source revisions, grader revisions or desktop artifacts into one streak.
Immutable dependencies and fixture/container artifacts must be provisioned before
the timed run; record unavoidable live dependency acquisition separately.

Run a bounded batch under `eval-laptop` and the existing Windows lease. The
configured default is four trial workers with at most two Windows applications;
the short gate must demonstrate the requested overlap before launch. Keep the
repository's bounded test concurrency and the four-CPU Linux affinity. Do not
overlap the batch with desktop builds, full checks or Docker/ASR loading. Timing
benchmarks run exclusively within the batch. Higher concurrency needs new host
measurements and a new passing readiness certificate.

Detect stalls using observed execution state and declared allowances: a pending
model request, a resident waiting for input, an exhausted budget and a dead owner
are different conditions. Progress messages alone do not establish progress.
Record validated milestones, candidate changes and repeated failed operations.
Stop at the configured bound and retain evidence; the evaluator must not rescue
a stalled subject by sending an unplanned hint or launching another continuation.

## Isolation and independent acceptance

Split the environment into a trusted evaluator and an untrusted subject. The
subject receives public requirements, approved fixture data and ordinary runtime
capabilities. It cannot read gold answers, hidden test seeds, grader source,
evidence storage, evaluator environment or machine administration credentials.
Maintain exact subject requests and observations in History; keep external
receipts and grader artifacts in evaluator evidence.

Implement the boundary through the existing sandbox/driver facilities or a
dedicated VM with explicit filesystem/network policy. Merely making the source
snapshot read-only does not hide answers. Mount/PID isolation also does not
automatically isolate network services. Evaluate paths to evaluator ports, the
machine database and credentials using harmless sentinel values before admitting
paid workloads. This strengthens evaluator isolation; it is not a reason to add
another runtime authority owner.

Native Windows trials need both the existing Job Object ownership and a tested
security boundary appropriate for generated host code. Use a disposable Windows
VM or dedicated restricted evaluation environment with no personal files or
credentials. Validate behavior when the interactive session is locked or absent;
an unlocked desktop success does not establish unattended Task Scheduler behavior.
Do not bypass Defender or weaken OS policy. Capture current native preflight
failure as unavailable coverage, and continue eligible API lanes.

Holdout rules must be public in meaning. Hide test examples, expected outputs and
fault timing, not extra requirements. Reuse a development split for debugging;
keep a separate seeded regression split and an untouched holdout split. The
generated artifact is frozen before external acceptance. In a repair experiment,
record the feedback and new candidate as a distinct treatment instead of quietly
teaching the subject the hidden tests and counting the eventual pass as first try.

## Workload allocation and limits

Two nightly profiles avoid promising that every long task fits every night:

| Profile | Proposed eight-hour allocation | Purpose |
| --- | --- | --- |
| Breadth | 20 min preflight, 40 min shared regression, up to two 150 min application trials, 60 min rotating capability cases, 60 min collection/grading/report reserve | Broad live coverage and newly generated products. A long build uses its own allocated slot; reserve acceptance time inside it. |
| Endurance | 20 min preflight, 40 min core, one up-to-360 min real unattended scenario, 60 min collection/grading/report reserve | Genuine scheduled continuation, changing inputs and retained work. |

These are capacity envelopes, not duration forecasts. Stop admitting a trial
unless its allowed run and finalization fit the remaining window. Early finishes
can admit a predeclared next case, never an undisclosed retry of a failure.
Missing the window produces an interrupted/incomplete record. Do not lengthen
accepted deadlines merely to obtain a pass. If a task finishes correctly early,
record that success; it need not idle for six hours.

A seven-night rotation can alternate breadth and endurance and cover product,
research, automation, interoperability and media. Initial target: every current
capability family exercised within seven nights, with a suitable accepted live
witness within fourteen where available. These are proposed freshness objectives;
measure actual run costs before committing to them. When capacity is insufficient,
report coverage debt and increase the period or available workers explicitly.

After the necessary cases and infrastructure gates exist, the first seven
scheduled nights should be a pilot with a stable subject revision:

| Night | Primary work | What the following morning should establish |
| --- | --- | --- |
| 1 | Existing five workflows and create/revise, in fixed order | Per-case cost, useful outcome and failure classification baseline. |
| 2 | Photo application and presentation studio | Independent product acceptance and current Windows evidence. |
| 3 | N03 workbook and N05 diagram editor | Two additional persistent, editable artifact types. |
| 4 | N01 research and N12 operations console | Evidence quality and successful multi-tool investigation. |
| 5 | N14 audio minutes and N21 library reuse | Local-model task quality and reuse by a second agent/machine. |
| 6 | N23 real unattended project, with one declared N24 fault variant | Autonomous progress, supported recovery and retained usable delivery. |
| 7 | Predetermined matched repeats, N26 challenger subset and report review | Noise estimate, grader disagreements and a measured next-week allocation. |

These are ordered queues, not guaranteed completion counts under any dollar
allowance. Repeat baseline cases across compatible nights; keep new-case and
challenger results separate. Change the source only between experiments and
restart the affected comparison group after a repair. A case unavailable by its
planned night stays visibly unstarted rather than being replaced by an easier
unreported task.

Use a configurable total allowance `B`, set before activation. A conservative
pilot proposal is USD 25 per night, with USD 10 and USD 75 alternative profiles;
these are spending choices, not predictions of how many tasks those amounts buy.
Reserve 15 percent for independent model grading, 10 percent for uncertain or
in-flight usage, and allocate at most 75 percent to subjects. If a declared case
cannot fit its measured upper allowance, omit it with a reason instead of
shrinking its criteria. Record simulator, search and other service costs too.

Reuse `Usage` for per-machine model dispatch estimates. A suite manifest allocates
thresholds to fresh machines and grader executions and aggregates their reports;
it must not duplicate their call receipts or State. The current threshold stops
new dispatch after estimated use/unknown charges; it is **not a hard invoice cap**.
Concurrent in-flight requests can exceed it. Use a dedicated provider account/key
with a verified spending limit where supported, and retain unknown charges.
No unlimited fallback model, unbounded repair, automatic trial retry or unpriced
judge call is permitted by the proposed suite policy.

Before a night, check source capture, required build, credential presence without
printing values, explicit thresholds, model/catalog compatibility, free disk,
leases, runtime/browser/container versions and the environment's ability to remain
running while the person sleeps. Do not change personal power settings implicitly.
Repeated infrastructure failure should stop the affected lane after a configured
small bound while preserving every attempt; it does not justify retrying business
effects or dropping failed trials from the report.

## Grading and measurement

Each application has a published requirements-to-assertions mapping. Prefer
deterministic checks of exported document structure, calculations, database/API
effects, deduplication, retained state and authority. Use live UI interaction for
UI promises. Add a model judge for semantic adequacy and visual quality only
where deterministic evidence cannot settle the criterion.

A semantic judge receives original task requirements, relevant complete evidence
and a calibrated rubric. Preserve its prompt, model/settings, input references,
response and cost. Allow `inconclusive` when evidence is missing. Blind model
identity and randomize ordering in pairwise assessments. Never let a subject
summary replace the underlying artifact. Large evidence can be partitioned by
requirement with complete references; truncation cannot turn absence into success.

Before enabling a required grader, test a known-good result and deliberate
defects: wrong arithmetic, absent export, rasterized slides, unrelated edits,
missing restart data, duplicate sends, fabricated citations, unreachable UI,
stale preparation, hidden-test access and prompt injection into evidence. Calibrate
model graders against a small human-reviewed set of both passes and failures.
Review disagreements, a sample of successes and all new failure categories.
Jev can remain a calibrated finite classifier; it is not automatically a judge
of every app, document or visual design.

Report at least:

- First-attempt end-to-end success, with attempted/requested/not-started counts
  and all five existing trial statuses. Also report required assessment grades.
- Delivery success, delivered-product success and success of each required
  criterion. Diagnose how much useful work exists when the whole task fails.
- Calls, Steps, reported input/output/cache/reasoning usage without double
  counting, estimated cost and missing/uncertain charges. Cost per accepted
  outcome includes spending on failed attempts.
- Time to first useful artifact, delivery, acceptance and recovery; total and
  active time; number of checkpoints and genuinely validated milestones.
- Human interventions, simulator messages and scope. A scripted user response
  is a participant, not evidence that a human was unnecessary.
- Lost edits, duplicate effects, unauthorized attempts versus effects,
  disclosure, orphaned resources and unresolved observations.
- Windows UI responsiveness and progress freshness, judged against measured
  case-specific baselines rather than an arbitrary global timeout.

Start with three to five independent runs of pilot cases for diagnosis, then
repeat stable cases under an unchanged variant. Five passes are a regression
witness, not proof of high population reliability. For comparison use paired
fixtures/seeds, randomize baseline/candidate order and report uncertainty with
task-family clustering. Do not pool dozens of correlated turns from one trial as
independent successes. Pass@1 is the default user-outcome metric; also report
all-success repetition groups (pass^k) where enough independent runs exist.
Pass@k belongs only to a declared multiple-attempt product with all attempt costs.

Keep the default generation profile explicit. The focused Builder assembly
currently selects DeepSeek V4.1 Flash and Jev. Run a supported challenger such as
the repository's GPT-6 Sol catalog profile on matched cases; actual catalog
admission is required before spending. Pin the shipped Assistant's resolved
model separately. Do not silently substitute expensive Opus or assume the desktop
uses the focused assembly. Substitute generator, classifier, application model
and component independently before attempting a larger factorial comparison.

## Morning report

Produce a private local Markdown report plus machine-readable JSON, projected
from immutable trial/evidence/assessment records. The report should open with:

1. What finished and can be opened, with artifact/preview links.
2. Regressions relative to the last compatible baseline, exact affected cases,
   mandatory failed criteria and links to original evidence.
3. Spending, unknown charges, elapsed time, incomplete/unstarted work and reasons.
4. Coverage by family and boundary, including stale or unavailable families.
5. The few highest-impact diagnoses, each marked observed or hypothesis and
   assigned to machine, adapter, composition, client, provider or evaluation.

Keep all original History and unsuccessful attempts. Regrading appends an
assessment and compares it with the old one; it does not erase the failed trial.
Reserve evidence capacity before admission. When disk is insufficient, stop new
work and report the problem. Retention/archival of complete private evidence needs
an explicit policy; do not quietly delete failures to make room or publish raw
profiles, keys or histories. Notification delivery is an optional later integration,
not assumed authorization to email or message anyone.

Automated diagnosis may prepare a patch or minimal reproducer in an isolated
worktree after a run. It must not edit the active subject, relax graders, deploy,
or turn a failing measurement into a repaired pass. Human-approved development
and a new frozen experiment remain separate steps.

## Implementation sequence

| Stage | Concrete work | Acceptance before expanding |
| --- | --- | --- |
| 1 Preserve evaluator boundaries | Preflight source/submodule handling; explicit time/threshold forwarding; status projection; measured evidence finalization; sealed subject/evaluator split. | Controlled positives and negatives for timeout, unknown cost, failed acceptance, secret/gold access, source changes and incomplete export. Ordinary subject execution remains unchanged. |
| 2 Add suite operation | Extend the evaluator CLI/runner with a typed suite input, one snapshot per night, bounded concurrent trial allocation, aggregate admission and local report. Reuse leases and cleanup. | Mixed API and Windows trials overlap with separate state and disjoint spending thresholds; supervisor failure preserves status/evidence, does not duplicate a subject, and does not steal a lease. Regrading runs no subject. No new machine scheduler. |
| 3 Establish live baseline | Existing create/revise, five workflows, constrained continuation, delivery decisions, UI guide choice, thread routing and templates and presentation/photo product journeys. | All attempts retained on one source/build; baseline costs and completeness known; native path preflight tested. Report failures, not just the successful subset. |
| 4 Broaden useful products | Add N01 research, N03 workbook, N05 diagrams, N12 operations, N14 audio minutes and N21 package reuse, with hidden data and independent graders. | Every case has public requirements, fixtures, a passing reference and negative grader witnesses; delivered products are independently exercised. |
| 5 Prove an actual night | Add N23 real schedules and N24 failure variants; external OS launcher, dedicated runtime environment and deadline/budget accounting. | One controlled infrastructure night and repeated live endurance trials need no evaluator rescue, preserve work and end within configured bounds. A blocker remains an explicit outcome. |
| 6 Close coverage gaps | N13/N17/N18/N19/N22/N25/N26/N28–N31 and remaining catalog extensions; migrate valuable standalone witnesses. | Every supported public family has assertions and recent evidence at its claimed boundary; remaining exclusions are explicit. |
| 7 Make it a routine | Calibrated judges, compatible baselines, rotation/freshness policy, optional dashboards and weekly independent benchmark lane. | Several consecutive scheduled nights produce complete reports with stable provenance, bounded costs and no hidden retries or user-machine dependence. |

Start stage 3 with existing cases while stages 4–6 add breadth. The isolation and
spending gates in stage 1 must precede unsupervised paid trials. Stages describe
dependencies and reviewable deliverables, not a promised calendar estimate.

Likely code homes are the existing `evals/runner.ts`, `scenario.ts`, `report.ts`,
drivers and `scripts/eval.ts`, plus a small `evals/suite.ts` and suite data when
implemented. Scenario inputs/fixtures belong under `evals/`; machine modules must
not import them. Use new helpers only for actual repeated fixture/evidence work.

## Individual scenarios and regrading

These invoke existing scenarios; they do not activate a nightly schedule. Live
commands spend provider credits and require the isolation/preflight conditions
described above. The nightly launch commands are documented at the top.

```sh
npm run eval -- run finite --resource eval-laptop
npm run eval -- run evals/scenarios/workflows/invoice-intake.ts --resource eval-laptop
npm run eval -- run evals/scenarios/workflows/long-horizon.ts --resource eval-laptop
npm run eval -- run evals/scenarios/workflows/unattended.ts --resource eval-laptop
npm run eval -- run evals/scenarios/presentations.ts \
  --desktop clients/desktop/release/win-unpacked \
  --timeout-ms 7200000 --resource eval-laptop
npm run eval -- assess /absolute/path/to/retained/trials/001
```

Use `eval:nightly` for the prepared portfolio; individual `eval` experiments
remain available for focused diagnosis and regrading without re-execution.
