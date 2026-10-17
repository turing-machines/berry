# Evaluation harness

## Daily workflow

Development timing is captured automatically by check/build stages, tests and
qualification steps. Use `npm run dev:time -- --session current` for a session
report and a standard Perfetto timeline. See [development timing](DEVELOPMENT_TIME.md)
for historical receipts, native Codex transport capture and accounting limits.

Qualification console output is JSON Lines: phase transitions, child PIDs,
elapsed times, selection counts and a final summary with `reportPath`. The exact
selection, logs, source/artifact identities and full errors remain in
`qualification.json`. Unchanged saves do not repeat progress; terminal summaries
do not echo the entire document. Use `eval status <directory>` when full current
state is needed. Error previews are bounded; the original report is unchanged.

Use maintained commands and case files. Keep executable automation in `evals/`
or `scripts/`.

The `activity-presentation` journey in `evals/suites/client-foundation.json`
verifies text-only retained activity and current ACP command patches through the
shared report/Code consumers. It checks default folding, complete copy, bounded
headings, reload and immutable History in the actual Windows package;
`evals/suites/acp-lifecycle.json` exercises the ordinary ACP conversation.
The [industry review and process decisions](RESEARCH.md) explain the current
changes and their limits. Historical evidence is preserved.

Desktop trials clean derived browser caches on close and retire their duplicate
Windows evidence objects only after verified, durable collection. The original
index and destination receipt remain. Machine History, credentials, logs, source
and failure reports stay retained. `berry-storage.timer` also sweeps completed
trial caches, deletes WSL crash dumps without compression, and retires unused
builds every five minutes; exact artifact leases protect active evaluations.
See [storage maintenance](host/README.md) and the `storage-maintenance` journey in
`evals/suites/desktop-delivery.json`.

| Need | Command |
| --- | --- |
| Inspect a controlled selection without running it | `node scripts/eval.ts plan evals/suites/desktop.json` |
| Fast feedback on a changed mechanism | `npm test -- tests/<feature>.test.ts` |
| Inspect static checks and selected test files without execution | `npm run check -- --plan --suite evals/suites/verification.json` |
| Verify affected behavior without packaging | `npm run check -- --suite evals/suites/verification.json` |
| Static checks only | `npm run check -- --static` |
| Controlled API smoke | `npm run eval -- suite evals/suites/smoke.json` |
| Several journeys against an existing exact distribution | `npm run eval -- suite evals/suites/desktop.json --desktop /absolute/distribution` |
| Source/selected checks/build/packaged qualification | `npm run eval -- qualify evals/suites/desktop.json --output /absolute/new-directory` |
| Release-wide regression after selected journeys pass | `npm run eval -- qualify evals/suites/desktop.json --check full --output /absolute/new-directory` |
| Continue an unchanged interrupted qualification | `npm run eval -- resume /absolute/result-directory` |
| Run only affected journeys from a mixed suite | `npm run eval -- qualify <suite.json> --cases evals/scenarios/<affected>.ts` |
| Inspect progress or failure without taking a workload slot | `node scripts/eval.ts status /absolute/result-directory` |
| Correct grading without executing the subject again | `npm run eval -- assess /absolute/trial-directory --scenario evals/scenarios/example.ts` |
| Explicitly budgeted live quality campaign | See [nightly commands and accounting](nightly/README.md). |

`qualify` runs locally on Linux/WSL through the existing workload guard. It captures
dirty source once, generates UI outputs, seals that final source, checks both type
boundaries and architecture plus the suite's declared `tests`, and builds Windows x64 once if any
case uses desktop, verifies the distribution and captured host files, then runs
the selection through the existing trial runner. Optional `--native-source`
names a verified previous distribution for native build inputs and retained UI
catalogs. `--windows-node` and `--browser-directory` select explicit installed
test dependencies. Source/build/trial identities and every stage's elapsed time
are retained in `qualification.json`, `plan.json` and `experiment/`. The command
does not install or quit the user's app. Test applications close through their
owned `DesktopSession`, without tray searching.

Maintained suites declare explicit test files. This selection is reviewed scope,
not automatic change-impact analysis or a full-platform pass. Use the suite that
covers the changed behavior; add missing witnesses there. `--check full` checks the
remaining platform test files **after** the journeys, so broken fixtures and cache setup
fail first. Bare `npm test` and `npm run check` refuse before dispatch; select test
files, `--suite <suite.json>`, or explicitly request `--all`. CI's release check
uses `npm run check -- --all`. A new qualification
without declared tests refuses before execution; use `--check full` explicitly
when the whole platform is the intended scope. The plan/report exposes the selection.
Packaging or delivery alone does not require `--check full`. Name the affected
cross-platform invariant before selecting it; a scoped pass cannot be advertised
as equivalent to running every platform test. Full mode partitions the same test
inventory as `npm test`: selected files run before the journeys, their complement
afterwards. The report records each step's files; no file runs twice. An empty
complement launches no command. Qualification refuses `BERRY_TEST_SHARD`, which
would silently omit tests from its declared coverage; sharding remains available
for standalone `npm test` runs.
Do not expand an unrelated model/configuration change into hosted-state migration.

`check` separately caches the two typechecks and architecture check by their source,
configuration, dependency, toolchain and build-environment inputs. A cache hit
verifies its successful output log. TypeScript's actual project graph supplies
source and type dependencies, including newly imported directories and compiler
options. A change outside a project does not repeat that typecheck. Architecture
shares its checked source inventory with the cache, including desktop/catalog
JavaScript, compiler configurations, canonical desktop sources and assets. Test-only
edits still invalidate their typecheck, while retaining the unchanged architecture result. This is
stage-level reuse, not automatic test-impact analysis: affected test files/suites
remain an explicit reviewed selection. Selected behavioral tests always execute;
their timing, external processes and host capabilities are not cached as pure builds.

Changed compiler projects use TypeScript's standard
[`incremental`](https://www.typescriptlang.org/tsconfig/incremental.html) mode.
Each compiler owns its `.build-cache/checks/<project>.tsbuildinfo`; retained file
versions, graph and diagnostics reduce repeated work without narrowing strict
checking. The compiler still runs after a project input changes. Successful
stage receipts verify both the log and build-info file; restored captures receive
independent copies. Cold projects and missing build-info files rebuild normally.
This improves repeated checks in a working tree; it does not promise a warm first
check in every new capture or a cached behavioral test result.

To compare cold and changed-project compiler work in a prepared task checkout,
run `npm run workload -- node evals/fixtures/typecheck-performance.ts <new-output-directory>`.
It retains actual compiler diagnostics and elapsed times for full, incremental,
failing and repaired inputs, and removes only its temporary included source.

`check` enters the existing guarded ACP and UI preparation modules directly,
with a one-hour preparation deadline. It avoids nested npm startup while retaining
the same build owners, input/output verification and selected test execution.
The public `acp:build` and `ui:build` commands remain available. Compare the two
paths in a prepared task checkout with
`npm run workload -- node evals/fixtures/check-preparation-performance.ts <new-output-directory>`;
the witness checks that their prepared bytes are identical.

Choose the narrowest boundary that proves a change. Runtime/API and harness work
does not itself require desktop UI qualification or application replacement. A
packaged-client change or authorized delivery still needs its exact final artifact.
An evaluator-only change may exercise an existing verified desktop with `eval suite
--desktop`; the build stage can also restore matching outputs into a new capture.
`plan`, `suite` and `qualify` accept `--cases` with comma-separated scenario paths
from the suite. Selection happens before desktop/build admission. An API-only
selection from a mixed suite does not build desktop. Declared test coverage remains
unchanged; qualification records the case selection and resume preserves it. Such
a report covers only the selected journeys, not every case in the original suite.

`npm test` shares Node's [module compilation cache](https://nodejs.org/api/module.html#module-compile-cache)
between its workers and their CLI subprocesses. This reuses compilation, never
test outcomes or machine state. A fresh temporary cache belongs to the invocation
and is removed on exit; an explicit `NODE_COMPILE_CACHE` remains caller-owned.
`NODE_DISABLE_COMPILE_CACHE=1` disables it. V8 coverage runs disable compilation
caching automatically, preserving coverage precision. Worker and host resource
limits are unchanged.

Tests print a compact failure/summary preview by default. Node's native TAP
reporter still supplies failure details, worker exit codes, signals, diagnostics
and coverage. The original unfiltered TAP is retained as `tests.tap` beside
`run.json` and the diagnostic logs, under the directory printed by the command.
The preview drains continuously and displays at most 32 KiB; truncation is explicit
and the actual final exit status and retained TAP path are always printed.
`BERRY_TEST_OUTPUT=tap npm test -- <files>` streams the full TAP to the console
for an intentional detailed investigation. This changes presentation only:
test selection, execution, failure status and bounded evidence retention remain
owned by the same invocation. `run.json.console` records displayed byte counts.

The compact preview also ranks at most five slow test locations using Node's
original `test:pass`/`test:fail` durations. It omits suite totals, skipped/TODO
work and test names. Nested and parallel durations can overlap: the ranking is
for locating work, not a summed timeline or an inferred start timestamp. Full TAP
and original outcome remain with the same invocation; no new clock or test-result
cache is introduced.

`resume` creates a new attempt and retains the original report. It verifies the
frozen source, toolchain/dependency locks, packaged artifact and completed trial
receipts. Successful checks, builds and passing controlled cases are reused;
only missing or unsuccessful controlled cases execute again. Changed captured
source or an altered artifact refuses continuation. Live/paid evaluations are
never resumed by this command. It continues the captured code, not newer edits in
the working tree; use `qualify` for new sources.
Nested source captures link installed dependencies directly to their real paths.
They do not depend on intermediate overlays that are hidden inside isolation.

Root `ui:build`, `client:build` and `desktop:build` are the supported build
entrypoints. Package-local direct desktop packaging and raw web-export npm
scripts were removed. The UI compiler itself owns its guard and cache, including
when invoked directly; there is no separate uncached UI entrypoint. Expo and
Electron Builder are implementation tools invoked by their build owners.

Windows packaging separates Electron Builder's unsigned shell image from final
distribution assembly. Renderer, host, dependencies and packaging changes rebuild
the shell; backend-only changes reuse its verified bytes and assemble the current
runtime outside `app.asar`. Each completed distribution gets its own full manifest
and retains independent writable files. Both stages use the existing bounded
build receipts and output-writer leases. This still builds the actual final
distribution; it never certifies an older runtime. Other platforms retain Electron
Builder's complete resource/signing transaction. Its assembly and build-cache
tests are in `evals/suites/verification.json`; `evals/suites/desktop-delivery.json`
exercises actual packaged startup and restart.
Build workers copy restored trees with Node's synchronous clone/copy primitive,
avoiding a worker round trip for every filesystem entry. Content verification,
independent writable copies and output ownership are unchanged.

Local `ui:build`, `client:build` and `desktop:build` share bounded stage receipts
in Git's common directory (`berry-build-cache`, at most eight small input-keyed
receipts per stage). Linked worktrees share it automatically. `BERRY_BUILD_CACHE`
may select an explicit directory; non-Git subjects use their own `.build-cache`.
Qualifications pass their initiating repository's cache to isolated captures. Different working
copies no longer overwrite each other's sole stage receipt. Each receipt
identifies its last output owner. A fresh capture
with missing outputs restores a complete matching output closure using independent
copies (copy-on-write where available), verifies those bytes, and skips the compiler
or packager. There is no additional artifact archive or unbounded cache. Changed,
corrupt or retired donors cause a miss; modified existing local outputs rebuild.
Content hashes include source closures, target, dependency
locks and build implementation; outputs are read and verified before reuse.
Writer exclusion belongs to each output checkout's `.build-cache`, independently
of the receipt directory. Separate captures do not lock each other; each publishes
its receipt by a unique temporary file. The UI compiler test uses the normal source
capture and its own receipt cache, without a second hand-maintained dependency list.
Timestamps are never an identity. Missing outputs restore only when their complete
verified closure is available; otherwise their owner rebuilds.
Owners that discover content-addressed filenames re-evaluate their output list
after restoration; a hit requires the complete original closure to match.
Dependencies are the existing lockfile-installed closure: direct edits inside
`node_modules` are unsupported; reinstall through its package manager. Receipts
are disposable, not test evidence. Each stage emits elapsed time and `reused`.
Deleting receipts forces fresh work without touching any profile. Final checks
are run once after source/fixture stabilization. Inspect the compact `status`
command and the failing stage's log instead of re-reading entire trial bundles.

The Windows evaluation cache hashes donor files before linking them. Missing or
changed bytes are cache misses and are copied from the verified source artifact.
A damaged exact cache is replaced under the existing preparation lock only when
no evaluation lease owns it; active trials and user profiles are never stopped.

Native retention verifies only the named WASAPI source/executable bytes from the
previous manifest; it does not scan the Windows installation or certify its other
files. Finished candidate verification still checks the complete artifact. Node
archives use the reviewed upstream checksum file under `components/computer`;
cached archives require no network and are verified before extraction.

Suites are JSON objects with `description`, optional nonempty `tests` (distinct
repository `.test.ts` paths), and `cases`; each case contains
`scenario` and optional `input`. All cases are validated before the first trial.
Every case gets separate state. Controlled suites reject live model scenarios,
pass no provider credentials, run serially and stop on the first non-pass without
retries. A missing case cannot make the selection pass. Add the actual feature's
journeys to a maintained suite: the supplied desktop selection is smoke coverage,
not acceptance of every feature or proof of live model quality.

Ordinary repeated experiments also stop on an evaluator error or interrupted
trial. A completed quality failure can remain one observation in an explicitly
requested series; a broken setup cannot justify repeating that setup. Resolve
installed component package names through the existing distribution catalog,
never by appending the component's internal revision to a guessed package name.

`--output` requires a new directory; existing attempts are never overwritten.
Without it, the runner prints its new temporary result directory immediately.
Keep that directory when it is release evidence. `status` reads original records;
where a Linux supervisor identity is available it also checks PID, boot and start
time. If a nonterminal record's supervisor is gone, it displays `interrupted`
alongside `recordedStatus` and `ownerAlive: false`, preserving the original file.
This is never a reason to silently start the subject again. Use direct `node`
for read-only commands: npm's installed host hook also guards the `eval` lifecycle.

The detailed scenario recipes follow. Their specialized inputs and evidence
limits still apply.

Independent qualifications and isolated desktop experiments run concurrently under
the shared workload host. There is no implicit `eval-laptop` or `windows-desktop`
execution mutex. Each experiment holds its staged desktop build with its own use
lease, which retention respects; a build is published by one rename, so two
preparations of one build need no lock. Each trial owns its profile, ports,
Playwright connection and Windows Job. An explicit `--resource` still serializes a genuinely shared device or account.
Installing into one destination retains the deployment owner's writer exclusion;
installation preparation must not reserve every isolated test application.
`waiting-for-resource` means an explicit resource was requested; `preparing-desktop`
means the artifact cache is being verified or populated. CPU admission and thermal
backoff remain the workload host's separate decision.

## Interaction ownership

The actual Stop button journey, `response-interruption` in
`evals/suites/client-foundation.json`, checks retained partial output, background
work, drafts and reload. That suite's `agent-workspace` journey and the
`agent-permissions` journey in `evals/suites/gen-ui-actions.json` exercise the
existing workspace and live permission admission paths. These controlled
journeys are not live model evaluations.

## Ten-agent routing stress

`routing-team.ts` installs ten distinct public worker agents with separate
capabilities, tasks and retained histories. With input
`{"agents":10,"budgetUSD":"0.05"}`, one controlled conversation first starts
ten threads through the shipped thread router and live Jev classifier, so that
ten asynchronous worker calls overlap, then routes ten amendments to those
threads. Similar project names, more threads than one comparison of eight holds,
an attachment containing conflicting instructions, Unicode and an exact
transport retry are included. Independent expected computation results and the
original thread identities determine success; a new duplicate thread is a
failure even when it calculates a correct answer.

Add `"phase":"start"` to grade the ten new threads alone: each must reach the
right agent among more agents than one comparison holds. These are **controlled
callers and code workers with a live classifier**; they do not measure Assistant
generation, native harness behavior or the packaged renderer. Keep the exact
installed source snapshot when qualifying an installed app.

`thread-routing.ts` grades fifty routing decisions in seven conversations of a
controlled caller with nine controlled agents, through the shipped thread router
and the live classifier: answers here, new threads, follow-ups, an answer to a
thread's question, a thread that is still working, attachments, confirmations,
ambiguity, other agents' domains, Russian text and more threads than one
comparison holds. Expectations follow the routing contract and were written
before any run; each case retains its decision, delivery and classifier calls.

Run live cases with the ordinary `eval run` command and explicit private provider
credentials. The scenario bounds both request count and conservative classifier
exposure, retains all quality failures, and stops on provider/evaluator errors.
The separate `evals/suites/routing-team.json` contains only the no-inference
preflight.

`npm run eval:semantic-routing` runs both live ten-agent phases through that
same maintained runner. Each input has one routing call; its choices may span
several bounded comparisons of threads and agents. Analysis groups comparisons
by their original routing Call rather than assuming one model call per request. The controlled
packaged Gen UI and workspace journeys are in `evals/suites/gen-ui-actions.json`
and `evals/suites/client-foundation.json`.

## Ordinary background agents

`evals/suites/agent-schedules.json` qualifies durable activation/management,
current authority, exact command and occurrence receipts, SIGKILL recovery,
compute backpressure and both native reference packages. It includes the full
64-schedule controlled-clock capacity case and the actual packaged management
journey. The management journey compiles the
reference packages from the packaged runtime's `bundles` directory and checks
lost acknowledgement, an existing instance's recorded timer provenance and
SQLite reopen without repeated effects. No production profile is used.

## Other platform witnesses

`acp-client-projection` uses the shipped ACP composition, real Computer/process
ownership, an independent protocol peer and the actual web client. It checks
ordinary email account admission, streaming before native completion, advisory
tools/plans/changes, command selection without dispatch, draft restoration,
inert reload, narrow layout and retained partial output after process loss.
Pass `{"chromium":"/absolute/cached/chrome"}` through `--input`. It builds client
assets inside the isolated trial and retains original History and screenshots.
This controlled witness neither replaces `acp-conversation`'s packaged Windows
journey nor qualifies native Codex/Claude, macOS or native mobile behavior.

For a Windows native-account witness, the operator may explicitly provide
`nativeHome` as an absolute Windows account directory. `DesktopDriver` carries
that declared home through every launch so discovery borrows the selected native
profile rather than the evaluator's empty home. Electron user data, machine
state, workspace, application data and the controlled Berry account remain in
the trial directory. This deliberately borrows the native account and settings;
it does not copy credentials or establish filesystem isolation. Omission keeps
the ordinary isolated home. WSL native homes belong to their own host scope.

Native session inventory, exact selected-session opening and same-instance
continuation are covered by `tests/harness-sessions.test.ts` in
`evals/suites/acp-lifecycle.json`.

`evals/scenarios/acp-conversation.ts` exercises the packaged Windows Conversation
against an isolated machine and an independently implemented ACP process on the
runner host, including Windows. It checks native session continuity, a reviewed
elicitation form, an explicit one-operation rejection,
renderer/draft restoration, retained original loss and refusal to dispatch another
prompt after uncertainty. Run with a completed `--desktop` distribution and
`--resource windows-ui`; it imports no provider credential. This is a controlled
protocol/product witness, not real-harness or model
quality acceptance. Original native observations and full History are retained.

`acp-client-projection` uses an independent ACP process and the actual shared web
client. Its version-3 journey includes declared settings, unchanged attachment
bytes, streamed text, reports, commands, a saved form across reload, browser
consent and refusal after uncertain loss. The desktop CI verify job runs this
controlled witness and retains its source, History and screenshots. It does not
borrow native credentials or qualify native mobile/Windows callbacks. On a host
with unexplained resets, run common suites/builds on isolated CI runners instead
of repeating local load. Set `TMPDIR` to a durable directory when local
trial evidence must survive a host restart.

Manual desktop CI accepts `checks=all|verify|client|windows`. `verify` runs the
common source checks and shared client; `client` prepares only the shared-client
journey; `windows` builds and exercises the native package. Separate selections
use independent runner resources and do not cancel each other. A focused result
does not substitute for the other release gates or for the exact source revision.

`recall` version 2 runs a configured retained-index component, the finite TEI
SDK boundary and shipped native Recall compositions in an isolated machine.
Run `npm run eval -- run evals/scenarios/recall.ts --resource eval-laptop`.
Its independent grader verifies original retained passages, snapshot selection,
document/query request separation and one unknown model dispatch without replay
or loss of the previous corpus. Synthetic vectors establish contract mechanics,
not live semantic relevance, automatic History indexing or desktop acceptance.
Version 2 also checks preparation connections, unchanged indexing without model
calls, one changed passage, and incomplete-space refusal before query inference.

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
temporary root, for example `TMPDIR=$PWD/.tmp`, to retain records across
host restarts without exceeding Chromium's Unix socket path limit.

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

`presentation-foundation` version 3 changes the declared availability and format
of an already selected interface, then removes its declaration and local route.
It retains the actual launch/mount observations and full controlled History.
The same-host checkbox is exercised through ordinary connection entry; it is
not an evaluator bypass. A separate IPC refusal checks that this declaration
cannot attach another machine's desktop browser. `client-ux` version 4 added a
requirement that the same diagram document survive theme changes and Escape from its
focused controls. These witnesses do not qualify external harness protocols or
physical mobile behavior.

`client-ux` version 5 adds reviewed installation of a bundle with an unavailable
Tool, retained explicit access, visible setup state and refusal under the current
machine ceiling without executing work.
`tests/pending-installations.test.ts` separately qualifies later preparation,
removal races, stale reviews and lost durable acknowledgements. These are generic
installation prerequisites; they do not qualify ACP discovery/adoption or an
external runtime session.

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

`audio-attachment` uses an isolated ordinary code composition, actual Chromium
and native WebRTC, and the real Gemini SDK against a controlled WebSocket peer.
Version 2 grades independent 440/660 Hz decoded waveforms, incremental input,
playback before provider completion, prior Usage admission, exact child-call
attachment provenance and joined owners. Input `profile: duplex` selects the
buffered predecessor as a negative control that must fail streaming criteria.
It does not use credentials or qualify real Gemini recognition, physical audio,
automatic VAD, open-ended listening or WAN.
Pass an input JSON object with `chromium` naming a cached executable visible in
the evaluation filesystem (for example under repository `node_modules/.cache`).
Run `npm run eval -- run evals/scenarios/audio-attachment.ts --input /tmp/input.json --resource eval-laptop`.

Version 3 adds input `profile: live` for continuous Native prompt execution and
interruption. The published call library must borrow its parent's audio, preserve
input, cancel its own slow Tool and deliver independently decoded 660/880 Hz tones.
Add `mode: dictation` for non-call prompt reuse without a Tool invocation.

Version 4 adds `relay: true` for a nominated relay-to-relay path and `relay: loss`
for termination after the evaluator stops its own TURN process. Provision coturn
at `node_modules/.cache/berry-turn/usr/bin/turnserver` with its dependencies under
`usr/lib/x86_64-linux-gnu` in that same cache directory. The current Linux witness
uses Ubuntu coturn 4.5.2-3.1~ubuntu22.04.1, extracted without a system installation.
Supply `relayAddress`, an IPv4 address actually assigned to this host. The driver
starts only its own finite process, restricts relay peers to that address and
records the binary digest, selected candidate types and joined termination.
Both peers receive explicit evaluation-only TURN credentials. A browser offering
only mDNS host candidates cannot qualify a relay-only endpoint; the witness never
disables browser IP privacy or treats SDP acceptance as a connected transport.
Use a host-interface address: the tested native/browser pair did not connect via
a loopback-only allocation. Loss may first produce native concealed samples and
end at the finite allowance; the grader distinguishes this from observed ICE
failure. This is host-local UDP relay evidence, not WAN/NAT, TCP/TLS or a physical
audio test. Retain sealed trial evidence and source snapshots outside volatile
`/tmp`; regrading never starts coturn, audio or model inference.

`gemini-conversation` runs the published `berry/gemini-call@1` manifest with
Chromium/native WebRTC and the official SDK against a controlled checkpoint peer.
Input `{ "chromium": "/absolute/cached/chrome", "milliseconds": 1800000 }`
requests the full 30-minute duration; `5000` supplies a short integration check.
The controlled peer requests planned transitions at 1.8, 600 and 1,200 seconds
of received input. The grader requires one original model/audio call, the exact
input sample allowance, observed continuation, joined cleanup and separate
unknown/provisional accounting. It uses a USD 5 estimated fixture threshold and
no provider credential. Run with `--resource eval-laptop` in a persistent private
trial root, for example `TMPDIR=$PWD/.tmp`.

`gemini-conversation-live` version 3 uses that same published composition with
the real configured Gemini credential and a retained speech sample. Provision the
documented Google sample into `node_modules/.cache/berry-live-input/source.pcm` from
`https://storage.googleapis.com/generativeai-downloads/data/hello_are_you_there.pcm`,
then resample mono PCM16 from 16 kHz to 48 kHz as `speech.pcm` beside it. The trial
retains the resampled bytes and hash. The filename is not a reference transcript.
Its default duration is 15,000 ms; explicit `milliseconds` can request up to
1,800,000. An observed GoAway requires a checkpoint continuation. Elapsed time
alone does not prove the provider requested replacement; a trial without GoAway
qualifies duration only, leaving real-provider transition acceptance unobserved.
The controlled scenario independently requires actual replacements. Durations
above 20 minutes use a USD 5 estimated fixture
threshold; shorter runs use USD 1. Original unknown costs and provisional amounts
remain separate. Long inputs predeclare independent speech stimuli at 0, 660 and
1,260 seconds where at least 15 seconds remain; each requires a retained reply
within its following minute. These stimuli never depend on a preceding model
result, failure or replacement. Unexpected loss still blocks later budgeted dispatch.
Neither duration option replays previous inference. Long runs retain hundreds of
megabytes of original PCM and History, with a 768-MiB evidence allowance. Avoid
competing timing/heavy workloads during qualification. Synthetic sample playback
does not qualify physical sound or independent recognition quality; real checkpoint
continuation does not prove lossless context or complete invoice reconciliation.

`cloud-account` version 8 checks mandatory client sign-in, the packaged round account control and email
registration/sign-in/profile/sign-out/reset cycle against a controlled HTTP peer
inside a separate Windows trial. It retains unknown logout and the original
account/enrollment identities across restart. A signed-in machine reset must keep
the same session, account, origin and enrollment without authentication or credential
mutations, erase the original conversation/draft, and retain another account
machine's directory entry. The Cloud selector is behind the top-right Developer
settings gear, including the narrow layout and keyboard focus restoration.
Controlled Cloud failure and renderer-network loss must retain the original
verified session, avatar and Home draft; recovery must not sign in or rotate keys.
The same journey checks the compact agent header, anchored command menu,
keyboard navigation and narrow-screen containment. Narrow Chromium layout does
not establish native Android or iOS accessibility.
Email-link completion is supplied
by the fixture; Cloud's actual Better Auth tests are separate. This journey sends
no real email, creates no public account, allocates no hosted machine and performs
no payment or model inference. Run it with a completed `--desktop` distribution
and `--resource eval-laptop`, with `OPENROUTER_API_KEY=fixture-no-inference` to
prepare retained conversations without inference. Signed-out reload and signup
must make no protected machine reads; logout hides both main and independent
windows, including after a deep-link window reload. Reauthentication preserves
the Home identity and draft; resume detects a revoked session.
It also selects the Dev Cloud preset without sending account requests there,
reopens the same isolated machine and returns to the original controlled server.
Cloud origin, custody and enrollment stay separate; Home and drafts stay retained.

`client-ux` version 3 checks draft-only Home suggestions, Markdown/code/table presentation,
a bounded virtualized 900-answer history with semantic reading restoration, and
file installation of multi-agent, library and unavailable-capability bundles.
It also saves an inline form through its admitted action and verifies that replay
neither opens it automatically nor repeats that action. It uses controlled
responses and explicit grants, with no paid inference.
Local button and keyboard submissions leave restored bookmarks and reach the
measured feed end; incoming output preserves deliberate reading. The latest
button and asynchronous Mermaid layout also reach the actual bottom. Diagrams
render offline in a sandbox, retain source/copy, expand and zoom, fit narrow
windows, and leave malformed or incomplete source readable. The fixture checks
that diagram links and remote image labels make no outgoing request. This is
packaged Windows and narrow-web evidence, not physical mobile acceptance.
File cards also retain original names, display extension-specific icons and size,
and open the existing text preview with its download action.
The 100/1,000/10,000 retained-message API measurements live in
`tests/client-history.test.ts`; they are warmed reads, not cold-start benchmarks.

DesktopSession starts a loopback account peer and selects it through State before
the trial's first backend starts. Ordinary desktop journeys sign in through the
real account channel using a verified fixture identity. The account journey uses
`connectLocal(false)` and exercises the actual signup/verification/sign-in UI.
The fixture has no runtime bypass flag and stays alive across trial restarts.
It is closed with the trial and never touches the delivery machine's account.
DesktopSession retains its allocated renderer port across restarts within one
trial, preserving the browser storage origin as an installed desktop does.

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

`evals/scenarios/presentation-foundation.ts` checks the optional Conversation
boundary in a manifest-pinned Windows client. A controlled machine supplies one
conversation with a declared graphical interface, a graphical-only agent and a
finite action with output. Main and independent windows retain the exact work,
isolate drafts, switch renderers without dispatch and close without cancellation.
It records wide/narrow screenshots and the fixture's full History. Use a completed
`--desktop` distribution and `--resource eval-laptop`, with
`OPENROUTER_API_KEY=fixture-no-inference`. The scenario delegates account entry to
the ordinary isolated controlled account peer. It proves neither a real external
harness integration nor native mobile acceptance.

`client-audio-windows` version 3 also accepts input `{ "finite": true }` to open
the same controlled audio composition as a public finite agent. Its output view
must expose audio controls without a message composer or any model request. The
existing synthetic capture, native RTP, mute, release and inert stale-invitation
checks remain mandatory in both profiles. This is not physical microphone or
external provider quality acceptance.

`evals/scenarios/host-capabilities.ts` version 2 checks exclusive human terminal
control and geometry, competing/stale writer refusal, duplicate input rejection
and Tool input after closing the view. It also checks a packaged Windows notification feed,
one shared ConPTY screen with human and Tool input, and authenticated process
reattachment after killing only the isolated backend. It retains original launch
counts and full machine History. Use the same fixture credential and `--desktop`
as `preinstalled`. It verifies a claimed OS presentation attempt, not toast
visibility, and performs no inference or external correspondence.

`evals/scenarios/realtime-audio.ts` checks the optional WebRTC transport in a
separate Linux machine with an independent Chromium peer and synthetic duplex
audio. Its input names `chromium`, an already provisioned executable under the
read-only dependency mount. It retains both decoded waveforms, exact frame facts,
bounded queue pressure, generation cut, authenticated signaling refusal, joined
stop, reopening without replay and actual native-worker loss. Run with
`--resource eval-laptop`. It uses no microphone, provider credentials or inference.
The browser process is muted; this does not qualify physical audio, TURN/WAN,
Windows/macOS, network impairment or agent integration. See
[`components/webrtc/README.md`](../components/webrtc/README.md) for the owner/API
and packaging boundary.

`evals/scenarios/client-navigation.ts` checks Home as the pinned startup conversation:
no Close or replacement action, no duplicate taskbar entry, retained draft on
return/reload, and exact initial identity after provider loss. Version 5 checks
utilities after open views, direct switching with overflow at narrow sizes, and
the separate notification overlay, retained unread dot and explicit dismissal.
It also checks the taskbar,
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

`evals/scenarios/mcp-connections.ts` checks resident and dynamic MCP on a packaged Windows
host with MCP settings selected through component administration: activation loads
schemas before agent calls, resident processes return after restart, denied authority
prevents process start, and replaced dynamic connections refuse stale calls. Dynamic
connections do not return after reopening. It uses the fixture credential and `--desktop`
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

`evals/scenarios/runtime-templates.ts` checks five independent live Grok/Jev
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
`agent: "agent-builder"` addresses the shipped Agent Builder on the same assembly.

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
file through `computer.exec` (`/tmp/berry-eval-uiuCVY`). Two mechanisms follow from that:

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

The workload host bounds aggregate CPU and memory across sessions. Do not add a
blanket `eval-laptop` lease for independent work. Use `--resource <name>` only for
a specific shared device, account or mutable service; a second owner then waits
without stealing the first session's work. After an unclean supervisor exit,
verify the recorded owner has stopped before removing that lease. Separate
worktrees protect source changes; separate trials protect machine data. Provider
budgets remain separate. Named leases share the common Git directory across
worktrees; they are not a distributed lock service between remote hosts.

## Test and evaluation diagnostics

`npm test` and evaluation subjects use `debug` by default. Set `BERRY_LOG=info`,
`BERRY_LOG=trace` or scoped thresholds such as `info,control=debug,history=debug`
before the ordinary command. Evaluation manifests record this selection and
include it in the variant identity. Programmatic `runTrial`/`runExperiment`
callers can set `logLevel`. Explicit logging-overhead subjects retain their own
`off`/`info`/`debug` selections.

Every `npm test` invocation prints a unique directory under `berry-tests/` in
the OS temporary directory (`BERRY_TEST_LOG_ROOT` overrides the parent). It retains `tests.tap`, `stderr.log`
and `run.json`: source commit/dirty observation, arguments, level, exit code or
signal and transcript completeness. Each transcript is limited to 32 MiB;
overflow keeps draining the process and is recorded, never silently called a
complete transcript. Qualification stores these directories under its own
`tests/`, outside the sealed source. Original failed attempts are retained.

Shared Control, Builder and HTTP process test fixtures inject `testLog()` from
`tests/diagnostics.ts`. Each process owns a separate `process-*.jsonl` and a JSON
receipt mapping it to the test/fixture file, level and final flush status.
Pure unit tests still retain TAP; direct library construction stays silent unless
the fixture supplies a logger. New integration fixtures should pass `testLog()`
to all their owners, or accept the caller's logger when reused by evaluations.

Evaluation `TrialContext.log` is injected into `MachineDriver` and direct machine
subjects. `logs/worker.jsonl` covers the exercise, collection and cleanup, then
is flushed into immutable `logs/worker.jsonl` evidence before grading. Grading
errors and terminal worker status remain in `lifecycle.jsonl` and `report.json`.
Native termination can prevent final collection: the original unsealed log in
the trial directory remains diagnostic evidence, not a successful flush receipt.
The bounded redacted stdout/stderr stream remains `worker.log`; `worker-log.json`
reports dropped and oversized lines.

The ordinary desktop driver passes the selected level to shell, runtime and
renderer and collects their rotated logs after the Windows job exits, including
failed startup. Evidence names are `desktop/logs/desktop.jsonl`,
`desktop/logs/runtime.jsonl` and `desktop/logs/observer.jsonl`, with `.1`–`.3`
generations when present. Collection does not need a successful History export.
Missing indexes, collection failures, evidence allowance exhaustion and output
loss remain explicit gaps. These logs contain bounded structured metadata; TAP,
History and other existing evidence retain their own content/privacy semantics.

Test/evaluation file sinks use the shared bounded queue and rotation contract:
1 MiB queued output and 2 MiB per file plus three generations. Packaged desktop
sinks keep the product's 8 MiB file limit. The logger never writes to the machine
journal or repeats an effect. Analyse retained JSONL with
`node scripts/logs.ts <oldest-generation> ... <current-file>`; optionally select
`--execution <execution-id>`. See `docs/LOGGING.md` for fields and limits.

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

`evals/scenarios/prompt-or-chain.ts` compares three compositions of one
support-ticket task on an isolated machine: one generation routine, a chain of
generation positions, and the same chain with Jev at its routing and review
decisions:

```sh
npm run eval:prompt-or-chain -- --resource eval-laptop
npm run eval:prompt-or-chain -- --input /tmp/input.json --resource eval-laptop
```

The optional JSON input selects `generation` (a request generation connection,
default `models.roles.generation.request` from `assemblies/assistant/machine.yaml`), `repeats` (1 to 5) and `limit` (the
first N of 24 cases, for a smoke run). All three arms are rendered from one
instruction table in `evals/fixtures/prompt-or-chain.ts`, so they differ in
structure, not in supplied knowledge. Expected decisions come from the same rule
table by code and replies are checked by exact text rules; no model grades a
result. The `paired-comparison` grade reports, for each arm, correct runs by
stage, model calls, reported tokens, the machine's catalog cost estimate and wall
time, plus an exact sign test over discordant pairs. A pass means the comparison
was observed completely; it names no winner. The evidence covers this task and
the selected connections, not prompts or chains in general.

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

`evals/scenarios/local-services.ts` uses no provider credentials. It verifies
external font/CSS/script/API loading and a worker in an ordinary packaged site,
exact service replacement while an independent copy survives, same-port native
process replacement, and removal of terminal services from the taskbar across
reload/restart. Services and History retain the old records. This is a controlled
mechanism/UI witness, not a claim that arbitrary model-directed cleanup succeeds.

Build with `npm run desktop:build -- win32 x64` in the worktree; this builds but
does not deploy or stop the user's application. A desktop trial uses a completed
distribution with `.berry-desktop-files.json` and its pinned capability declaration.
It requires isolated-profile support: a custom `--user-data-dir` must not replace
the user's OS protocol association. Pre-contract builds are refused before launch.
A build crosses into Windows once: one tar stream from WSL that Windows
`tar.exe` unpacks under `%LOCALAPPDATA%\BerryEvaluations\d`, published by one
rename, since reading thousands of files through `\\wsl.localhost` costs a
round trip each and `%TEMP%` is cleaned by Windows. A published build is used as
it is, so later trials of the same build start at once; the newest three builds
stay with every build a lease holds. The trial runs that build's executable and
its packaged Node. Neither an existing user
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

The `desktop-smoke` scenario revision 3 admits its controlled account through
the real CloudAccount owner before exposing the remote fixture machine to the
client. Its journey opens the Agents destination explicitly; Home is reserved
for the configured continuing conversation. The controlled Host and provider
prove the packaged client path, not shipped-backend or real-model task quality.

`--windows-node` overrides the bootstrap Node, defaulting to
`C:\Berry\resources\runtime\node\node.exe`. Trials use the cached distribution's Node.
Dependencies must already be installed. Lockfiles are frozen; Windows resolves
packages against recorded dependency roots because Windows cannot traverse a
WSL snapshot's Unix symlinks. Playwright's installed version must match its
snapshotted lockfile. Shared dependency directories are read-only during trials.

For WSL desktop journeys that construct source-side worker threads, place trial
snapshots beneath the checkout with `TMPDIR=$PWD/.tmp` (create that ignored
directory first). The Windows bridge's module hooks do not propagate into workers
that explicitly clear `execArgv`; those workers need ordinary ancestor dependency
resolution. A snapshot under `/tmp` can therefore fail to load QuickJS even when
the packaged backend works. Keep the isolated profile and captured source intact;
do not patch the runtime or weaken its worker boundary to repair trial setup.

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
Large History exports may use up to two minutes within the original scenario
deadline; cancellation still applies. An already cancelled session has only the
bounded twenty-second cleanup allowance. If History export is absent, even from
a sealed evidence index, the collector retains the original SQLite files as
private diagnostic evidence. They do not replace the missing export or turn a
failed trial into a pass.
An uncancelled screenshot observation may retry once after a timeout, within the
original deadline. The diagnostic journal retains the first failure; retry never
focuses the window or repeats a journey operation.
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

## UX review

`session.step(name, action)` records one user-visible action of a desktop
journey: the screen and accessibility tree after it, the time until the journey
observed its expected result, the platform errors raised meanwhile and any
failure. Names are unique within a journey and stable across runs. A failed
screen capture stays in the step record and creates no evidence gap.
`client-ux` version 12 records its actions as steps.

A journey divides its steps into independent sections so that one run reviews
all of it: `const section = session.sections(start)` returns the runner, and
`await section(name, body)` resolves whether that section passed. `start`
returns the application to the journey's starting screen before every section
but the first, whatever the section before it did, so each section prepares
its own preconditions from there. A failure ends only its own section: it is
recorded with the failed step, or with the screen at that moment when it
happened outside a step, and the next section runs. The journey fails when it
ends if any section failed; cancellation still ends it at once. The review
page groups steps under their sections, the model review is told that the
return to the starting screen is not a user action, and a handoff lists each
failed section as a requirement even without comments. `client-ux` version 16
runs in six sections.

The advisory `ux` grader asks a model through OpenRouter (`BERRY_UX_MODEL`,
default `anthropic/claude-opus-5.5`) to review each step's screen and then the
whole flow, with every screen in order, for visual defects, unnecessary
complexity, technical details, errors, friction, slow responses and unexpected
results. Both reviews take the view of mainstream, non-technical consumers and
hold the product to the standard of the world's best Apple designers, saying
what they would remove or redo (`evals/audience.ts`). One text-only pass then
groups reports of the same problem. Findings are hypotheses that reference their
steps; the grader never decides a trial and reports its token use as metrics.
Controlled suites supply no credentials, so it is `inconclusive` there; review
the finished trial through `assess` with `OPENROUTER_API_KEY`. Its findings are
not yet calibrated against human review.

```sh
npm run eval -- suite evals/suites/client-foundation.json --cases evals/scenarios/client-ux.ts \
  --desktop clients/desktop/release/win-unpacked --output ~/berry-ux/<run>
npm run eval -- assess ~/berry-ux/<run>/trials/001
npm run eval -- dashboard ~/berry-ux
```

The dashboard serves a loopback page (default port 4848) over a directory of
runs: each trial's steps with screens, durations, platform errors and findings,
the same step in the scenario's previous trial, and a running desktop trial's
steps as they complete. The model review of a finished trial that recorded
steps starts as soon as the trial ends (two at a time); a failed review waits
for **Review again**. Its findings are suggestions: none is accepted until a
reviewer accepts it as a task or rejects it, and either decision can be undone.
A rejection holds for every run and scenario: **Rejected** lists every rejected
suggestion, and **Undo reject** there or on the step lets reviews propose that
problem again.
Reviewers comment on any step. Dragging on a step's screen marks one or more areas for the
next comment; the page keeps that screen with the numbered areas drawn on it as
`<runs>/marks/<comment id>.png`, and reports name the areas and that image.
Comments are appended to `<runs>/comments.jsonl` and belong to the run and step
they were written on; a later run starts without them. A coding agent replies or
changes a status with `POST /api/comments` and JSON
`{"ref", "author": "agent", "text" | "status"}`. A page follows the newest
running trial until a reviewer selects another. When a new run appears and no page has
polled for ten seconds, the server opens the page in Chrome on the Windows
desktop.

A handoff gives finished trials of one scenario to Claude Code. Each scenario
has its own worktree beside the main checkout (branch `review/<scenario>`,
started from main) and its own session there, which every handoff of that
scenario resumes (`claude --resume <id>` opens it). Different scenarios work in
parallel; one scenario takes its handoffs in order. **Send this run** hands off
one trial, **Send all** the newest finished trial of every scenario, one handoff
per scenario. A handoff waits for a review still in progress and reviews a
trial that has none. Its report lists the failed sections, the reviewer's open
comments and the suggestions they accepted, step by step with the screens and
marked screens, and copies the run's platform logs for the session to read when
it needs them, under the same audience and design standard as the review.
Suggestions nobody accepted stay out, except in automatic mode, which has no
reviewer and hands them off as hypotheses. The report states a definition of
done: the rerun reaches every goal and passes every section with no platform
error, every requirement is fixed, and main has the commit; an error the
browser or a provider causes is still to be removed by changing the product,
and the cause is fixed where it lives with a test. A session's reply on a
comment carries a resolution, `fixed` or `blocked`, and the page refuses an
agent reply without one; `blocked` is only for what the checkout cannot change,
an external account, credential or payment or the person's decision. When a
session finishes, the page waits for its rerun to end and checks it against
that definition and the latest reply on each comment: a comment without the
session's answer, or one the reviewer answered after it, remains. What remains
goes back to the same session, at most twice in a row; blocked comments wait
for the reviewer, and the Work panel shows both. A message to the session
carries the reviewer's answers to its replies. The session runs `claude -p
--permission-mode auto` in the worktree. A review's goal is the platform, not
only its screens: each problem is evidence of a missing or wrong primitive,
which the session derives, names in the LLM-era canon and refactors the
platform to, instead of adding special cases; the product those primitives
produce is held to the consumer standard. Every turn first loads the person's
first-principles skill `kill-the-class` (`~/.claude/skills`), and the report
names `grow-the-mechanism` and `rewrite-from-the-laws` for growing a mechanism
and re-deriving a module. The session rebases onto main, fixes, and integrates
each fix into main as soon as its checks and the desktop build pass, without
holding it for the journey: every other run and session tests main, and a fix
that waits in a branch shows them a product that no longer exists, so they
find the same problem again. Then it asks the page to run the journey again and
replies to every comment; a branch main cannot take waits to be merged. The
completion check counts commits of the branch not in main and uncommitted
changes in the worktree as work that remains. The page runs a session's
journey from the session's worktree, with that worktree's harness and the main
checkout's credential file, as its own systemd service (`POST /api/scenarios`
with `checkout`; `GET /api/launch?run=` reports its state), so pausing or
stopping the session leaves the run going. The session reaches the page
through one command, `node evals/dashboard/page.ts <page> run|wait|reply`, which
its settings allow: an allow rule resolves before the auto mode classifier,
which once took a session's reads of its own run for a change to shared
resources. It uses the person's Claude Code login (an
evaluation `ANTHROPIC_API_KEY` and other credentials stay out of its
environment) and runs as a systemd user service, so it outlives the page. A
Claude Code hook (`evals/dashboard/guard.ts`) checks its shell commands: it
refuses terminating Windows processes, whose evaluation desktops other runs
share, and stopping processes by name, group or service, and allows `kill` only
for processes in the session's own service. It also refuses journey runs
(`npm run eval -- run` or `suite`) started by the session, which the page runs
instead. A process the session's own script kills is beyond what a command
check sees.

The **Work** panel shows each scenario's current handoff, its queue, the
session's current action, the worktree's commits not yet in main and the
session. Scenarios with work in progress show in the order that work started;
finished ones wait behind **Show N finished**. A reviewer pauses, resumes or stops a handoff (signals reach the
session's process tree), cancels a queued one, and sends the session a message
that continues it after its current work. A model suggestion may repeat a
problem the review already holds as a task, a reviewer comment or accepted
suggestion of another run that may be in work in another scenario's iteration.
The review page triages each reviewed trial against what the review already
decided, the open tasks of other runs and every rejected suggestion
(`evals/dashboard/triage.ts`, a model call, since other words, screens and
journeys can name one problem), when its review completes and again when it is
viewed after new decisions appeared; the judge's own assessment stays a
judgement of its run. A suggestion that repeats a rejected one is not proposed:
the step lists it collapsed under the rejection it repeats, and automatic mode
leaves it out. A match lasts while its decision stands, so undoing a rejection
proposes the problem again without another triage. Such a suggestion shows the task and where it stands (accepted, in
work, fixed or blocked) and stays out of the count to decide; **Add to that
task** records it as a duplicate of the task, resolved where it was seen, and
the task's report lists every run and screen where it was seen again. A
problem seen again after the session replied that it is fixed is not done.
Automatic mode leaves duplicates with their tasks. The run list selects finished runs to
delete together with their comments and marked screens, or deletes all
finished runs; a running run can be stopped. **Scenarios** lists every case of
the controlled suites, marks those whose journeys record steps, and runs one
like `npm run eval -- suite`; different scenarios run in parallel, one scenario
once at a time. It also lists each live scenario whose journey records steps,
such as `consumer-website` and `consumer-calorie-tracker`; suites admit no live
models, so these run like `npm run eval -- run <scenario>` with the
repository's credentials and spend model credits. A run tests the current
source of its checkout: a desktop scenario first builds that checkout's
distribution with `desktop:build`, which reuses every unchanged step, then
runs on it. The build and the run's preparation, which snapshots the source
and copies the distribution, share the checkout's files, so one launch per
checkout builds and prepares at a time and the others wait. Runs log at the
trace level (`BERRY_LOG=trace`). Each trial names the product it tested: the
commit its source came from and the files it ran uncommitted (recorded in its
manifest), whether main has that commit and how many later commits of main
change the product, or the branch that holds it. **Auto iterate**
hands off each newly finished run the same way, for at most the configured
number of runs. Handoffs are recorded in `<runs>/handoffs.jsonl` with their
trials, report and outcome. Keep the runs directory outside the repository; its
evidence is private.

## Two Codex sessions

Start both worktrees from the same harness commit. Give each session a different
scenario module and its own branch. Each experiment freezes its source before
running; edits during a trial only affect the next experiment. Each trial has a
unique profile, database, workspace, request namespace and output directory.
Desktop ports are assigned dynamically. Do not share the user's machine or a
writable client profile between sessions.

Windows UI runs use independent applications and do not reserve the whole desktop.
Explicit named resources queue in the repository's common Git directory, shared
by its worktrees. The waiting
allowance defaults to four hours; `--resource-wait-ms 0` requests fail-fast.
Cancellation never steals another evaluator's lease. An interrupted supervisor
can leave a stale lease; inspect its recorded owner/trial and verify termination
before manually removing that specific lease. There is no unsafe PID-only
automatic reclamation across operating systems.

API scenarios, desktop tests and independent builds/checks can run concurrently
under the workload host. Reserve only an actual shared service or device when
its contention would invalidate the measurement. One session owns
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

The `cloud-account` version 7 journey requires an editable Home after machine
reset, compares exact component selections, credential metadata/import receipts
and permissions, and relaunches without ambient credentials before resetting.
A visible shell with a setup screen fails this gate. It proves retained setup
and local preparation, not provider network availability or inference quality.

## Native TURN TLS trust

`webrtc-native-tls` version 1 is a model-free dependency witness using the ordinary
isolated trial and a disposable native process. Input pins the SDK entry, native
binary and SHA-256, public TLS relay, same-listener IP endpoint for hostname
refusal, and expected relay address. The protected `BERRY_TURN_TEST_ISSUER`
environment feeds the actual native REST issuance path; the child receives only
derived credentials through private stdin. A passing grade requires native TLS
allocation, hostname refusal and an unknown-CA alert from the client to an
isolated self-signed listener before handshake completion or application data.
The exact native module must load without SDK fallback; all peers/processes close.
The published prebuild remains a failing control. Read the
[native build guide](../components/webrtc/native-build/README.md) for reproducible
inputs and commands. This witness does not qualify RTP, physical audio, Windows
loading, desktop delivery or thirty-minute WAN stability; the shared-client and
attachment scenarios retain those separate boundaries.

`webrtc-native-tls-windows` version 1 runs the corresponding dependency witness
through DesktopDriver/DesktopSession, a pinned Windows runtime, an isolated
profile and Windows Job Object ownership. It additionally checks the first
audio codec capability report before peer setup. Supply the same six public
input fields, `--desktop` and `--windows-node`; the SDK and binary paths are
converted to Windows paths. A Linux-generated self-signed certificate is used
only by the private Windows loopback listener. The issuer stays in the protected
environment, with derived credentials passed through native-child stdin.
Grader version 2 reports a missing positive TLS allocation as `fail`; earlier
assertion-based assessment results remain retained and may be regraded without
replaying the subject. This witness is not a media or duration gate.

`client-audio-windows` version 4 optionally accepts `externalRelay` and
`expectedRelayAddress`; both nominated candidates must use the selected public
relay and the browser candidate must report the requested relay protocol.
`webrtc-playout-windows` version 4 accepts the same route fields, plus its existing
`ffmpeg` and `stream`/`burst` profiles. It independently decodes the receiver's
retained recording and checks waveform continuity as well as the selected route.
Only these explicit relay profiles receive `BERRY_TURN_TEST_ISSUER`. Candidate
bytes must retain their own implementation identity in a private source and
manifest-pinned distribution; do not replace a shared native dependency. See the
[Windows source candidate guide](../components/webrtc/native-build/README.md#windows-cross-build-and-qualification-2026-10-07)
for exact artifacts, original controls and evidence limits.

## Shared-client audio participation

`evals/scenarios/client-audio.ts` builds the actual shared web client in its isolated
trial and uses normal account admission against a controlled account service.
A controlled generation prompt opens a nested task-scoped native WebRTC use.
Chromium's fake microphone supplies input; the evaluator submits a synthetic tone
through the same native connection. Recorded output provenance resolves the
invitation to its original composition Port. The grader checks explicit capture,
bidirectional RTP, mute/unmute, end, logout, inert restored history and expired
invitations, including confirmed native release. No paid inference or physical
microphone is used, and no user machine is opened.

Supply `chromium` in the input JSON, pointing to a provisioned executable inside
an evaluator-visible dependency directory. Use a persistent temporary root to
retain source snapshots and original unsuccessful trials:

```sh
mkdir -p .tmp
TMPDIR="$PWD/.tmp" npm run eval -- run evals/scenarios/client-audio.ts \
  --input /path/to/client-audio.json --resource eval-laptop
```

The scenario places Playwright's temporary files inside its writable trial; do
not expose the user's home to fix a read-only temporary-directory failure. Its
default scope is browser host candidates. Version 2 also accepts `relay: true`
for local UDP, `relay: "tcp"` for a TCP client-to-TURN listener, or `relay: "loss"`
to stop the actual local relay during use. These modes require an explicit
`relayAddress` matching a local IPv4 interface and the isolated coturn provision
described above. `invalidCredentials: true` with relay enabled supplies a wrong
client issuer secret as a negative control. Native and client credentials use
separate custody destinations; client credentials are issued by the actual
component after its one-time claim. The grader requires a nominated relay pair,
and the History collector refuses retained issuer values. These local profiles
do not qualify WAN, TLS, native mobile capture, real model audio quality or a
packaged Windows product gate. An input option alone is not passing acceptance;
consult the retained report for the selected profile.
`turnExecutable` optionally selects a provisioned evaluator-visible coturn
binary; its digest is retained. The local TCP witness required coturn 4.18.0.
Ubuntu 4.5.2 accepted TCP sockets but did not finish authentication within the
original allowance on this host, with either TCP-only or both listeners. Those
attempts remain failures; no transport timeout or authentication rule was relaxed.
`tests/browser-audio.test.ts` separately exercises delayed permission, blocked
playback, observation loss, page exit and refused peer claims; these controlled
lifecycle tests do not substitute for the browser witness.

Version 4 additionally accepts `externalRelay` containing an explicit TURN URL,
`expectedRelayAddress` containing the public IPv4 candidate address and `relay`
equal to `true`, `tcp` or `tls`. The staging issuer is supplied only through
`BERRY_TURN_TEST_ISSUER`, never retained input JSON. The grader requires both
nominated candidates to match that public address and checks the actual relay
protocol. `invalidCredentials: true` checks refusal with a wrong browser issuer;
external process-loss control is deliberately absent. See the
[staging deployment and CI handoff](../deploy/turn/README.md) for provisioning,
custody, exact endpoints, TLS checks and remaining acceptance boundaries.
The negative grader requires a successful native offer and browser answer creation
before accepting credential refusal. Version 3's initial negative trial did not
establish this precondition and is not native connectivity evidence.

Version 5 uses the component's native TURN REST issuance as well as its client
claim, with separate `webrtc-issuer:rtc` and `webrtc-client:rtc` grants. The scenario
no longer constructs a native test password outside that owner. Native-password
compatibility remains covered by the ordinary component tests.

Version 6 accepts `holdMilliseconds` from 1 through 1,800,000 for a valid external
relay profile. Run a thirty-minute actual-client hold with
`--timeout-ms 1980000`; setup and cleanup need a separate allowance. The existing
source duration is explicitly configured for that trial. The grader requires one
capture/peer, live tracks, the selected public relay and advancing RTP in both
directions throughout the requested duration. It retains at most 64 observations
at thirty-second intervals and a bounded connection-state event trace. Any
transient `disconnected` must recover on the original peer within the client's
five-second allowance; overflow, terminal loss or a replacement peer refuses.
Mute/end, a second explicit opening, logout and inert restored invitations still
run after the hold. This controlled-model witness does not replay Gemini inference
or prove gap-free sound. Focused BrowserAudio tests also qualify repeated loss,
expiry, explicit exit and a recovery event delayed past the monotonic deadline.
Version 7 additionally captures candidate-pair request/response counters, observed
packet times and RTT at connection-state events. Their observation time remains
separate from the original event time. These diagnostics do not attribute a delay
to a provider, relay or network without additional evidence.

`gemini-conversation` version 3 and `gemini-conversation-live` version 4 also accept
`externalRelay`, optional explicit `nativeRelay` and `expectedRelayAddress`, using
the same protected `BERRY_TURN_TEST_ISSUER` environment input. The live scenario
alone can dispatch paid Gemini inference. Set `milliseconds: 1800000` for the full
requested duration; a shorter run cannot qualify it. At most 64 network samples
retain the transport's actual `selectedCandidatePairId`, original pair state,
relay addresses, protocol and bidirectional RTP counters at 30-second intervals.
An ICE check's transient pair state is distinct from the transport's selected
route, as defined by the [W3C statistics contract](https://www.w3.org/TR/webrtc-stats/#dom-rtctransportstats-selectedcandidatepairid).
The controlled WAN continuation witness retains ten predetermined waveform
windows over 2.5 seconds for each tone; all windows remain available for grading.
This tests delivery within that bound, not a particular latency or physical sound.
The original failed trials and their earlier single-instant observations remain
retained. External trials cannot stop the shared staging relay.

`evals/scenarios/client-audio-windows.ts` uses DesktopDriver and a completed,
manifest-pinned Windows distribution. It launches only its isolated profile with
Chromium synthetic-media flags and muted physical output, uses ordinary account
admission, and stages the captured subject against the pinned Windows runtime
dependencies so native child processes never resolve Linux optional packages.
It checks the packaged renderer's explicit capture, RTP, mute, end, stale
invitation and joined native release. Version 2 also requires the original worker
to reach readiness, the first SDK capability observation to be valid, the native
binary's qualified digest, and byte equality between captured WebRTC source and
the pinned distribution. Its credential-free initialization evidence does not
substitute for the required client result. Optional `nativeNode` is a separately
identified diagnostic interpreter, not a runtime downgrade. Supply `--desktop` and
`--resource eval-laptop`. An available scenario is not a passing Windows gate;
consult its report and the current Capability composition record.


`webrtc-playout-windows` records a retained eight-second tone from the actual
AudioAttachment through the pinned Windows WebRTC worker and browser receiver.
It requires `--desktop` and an input JSON containing the absolute `ffmpeg` decoder
path; optional `stream: true` supplies paced provider-sized chunks through the
streaming output ring. Optional `burst: true` instead delivers the complete
eight-second source immediately under the pinned conversation buffer allowance.
The decoder hash is retained and verified during grading. Source and
received Opus bytes remain evidence. The independent grade checks decoded
duration, low-energy windows and tone coherence, plus ordinary connection cleanup.
No model inference or physical microphone is used. This detects playout pacing
faults that RTP counters miss; physical speech quality remains a separate
participant-assisted acceptance.

## Resource access foundation

`resource-discovery` runs the controlled authorization journey
(`evals/journeys/resource-authorization.ts`) with an ordinary conversation
granted only `machine.catalog.read`. That journey requires a packaged Windows
desktop and the registered default Chrome browser; the actual UI button reaches
the trial's fresh browser profile through Electron's `shell.openExternal` and the
Windows URL association. The scenario checks current public
connection observations before login, after login, after restart, after Reset
and after disconnect. The original conversation survives login/reopening;
Reset retains its configured agent and creates fresh work. Every recorded call
must be a machine read: retained authorization neither opens an MCP transport
nor grants the conversation access to it. This tests the packaged conversation
and resource owners, not a model's routing quality or a live vendor's health.
