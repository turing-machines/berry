# Evaluation harness

`cloud-auth-mail` is an explicitly selected live Cloud notification witness.
Its input specifies the public staging `origin`, an already reserved isolated
`dev-witness-...` or `dev-berry-...` recipient `address`, its receiving `webhook`,
and an accessible `chromium` executable. The address must not belong to a human
or an existing authentication account. Only this scenario and `resend-receiving`
import `RESEND_API_KEY`. It requests signup, verification resend and password
reset once each, observes their actual delivered content, follows links in a
fresh browser, and checks password replacement, old-session revocation and
single-use reset. Read-only polling tolerates a newly listed event's temporarily
unavailable content; it never retries notification requests. Test sessions are
closed, and the dormant test identity remains; no account activation, quota,
enrollment or inference is requested. Full notification links stay in private
trial evidence. Regrading performs no network operations. Use a short persistent
temporary root, for example `TMPDIR=$PWD/artifacts/e`, to retain records across
host restarts without exceeding Chromium's Unix socket path limit.

`cloud-recovery` is the read-only post-deployment counterpart. Supply `origin`,
`chromium` and the reviewed `scriptSha256`; it matches the deployed asset bytes
and checks missing, rejected and invalid reset links. It makes only GET requests
and needs no provider or user credentials.

`mail-component-upgrade` seeds only its isolated Windows machine with the exact
Resend 2 and Account Mail 1 descriptors retained from `f4f19e68`, then chooses
Resend 3 and Account Mail 2 through the packaged component settings UI. It checks
saved configuration, permissions and completed work across reopening, without
credentials, provider requests or correspondence. Use a completed `--desktop`
distribution and `--resource eval-laptop`.

`resend-receiving` is an explicitly selected, read-only live provider witness.
Supply a JSON input with `address`, `webhook`, `event`, `email` (the original
received-email ID), and `textSha256` (SHA-256 of the original synthetic letter's
UTF-8 plain text after trimming its trailing whitespace). Use only designated
test correspondence. Run `npm run eval -- run evals/scenarios/resend-receiving.ts
--input /path/to/input.json --resource eval-laptop` with `RESEND_API_KEY` already
set. This credential is imported only for that explicit scenario. The witness
reads the selected original letter, reopens its resource, checks the coverage
boundary and refuses another recipient before loading content. It never sends,
replays a webhook or changes provider settings; regrading never contacts Resend.
Full letter evidence remains in the private trial. Sending, all customer account
permissions and long-term provider retention are separate acceptance boundaries.

`evals/scenarios/account-mail.ts` verifies Account → Email against a controlled
HTTP peer in an isolated Windows profile. It checks rename/aliases, clipboard,
Read/Send permissions, revocation, conflicting edits and exact pending-request
recovery after restart. Use a completed `--desktop` distribution and
`--resource eval-laptop`, with `OPENROUTER_API_KEY=fixture-no-inference`.
The fixture never sends email or calls models. PostgreSQL ownership and actual
delivery are separate acceptance boundaries.

One runner evaluates machine contracts and agents running on the machine.
A scenario defines interactions and criteria. Drivers own temporary resources;
graders read retained evidence. None of these introduce machine execution types,
change model admission, or replace the machine's History.

The design and primary-source research are in
[Evaluation harness architecture](../docs/EVALUATION_HARNESS_ARCHITECTURE.md).
`docs/` is intentionally ignored by Git; this tracked guide is sufficient to run
and extend the harness in another worktree.

The [nightly evaluation guide](nightly/README.md) documents `npm run eval:nightly --`
for preparation, live smoke checks, detached launch, status and stop, with one
source snapshot and a shared model budget. Its [32 scenario families](nightly/scenarios.md)
define the broader coverage roadmap. The executable catalog and coverage report
distinguish implemented witnesses from remaining gaps.
The nightly supervisor owns one host allocation and can run up to four isolated
trials within it, including two independent Windows applications. Shared resource
leases still serialize competing supervisors. Timing benchmarks run exclusively;
concurrent model dispatch thresholds are reserved from the same night budget.
The [first-night review](nightly/review-2026-10-05.md) records the 21-minute stop,
accounting/cancellation repairs, expanded long-work cases and validation limits.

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

`preinstalled` is a Windows product witness for a fresh packaged machine. It opens
Agent Builder through Agents, removes its installation, reopens the desktop and
checks that both opened instances survive while only Assistant remains installed.
No message is sent and no inference is allowed. The machine itself opens without
a provider key. This scenario needs prepared model-dependent defaults: use
`OPENROUTER_API_KEY=fixture-no-inference` and a completed `--desktop` distribution.
The isolated launcher supplies the fixture through the normal one-time custody import. State, credentials and windows remain inside
the evaluator's isolated profile.

`evals/scenarios/host-capabilities.ts` checks a packaged Windows notification feed,
one shared ConPTY screen with human and Tool input, and authenticated process
reattachment after killing only the isolated backend. It retains original launch
counts and full machine History. Use the same fixture credential and `--desktop`
as `preinstalled`. It verifies a claimed OS presentation attempt, not toast
visibility, and performs no inference or external correspondence.

`evals/scenarios/client-navigation.ts` checks Home as the pinned startup conversation:
no Close or replacement action, no duplicate taskbar entry, retained draft on
return/reload, and exact initial identity after provider loss. It also checks the taskbar,
agent management and update review, History search, retained drafts, both
themes, narrow layout, keyboard dialog dismissal/focus and native Browser view
visibility beneath a modal. Taskbar checks cover all four edges, preference
restoration on reload, retained drafts, and usable controls at wide, narrow and
short viewport sizes. It disables only the isolated machine's provider to verify
that saved work stays accessible, diagnostics are disclosed on request,
and removal requires confirmation without deleting history. Use
`OPENROUTER_API_KEY=fixture-no-inference`, a completed `--desktop` distribution
and `--resource eval-laptop`. No inference is allowed.

`evals/scenarios/components.ts` checks General, Components, Secrets tab order and
sets a controlled credential through the standalone Secrets tab in packaged Settings,
selects it for OpenRouter, verifies OS-wrapped key custody, applies changes and
observes the now-prepared default applications. It creates a Resend key through
the shared contextual editor, then edits Mail configuration and Agent access,
distinguishes pending selection from applied activation, reopens the same isolated
machine, observes the configured mailbox without network access, and removes the
component while preserving its earlier outcome. It also checks the optional
Browser view and enumerates audio endpoints through the packaged Windows Audio
component's granted `devices` Tool, without opening a microphone. It also checks
actual device names and explicit read-only refresh in component Settings. Supply a completed `--desktop` distribution; the scenario supplies
its own non-provider fixture value through the UI. This is a management and
lifecycle witness, not real mail delivery or model quality.


`evals/scenarios/component-settings.ts` checks the actual web client without models:
manage a credential through the sole Secrets page, verify tab order and removal,
acquire an independent package, install it, edit nested settings, reopen and remove.
It refuses stale credential edits and verifies that saved configuration contains
only explicit overrides, including values deliberately equal to package defaults.
Its input is `{"chromium": "/absolute/path/to/chrome"}`; the executable must be
available inside the trial's isolation boundary. The trial records its digest,
builds a copy of its frozen source, and retains screenshots plus full History.
Run with `--resource eval-laptop`. It is separate from native Windows acceptance.

`evals/scenarios/machine-configuration.ts` changes the flat package configuration,
removes Serper, reopens and checks an exact prepared agent's visible warning. Its
available branch still completes; its missing search operation refuses without
external dispatch. Restoring the component clears the warning while preserving
the accepted preparation and prior result. Browser overrides survive reopening.
Supply `--desktop`; no provider credential or inference is needed.

`evals/scenarios/cloud-account.ts` opens the built-in Account tab in a packaged
Windows machine, checks shared RN forms and local refusal without external
requests, and retains its identity across reopen. Supply `--desktop` and
`--resource eval-laptop`; no credentials are needed. This verifies packaged account
presentation and retained identity. Separate controlled HTTP tests cover signed
session custody, profile changes, purchase recovery and model access; it does not
certify live packaged payment or billed inference. Public Cloud client bytes are
captured with source snapshots; private server files remain excluded.

`evals/scenarios/mcp-connections.ts` checks dynamic MCP on a packaged Windows
host with MCP settings selected through component administration: denied authority before process start,
exact catalog replacement, stale-call refusal and no automatic restart of a
dynamic connection after reopening. It uses the fixture credential and `--desktop`
without inference or external endpoints. Desktop journeys may pass an explicit
nonsecret host configuration to `DesktopSession.launch`; the harness retains it
as evidence and keeps it inside that trial's profile.

`evals/scenarios/startup-stress.ts` measures reopening and resetting isolated
SQLite histories. Input fields are `records` (up to 100000), `perExecution`
(one long execution or distributed records), and optional `payloadBytes`
(0 reuses one exact value; 1–1024 creates unique payloads). For example:

```sh
printf '%s\n' '{"records":100000,"perExecution":100000,"payloadBytes":1024}' > /tmp/berry-startup-case.json
npm run eval -- run evals/scenarios/startup-stress.ts --input /tmp/berry-startup-case.json --resource eval-laptop
```

The fixture initializes ordinary canonical commits without paying for individual
durable appends. Timings exclude fixture construction and evidence export. The
scenario retains full pre-reset History, validates every restored message and
completed outcome, checks no work was redispatched, and exercises HTTP reset,
Host shutdown and a fresh owner on the same port. It reports storage opening,
execution replay, reset completion and total reset separately. This is a contract
witness on the runner's filesystem, not installed desktop startup, power-loss
durability, append throughput or arbitrary application quality.

`evals/scenarios/desktop-startup-stress.ts` takes `fixture` (an absolute path to
the retained canonical `history` evidence from a single-execution stress trial)
and `records` (10000–100000), plus the usual `--desktop` distribution argument.
Use `kind: "trajectory"` with the model trajectory fixture; the default `ports`
uses the original message-only fixture. Trajectory records include five commits
per model exchange plus three lifecycle commits; pass the requested round count.
It seeds only an unopened isolated Windows profile, measures the packaged
backend through DesktopSession, and resets through Settings → Reset machine →
Erase and restart. Success requires the new generation and an enabled composer
Send button for an unsent draft. It retains histories before and after reset.
Use an explicitly controlled OpenRouter credential: these completed fixtures and
the idle startup make no model request. The [audit](scenarios/startup-stress.md)
separates these native Windows measurements from the contract timings above.

`evals/scenarios/trajectory-stress.ts` measures the model storage path at 10000
or 100000 records (`records` input). It retains real OpenRouter-prepared request
documents and completed context exchanges with unique evidence, moving base to
keep eight active turns. The fixture records completed calls without dispatching
inference. It verifies the final exact request, full original trajectory, bounded
selected-window reads, SQLite reopening and HTTP reset, retaining pre-reset
History. Seeding runs in a separate process that exits before opening is timed,
so fixture construction cannot retain a second full journal on the measured heap.
This complements the runtime automatic-compaction, retry and restart
tests; it does not evaluate summary quality or live append throughput.

`evals/scenarios/runtime-templates.ts` checks five independent live Luna/Jev
compositions selecting caller inputs, completed plan outputs and instance State
before inference, then reopens their retained results. It uses the ordinary API
and isolated assembly. `evals/scenarios/agent-builder.ts` exercises creation and
revision through the shipped builder; `model-feedback.ts` independently checks
its Jev decisions. `agent-builder-workflow.ts` and the five applied scenarios in
`evals/scenarios/workflows/` ask the builder for a workflow and judge the
installed result on inputs it never saw; see their
[README](scenarios/workflows/README.md). These API witnesses do not establish
desktop task quality.

`evals/scenarios/model-capabilities.ts` checks image input, one ordinary native
Tool call and the returned receipt on explicitly selected catalog connections.
Pass an input JSON object with a `connections` array. Its fixture grants DeepSeek
V4.1 Flash and GPT-6 Sol, each in request and stream mode. The grader checks the
recorded model identity and retains the complete History. This narrow live
compatibility witness does not establish coding quality, document understanding
or successful application delivery.

```sh
printf '%s\n' '{"connections":["openrouter-deepseek-v4.1-flash","openrouter-deepseek-v4.1-flash-stream","openrouter-gpt-6-sol","openrouter-gpt-6-sol-stream"]}' > /tmp/model-capabilities.json
npm run eval -- run evals/scenarios/model-capabilities.ts --input /tmp/model-capabilities.json --resource eval-laptop
```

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
`agent: "agent_builder"` addresses the shipped Agent Builder on the same assembly.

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
after a crash. The Windows desktop driver owns its descendants through a Job
Object; ordinary detached descendants are included. Generic ProcessDriver alone
is not Windows crash containment; use DesktopDriver for native product journeys.

## Native audio and local ASR

`evals/scenarios/audio-native.ts` is a Linux contract/integration witness. It
starts the existing local model service with Parakeet, configures one private
ALSA file PCM backed by the null plugin, and invokes the ordinary
`berry/audio-capture` composition. No host microphone is opened. Capture bytes,
model revision, original outcomes, all calls, reopened observations, Usage and
full History remain available to an independent grader. The grader compares
retained source/captured PCM directly and computes normalized word error rate
from the actual transcription outcome; its threshold is 0.15 on the supplied
excerpt only. This is not a representative ASR benchmark, device fault test,
component installation journey or Windows/macOS product acceptance.

Provision dependencies explicitly before the run. The input is:

```json
{"provision":"/absolute/real/node_modules/.berry-audio-eval"}
```

The directory must live under this worktree's real `node_modules` directory,
which the existing isolation already mounts read-only. Do not broaden the mount
to a user home, arbitrary model cache or an existing machine. Required layout:

| Path | Required content |
| --- | --- |
| `runtime/` | A complete Python 3.12 installation accessible inside the existing dependency mount. A symlink to an otherwise hidden user installation is insufficient. |
| `venv/bin/python` | A venv based on that runtime, with `components/model-server/service/requirements.txt`. For CPU evaluation, install the pinned CPU Torch 2.8.0 wheel explicitly before the remaining requirements; no CUDA packages are needed. |
| `models/parakeet.nemo` | Exact published artifact selected by `components/model-server/service/models.json`. |
| `models/tokenizer.model` | Tokenizer from the pinned nano-parakeet source revision in the requirements. |
| `artifacts.json` | `{weights: {url, sha256}, tokenizer: {url, sha256}}`, with actual SHA-256 digests; additional provenance is retained unchanged. The service validates both artifacts before loading. |
| `speech.pcm` | Explicit known speech, signed little-endian PCM16 mono at 16000 Hz, from 1 to 240000 samples. |
| `speech.json` | `{source, source_sha256, pcm_sha256, samples, reference, scope}`: original source URL and hash, PCM hash/count, reference transcript and the limited evaluation scope. |

The 2026-10-05 trial used Python 3.12.14, Torch 2.8.0+cpu, the service's pinned
requirements, CPU with two threads and no quantization. Its model artifact was
NVIDIA Parakeet TDT 0.6B v3 at revision
`541d1f99c6b0c3cd0b11a95167540bb8edefd82b`, weights SHA-256
`3cbdc85877e668ca7b82d0d56770eb1fac76691f55d6b97545e8d61ca588d10d`.
The tokenizer SHA-256 was
`eacec2b0a77f336d4a2ca4a25a7047575d3c2b74de47e997f4c205126ed3135e`.
Its source was `samples/jfk.wav` at ggml-org/whisper.cpp commit
`60c0be6ac8fa71b1a2ae2dd938a31a34a508e774`; all 176000 PCM samples were used.
The source WAV SHA-256 was
`59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e`, and decoded
PCM SHA-256 was `a29462b8ebd467318000e683b9117ade46230d3255ed2024e7db894abd9b38c9`.
Exact URLs, source reference and installed dependency versions are retained in
the trial's `source`, `artifacts` and `runtime` evidence. Transitive dependencies
are observed, not claimed to be fully locked by the service requirements.

```sh
npm run eval -- run evals/scenarios/audio-native.ts --input /tmp/audio-case.json --resource eval-laptop
npm run eval -- assess /tmp/berry-eval-<experiment>/trials/001 --scenario evals/scenarios/audio-native.ts
```

The scenario never downloads dependencies or contacts an existing model server.
Its own ProcessDriver owns the local service and cleanup. Linux must supply
`libasound.so.2`, its file/null plugins and `/usr/bin/python3` for the capture
helper. Remove only the dedicated temporary provisioning directory after the
last trial if no longer needed; the sealed evidence remains independently
gradable without Python or the large model checkpoint. Regrading never runs
capture or inference again.

## Ownership and reproducibility

The [presentation application stress scenario](scenarios/presentations/README.md)
uses the shipped Agent Builder in an isolated Windows desktop, then exercises the
created editor's live agent, manual edits, editable PPTX export and restart.
Its market research, exact English request and acceptance boundaries are tracked
beside the scenario. Run it by source path with `--desktop` and `--resource`.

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
run. This is a source snapshot with explicit host dependencies, not a hermetic
container. Scenarios are trusted repository code. A scenario's services must also
keep authored files and data in its trial.

A subject is not trusted the same way. It can start host processes, and on
2026-10-02 a model that lacked a Tool read the evaluating user's environment
file through `exec` (`/tmp/berry-eval-uiuCVY`). Two mechanisms follow from that:

- **Isolation.** On Linux, when `bwrap` is installed, the worker of an API or
  contract trial and everything it starts run in their own mount and PID
  namespaces (`evals/isolation.ts`). The user's home, the temporary directory and
  Windows drive mounts are empty there. Only the Node runtime, the source
  snapshot and its dependency directories (read-only) and the trial directory
  (writable) are bound back. Other host processes are not visible. The network
  stays shared. `manifest.json` records `isolation: filesystem` or `none`.
  Desktop trials drive a native Windows application and are **not** isolated;
  neither is a host without `bwrap`. The subject can still reach its own trial
  machine's files: this hides the host from the trial, it does not confine the
  subject inside its grants.
- **Detection.** `scripts/eval.ts` gives a trial three provider keys and keeps
  every other host credential in the supervisor. After a trial and on every
  regrade the supervisor searches the retained evidence, including binary History,
  for those values. A found value turns a pass into `inconclusive` and names the
  evidence item in `errors`. The files are not rewritten.
An external desktop artifact needs its own captured build identity; a source
digest does not identify a separately built executable.

Use the same `--resource eval-laptop` in both Codex sessions to serialize heavy
work on this computer. A second owner waits within the configured allowance,
without stealing or terminating the first session's work. After an unclean supervisor
exit, verify the recorded owner has stopped before removing that lease. Separate
worktrees protect source changes; separate trials protect machine data. Neither
alone reserves the user's desktop or bounds total provider spending.
Named leases share the common Git directory across worktrees. Desktop leases
share a physical Windows directory across WSL and native Windows. They are not
a distributed lock service between remote hosts.

## Evidence and assessment

Scenarios declare their evidence byte allowance and may set
`assessmentTimeoutMs` (default 30 seconds, maximum 10 minutes). This separate
budget covers retained-evidence grading, never additional subject execution.
The worker supervisor includes that declared allowance after bounded collection
and cleanup. The presentation scenario retains up to 2 GiB and allows five
minutes for grading its long trace.

History evidence keeps the ordinary canonical bundle format. The bundle reader
validates individual values, exact closure order and the complete ending before
publishing a result. `BundleStore` spools these values to a private temporary
file and exposes read-only History access; graders do not allocate one enormous
JSON string or start another Machine. Interrupted or corrupt inputs discard the
spool. Memory still scales with graph metadata and the largest individual value
or commit, not just a constant byte window.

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

The scenario's `evidenceBytes` is the shared byte allowance. Drivers export
History within the remaining allowance; graders validate the size of the
retained file instead of imposing another hidden export limit. An oversized
stream records a gap and never publishes a partial history as complete evidence.

Evidence hashes detect accidental mutation, not adversarial rewriting by an
owner with access to both files and hashes. JSON/text evidence and diagnostics
are redacted; a changed evidence item records an explicit gap so redaction cannot
turn unequal business values into a false match. Exact binary evidence, including
History bundles, stays private with restricted local file permissions and is not
redacted or automatically uploaded. It is searched for the credentials the
worker knows and, by the supervisor, for the host's other credentials; a match
records a gap or an error and prevents a complete pass. Values shorter than
eight characters are not searched for. It may contain user data, prompts and
model continuations. Do not publish the raw directory as a public report.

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

`evals/scenarios/model-reception.ts` is a live contract diagnostic for one retained
OpenRouter stream request. Its JSON input contains `connection`, `requestFile`
(an exact private prepared-request file), `requestHash` (SHA-256 of those bytes),
and optional `streamTimeout` with `first_data_ms`/`idle_ms`. It saves the complete
input as private binary evidence, records reception timing and the model result,
and never dispatches proposed Tools. Timeout overrides are explicit trial input;
the wire body remains unchanged. This tests reception, not authored agent quality
or the desktop product gate. Keep input/evidence private like full History, use
the shared `--resource eval-laptop` lease and preserve the failed source trial.

The model-feedback scenario exercises the unchanged shipped routing, task review,
builder delivery classifier and UI selection routines with 26 complete
contrastive inputs:

```sh
npm run eval -- run evals/scenarios/model-feedback.ts --resource eval-laptop
```

It uses live Jev in an isolated machine and retains every decision and full
History. The fixture observations test interpretation of missing evidence,
stale candidates, uncertain effects and actual defects; they are not observations
of a generated application. Delivery cases compile the exact shipped `evaluate`
source with inference-free terminals in place of the builder, observer and
report positions, and run it against a real prepared sample. Each case records
the decision and the route the machine took. Accepted cases must return an
installation receipt, and the final selection list must contain exactly those
installations: a refused case that leaves a selection fails the scenario. See [the guidance audit](scenarios/model-feedback.md)
for coverage and evidence boundaries.

The composition-pattern selector has a focused live API evaluation:

```sh
npm run eval -- run evals/scenarios/patterns.ts --resource eval-laptop
```

It starts only Jev and the shipped choose_pattern/content closure on an isolated
machine. Twelve named, behavioral and comparative requests check selection and
exact load results. This is selector evidence; it does not evaluate the task
quality of agents authored from the guides or satisfy a desktop product gate.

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

The Windows driver and developer product scenario now use this runner. The old
standalone Windows product lifecycle is removed. Other legacy live scripts are
**not automatically covered** until explicitly migrated. Contract/API witnesses,
controlled desktop witnesses and a passed harness do not establish five live
builder successes. Distributed scheduling, universal performance scores,
automatic prompt optimization and a hosted report service are outside this
implementation. New sessions should add their scenarios here instead of copying
another lifecycle or introducing an evaluation path inside the machine.


## Windows desktop

`evals/scenarios/configured-agents.ts` uses an isolated profile with no supplied
provider credentials. It checks that pending public declarations appear in Home
and All agents, preserve setup diagnostics, and support explicit removal without
reappearing after restart. It complements client-navigation's prepared-agent
journey; neither runs paid inference.

Build with `npm run desktop:build -- win32 x64` in the worktree; this builds but
does not deploy or stop the user's application. A desktop trial uses a completed
distribution with `.berry-desktop-files.json` and its pinned capability declaration.
It requires isolated-profile support: a custom `--user-data-dir` must not replace
the user's OS protocol association. Pre-contract builds are refused before launch.
It retains a cache keyed by that manifest, then runs the cached executable and
its packaged Node. A new build reuses unchanged immutable files from a completed
cache through hard links and verifies/copies only changed source bytes. Subsequent trials reuse that immutable
cache; they do not scan/copy the installation again. Neither an existing user
profile nor the user's running backend participates. The distribution identity
is recorded separately from the scenario source; this does not assert they were
built from the same commit. Rebuild your worktree's distribution when changing
runtime/client behavior. Never deploy to the user's installation for an eval.

```sh
# Verify the evaluator, including forced process failures (Windows/WSL).
npm run test:eval:windows

# No paid models: actual Electron + controlled provider + ordinary native machine.
npm run eval -- run desktop-smoke --desktop clients/desktop/release/win-unpacked

# Shipped backend, first setup and actual provider, in an isolated profile.
npm run eval -- run desktop --desktop clients/desktop/release/win-unpacked --input /tmp/request.json

# Full developer product journey, five independently graded attempts.
npm run eval -- run evals/scenarios/development-desktop.ts \
  --desktop clients/desktop/release/win-unpacked --repetitions 5 \
  --resource eval-laptop
```

`--windows-node` overrides the bootstrap Node, defaulting to
`C:\Berry\resources\runtime\node\node.exe`. Trials use the cached distribution's Node.
Dependencies must already be installed. Lockfiles are frozen; Windows resolves
packages against recorded dependency roots because Windows cannot traverse a
WSL snapshot's Unix symlinks. Playwright's installed version must match its
snapshotted lockfile. Shared dependency directories are read-only during trials.

`DesktopDriver.open(context)` launches the isolated client and exposes its actual
origin. `run(journeyPath, input, optionalConnection)` runs a frozen journey module.
An optional connection is for a scenario-owned remote machine, never a user
machine. The driver itself does not select applications or replace user actions.
A journey's default export receives `DesktopSession` and its input. Use the
ordinary `page`, `app` and Playwright `expect`; `connectLocal()` performs first
setup, and `api` observes the connected owner through the shared client. Read
`evals/journeys/conversation.ts` and `evals/journeys/smoke.ts` as minimal examples.
DesktopSession owns profile/workspace, diagnostic collection, screenshots,
History export and shutdown. New journeys must not create another launch loop.

Windows descendants are placed in a Job Object **at creation** using
`PROC_THREAD_ATTRIBUTE_JOB_LIST`, with `KILL_ON_JOB_CLOSE`. The native supervisor
also exits on lifetime-pipe loss or deadline. Ordinary detached descendants stay
in the job. This handles supervisor crashes without targeting unrelated processes
by name. It is resource ownership, not a security sandbox or a guarantee about
external services started through another authority. The witness checks parent
exit, pipe loss, forced supervisor termination and deadline expiry.

The common finalizer retains full History, machine/instance views, page text,
visible screenshots, console/page/network errors and bounded process diagnostics,
including after a failed journey. Missing evidence prevents a complete pass.
No extra guest browser connection dismisses dialogs or supplies focus behavior.
Native hidden/minimized capture keeps its existing unsupported boundary.
Credentials never appear in command arguments; transient private configuration
is removed on normal completion and worker failure. An OS/power failure can leave
private trial files. Raw profiles, bundles and binary artifacts stay private.

The migrated development journey tests photo upload, actual model inference,
UI/process/agent routing and restart persistence. It records exact photo bytes
and source attribution. It refuses an ambiguous service selection instead of
silently choosing the last service. It does not grade beauty through a screenshot
or claim that model-generated applications cannot fail. Add calibrated scenario
criteria when those properties matter.

## Two Codex sessions

Start both worktrees from the same harness commit. Give each session a different
scenario module and its own branch. Each experiment freezes its source before
running; edits during a trial only affect the next experiment. Each trial has a
unique profile, database, workspace, request namespace and output directory.
Desktop ports are assigned dynamically. Do not share the user's machine or a
writable client profile between sessions.

Windows UI runs automatically queue on one physical Windows resource, shared by
WSL and native Windows. Named resources such as `--resource eval-laptop` queue in
the repository's common Git directory, shared by its worktrees. The waiting
allowance defaults to four hours; `--resource-wait-ms 0` requests fail-fast.
Cancellation never steals another evaluator's lease. An interrupted supervisor
can leave a stale lease; inspect its recorded owner/trial and verify termination
before manually removing that specific lease. There is no unsafe PID-only
automatic reclamation across operating systems.

Lightweight API scenarios can run concurrently. Serialize heavy builds/checks
and paid workloads on this laptop. A common resource lease also avoids quota
contention being mistaken for a model or machine regression. One session owns
a shared harness change; commit it separately and let the other adopt that commit
between trials. Do not edit the other worktree or hot-update its active snapshot.
After combining fixes, rerun affected scenarios on the combined revision.

An experiment reports every attempt, including failures and interruption. Five
consecutive passes must come from one source/input/desktop variant. Regrading a
trace is independent of rerunning its subject and cannot erase earlier failures.
Each session should report its source/artifact identity, trial directory,
required grades, trajectory findings and proposed repair layer before changing
machine policy.

`evals/scenarios/component-upgrade.ts` checks a retained Web v1 search-dependent
agent in the packaged Windows backend. The isolated fixture holds an accepted
preparation and a separate completed observation. The journey checks unchanged
selection, original search provider and retained observation across two openings.
Retired unscoped search acceptance remains unavailable until an explicit resource
update; current providers never recreate the historical binding as an alias.
Run without provider credentials and with `--desktop`. It does not
send search requests or evaluate model quality. The ordinary controlled tests in
`tests/component-upgrade.test.ts` additionally execute the retained native agent
and cover both original search providers and an explicitly incompatible change.

## Hosted runtime artifact

`hosted-runtime` version 1 runs the ordinary machine in two successive isolated
runsc containers on an explicitly selected Linux administrator SSH connection.
Build `deploy/machine/Dockerfile` and load that exact image on the host first.
The JSON input supplies `image` (the host daemon's immutable image ID),
`host` (`root@hostname`), `identity` and `knownHosts` (absolute local paths). The
key is read by SSH, never copied into the snapshot, record or remote container.
Strict host-key checking is mandatory. Run with `--resource eval-laptop`.
The explicit `ssh` infrastructure resource requires `modelMode: none` and binds
only those two validated files into evaluation isolation. Provider environment
and ambient SSH agents are omitted; changed file identities refuse admission.
Ordinary agent scenarios and reassessment receive no SSH resource. The fixture
passes `-F /dev/null`, so host SSH configuration cannot introduce other identities
or proxy commands. This capability belongs to a trusted infrastructure evaluator,
not to the machine under test or a model-directed routine.

The trial provisions its own 256 MiB ext4 filesystem through the existing public
`scripts/workspace-volume.py`. It verifies a real finite machine execution,
retained History and identity after stop/release/reopen, an unauthenticated
refusal, disk exhaustion, a read-only code tree and termination of a live child
process. No provider credentials or inference, account, payment, email, customer
state or public network route participates. The remote record and detached disk
remain under `/var/lib/berry-evaluations/<trial>`; cleanup removes only confirmed
stopped container identities. Unconfirmed cleanup remains an explicit failure.
The evaluator retains full History, source identity and original host readings.
Regrading does not contact the host. Offline sandbox acceptance does not qualify
networked tenant execution, Fleet fencing, browser compatibility, pressure/load
limits, backups, cross-host migration or a commercial hosting service.
