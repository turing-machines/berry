# Responsive application entry and managed machine releases

Date: 2026-10-12. Status: researched design and implementation acceptance ledger;
not a completed release or a fleet capacity claim.

## Scope and baseline

The shared RN/Expo client must remain usable while a local, self-hosted or managed
machine connects, restores or updates. The public Berry repository supplies the
machine implementation used by desktop and Cloud. Cloud manages placement and
release progression; it does not maintain a fork of machine semantics.

Inspected parent revision: `4052a2d2`; Cloud: `d3c701f`. The main workspace has
independent unfinished changes. Implementation is isolated in
`feat/async-machine-entry-20261012`; delivery must include the latest qualified
installed changes without publishing unrelated drafts.

This is a scoped architecture audit of client entry, machine readiness and fleet
software delivery. It applies Platform alignment A01/A03 (ownership), A05/A19/A30
(identity and custody), A12/A14/A15/A16 (effects and lifetime), A21/A22/A23/A31
(observation and compatible updates), A26/A32 (presentation and evidence).
It does not certify unexamined platform subsystems. Location is a hosting relation,
not a different kind of machine or a different application.

## Primary-source findings

1. **Kubernetes controllers and Deployment status.** Desired state, observed state
   and completed rollout are different facts. A progress deadline exposes failure;
   it does not automatically roll back a Deployment. Availability and surge bounds
   constrain replacement. Berry should expose verified progress and retain stalled
   intent rather than report a successful update from a successful API call.
   [Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/).
2. **Kubernetes StatefulSets.** Stable identity/storage survive process replacement.
   Ordered rolling replacement waits for readiness; partitions allow staged
   promotion. A bad candidate can require intervention even after reverting its
   template. Berry's retained machine is stateful and has one writer, so starting
   two image versions against its disk is not a valid zero-downtime technique.
   [StatefulSets](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/).
3. **Readiness, liveness and startup.** Temporary inability to serve does not imply
   a dead process. Incorrect liveness checks can amplify overload through restarts.
   Berry must separate client usability, account authorization, machine admission,
   restoration and conversation readiness; a failed account/billing read must not
   be used as evidence that a machine needs replacement.
   [Probe contracts](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/).
4. **Docker Swarm.** Rolling updates have explicit parallelism, delay, failure
   action and monitoring windows. The default scheduler pauses on failure; image
   tags resolve to digests. These are useful release controls, but RUNNING alone
   does not prove Berry's retained Tools, Home and History are usable.
   [Rolling updates](https://docs.docker.com/engine/swarm/swarm-tutorial/rolling-update/),
   [service controls](https://docs.docker.com/reference/cli/docker/service/update/).
5. **VMware vSphere.** Management-service updates, ESXi host remediation, VMware
   Tools and guest changes have distinct lifecycles. Image compliance is distinct
   from remediation. Hosts normally enter maintenance mode; automated DRS can
   evacuate VMs first. Berry should likewise separate Cloud API, host runner and
   machine runtime versions. One server with local disks cannot inherit vMotion's
   continuity simply by changing a container image.
   [Keeping vSphere updated](https://knowledge.broadcom.com/external/article/339811/keeping-a-vsphere-environment-up-to-date.html).
6. **EC2 instance refresh.** Desired configuration, warmup, checkpoints, bake time
   and skip-matching avoid replacing the entire fleet indiscriminately. Berry's
   rollout should select eligible machines in bounded pages, skip exact matches,
   pause on failed compatibility and retain a durable cursor/outcome. Dormant
   machines should not all boot just to download an update.
   [Instance refresh](https://docs.aws.amazon.com/autoscaling/ec2/userguide/instance-refresh-overview.html).
7. **Amazon rollback safety.** A mixed-version fleet must tolerate records and
   protocols written by both versions. Prepare readers before enabling new writers;
   test upgrade, coexistence and downgrade explicitly. A retained old image is not
   proof that rollback can read newly written state. Berry should pause an unsafe
   rollout and preserve evidence, never restore an old database over new History.
   [Rollback safety](https://aws.amazon.com/builders-library/ensuring-rollback-safety-during-deployments/).
8. **Google SRE canarying.** A canary needs a limited population, an evaluation and
   integration of its result into release decisions. Startup health alone is a weak
   oracle. Berry's canary must reopen the original machine and conversation,
   validate retained configuration/authority and ensure no replayed paid calls.
   Cohort latency/error changes supplement that witness; a single canary proves
   neither statistical reliability nor hundred-thousand-machine capacity.
   [Canarying releases](https://sre.google/workbook/canarying-releases/).
9. **VS Code remote architecture.** The local UI and remote workspace extension
   host have different responsibilities. Placement is selected by capability and
   host availability. Berry should keep navigation, appearance and account views
   independent of machine restoration while machine operations remain bound to
   their authenticated destination.
   [Remote development](https://code.visualstudio.com/api/advanced-topics/remote-extensions).
10. **Kubernetes API observation.** List/watch uses scoped versions and handles
    expired history by relisting. Versions are not object identities. Berry's
    existing observations should reattach/read after loss, not redispatch commands;
    large fleet work needs indexed due-work and bounded pages, not a complete
    inventory scan for each request.
    [API concepts](https://kubernetes.io/docs/reference/using-api/api-concepts/).
11. **Kubernetes version skew.** Mixed versions are normal during a rollout but
    require an explicit supported matrix and upgrade order. Berry should qualify
    old/new client, Cloud API, runner and machine combinations rather than require
    simultaneous replacement or assume source labels establish compatibility.
    [Version skew](https://kubernetes.io/releases/version-skew-policy/).
12. **Retry/backoff.** Retries need finite budgets and jitter; throttling and
    transient faults are different from authority refusals. Recovery must not
    amplify an outage. Berry should bound observation concurrency and stagger
    reconnects. An uncertain provisioning, payment or model response never
    authorizes a second effect.
    [AWS retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html).

These implications are design conclusions for Berry, not claims that the cited
platforms implement Berry's custody, History or exact Tool authority contracts.
Installing Kubernetes or VMware is not required to adopt these properties.

## Confirmed current gaps and existing owners

| Boundary | Current implementation and consequence | Correction owner |
| --- | --- | --- |
| Account entry | `BrowserAccount.#refresh` serially waits for session, account, catalog, billing and a second session observation; one `working` flag excludes unrelated reads/actions. | Existing BrowserAccount: verified identity first, scoped asynchronous details, bounded observation and mutation lifetimes. |
| Application entry | `BrowserAccountView`, `AccountClient`, `AuthorizedWorkspace` and `ClientView` independently substitute full-screen Startup. The account menu disappears during machine work. | Shared application/navigation owner: stable chrome and account views; connection is a work-area state. |
| Workspace bootstrap | `AuthorizedWorkspace` awaits `Client.connect`, which restores selected work before mounting Workspace. | Existing Client connection lifetime: publish verified catalog before optional conversation hydration, keep mutations disabled until their owner is ready. |
| Account continuity | A transient commercial/session refresh can discard authenticated presentation; old work must not leak across a real session change. | Distinguish transport uncertainty from authoritative session expiry/revocation, with immediate cleanup on authority loss. |
| Public machine source | Cloud CI checks out exact `deploy/berry-revision`, builds the shared app and hosted assembly from it. This is already source reuse. | Retain this immutable provenance; add a qualified publication-to-Cloud handoff rather than a second machine implementation. |
| Existing machines | Directory.updateArtifact requires expected revision/digest, stopped desired state and every allocation released. The existing CI `deploy/hosted_delivery.py` updates the nominated synthetic canary, validates its retained Home/History/financial state, then promotes the default for new machines. Other existing machines retain their pinned artifacts. | Preserve Directory/Fleet and host writer fencing. Add durable bounded release progression around these operations. |
| Runtime compatibility | Parent RuntimeCompatibility, exact preparations and configured selections protect durable machine data. Image health does not inspect all of them. | Reuse the common public compatibility/activation owners in the hosted release path; refuse unsupported predecessor transitions. |
| Fleet execution | Fleet.reconcileOne already claims indexed due machines with SKIP LOCKED. Release scripting still targets one operator-nominated canary. | Extend existing Cloud lifecycle owners for rollout state, bounded cohorts, restart recovery and observed completion. |

No change may fabricate a machine, show a different user's cached account,
broaden grants, alias retained Targets, copy credentials into renderer storage,
recreate a second account website or automatically replay accepted effects.

## Intended model

```text
Public Berry source -> qualified immutable release -> desktop/web/machine artifacts
                                                 -> Cloud release selection
                                                    -> bounded eligible cohort
                                                    -> per-machine compatibility
                                                    -> fenced replacement
                                                    -> observed readiness + acceptance

Shared client shell
  + human account observation -> profile / plans / account actions
  + selected machine connection -> verified catalog -> selected work hydration
```

The shell's lifetime is the client view. Human authority is the existing account
owner's verified session. Machine authority is separately checked by the selected
machine/Cloud transport. Connection attempts and optional resource reads belong
to cancellable lifetimes; changing account, origin or machine retires old reads.
Late replies cannot restore old access or redirect current navigation. Account
and appearance views must survive background machine readiness changes.

A release identifies exact source, assembly/configuration inputs, platform and
image digest. A machine retains its logical ID, generation, disk, preparations,
configuration, secret references and History while its process/artifact changes.
Cloud's desired version and the host's observed running version remain distinct.
Publication can enqueue an eligible release; it must not report an entire fleet
updated. Rollout scope and limits are data, not hardcoded plan tiers.

## Ordered implementation and acceptance gates

1. **Account critical path.** Publish verified account identity without waiting
   for catalog/billing/machine startup. Prove delayed details do not block account
   controls, fail independently, retain pending intent and cannot publish after
   sign-out, account change, server change or close.
2. **One responsive application.** Remove blocking entry composition. Use the
   common shell for local/remote/hosted connections. Keep account, settings and
   navigation usable under delayed/failed connection. Preserve selected screen
   and input when readiness arrives; no placeholder machine can accept work.
3. **Bootstrap and reconnect.** Separate catalog availability from conversation
   hydration. Verify cold/warm/reload/loss/recovery with exact machine/generation,
   no extra Home or duplicated dispatch, and cancellation without late takeover.
4. **Public release contract.** Trace the qualified source through all artifacts
   and hosted compatibility. Add a maintained handoff from successful public
   publication to the exact Cloud pin/candidate; rejected or superseded builds
   must not activate. Preserve independently delivered client/runtime fixes.
5. **Durable fleet progression.** Add staged selection and per-machine outcomes
   using Directory/Fleet rather than a second scheduler. Restart after every
   transition, preserve original update intent, skip matching artifacts and
   explicitly paused machines, isolate failed candidates, bound concurrent
   replacement and prefetch, and recheck custody/compatibility before activation.
   Unconfirmed stop never releases storage or permits a second writer. A
   compatible hot handoff must be demonstrated before claiming zero downtime.
6. **End-to-end delivery.** Scoped checks, actual rebuilt desktop journeys,
   installed artifact verification, shared web deployment and public acceptance.
   Hosted canary uses original data and no paid inference; fleet status must
   distinguish selected, prepared, running, verified, deferred and failed.

Measure auth-to-usable-shell, account-detail latency, machine-ready latency and
conversation-ready latency separately, including cold/warm and failure cases.
Retain request counts and p50/p95 for repeated trials with their environment;
no arbitrary server capacity or universal latency guarantee follows from them.
For rollout measure eligibility scan/page cost, worker concurrency, host download
and disk pressure, drain duration, activation failures, version distribution and
retained-data compatibility. Large synthetic inventory establishes algorithmic
bounds; actual server throughput requires its own load measurement.

## Execution evidence

Client gates 1–3 are implemented and delivered. BrowserAccount publishes verified
identity before independent catalog/billing projections. Machine opening has a
separate bounded lifetime. The existing Workspace owns navigation and account
forms across machine readiness. No fake machine or alternate account app exists.
The shared chooser's generation-scoped provider wraps machine views only.

Final combined source `f37d2044…` at capture commit `cf27a898…` passed both
typechecks, architecture, 118 selected tests and two actual packaged Windows
journeys. Artifact `55bc95f3…` was rebuilt, installed to C:\Berry and observed
running (shell 11324, owned runtime 23672). Its runtime is byte-identical to the
intervening installed harness release `f8bafa53…`; only Berry.exe/app.asar differ.
All 4,895 initially observed History values remain. Configuration, preparations,
installations and Targets changed concurrently between observation and replacement;
we preserved those updates and do not claim these projections were unchanged.
Secrets and Usage remained identical. No source activation, Reset or inference
was submitted to the user's machine by this task.

The shared web export is deployed at `https://app.stage.strawberry.ai`, digest
`2338ae37…`, source `8b888fe7…`. Public synthetic-account acceptance passed login,
editable profile during held machine/catalog/billing requests, original Home,
reload with exact machine/generation/Home and sign-out. The profile draft survived
connection; no profile edit was saved and no model request was submitted.
One WAN trial observed shell/profile at 1,332/1,436 ms after Sign in; machine
completion at 6,376 ms includes intentionally held entry. These are neither
unmodified WAN percentiles nor load/capacity guarantees. Controlled exports also
pass delayed and failed service cases. Original failures and superseded captures
remain under `artifacts/async-entry-2026-10-12/verified.json`.

Gate 4 now has a concrete source handoff: the platform CI publisher advances
`releases/qualified` after successful Linux and Windows jobs for a commit still
contained in main. New unqualified commits wait without cancelling the active
main qualification. An already newer qualified reference cannot be overwritten.
This avoids starving releases while source changes continuously; PR checks can
still supersede older PR checks. GitHub keeps at most one newest pending run in
the default concurrency group, rather than building every intermediate commit.
[GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
The Cloud follower accepts only a descendant of its current exact source pin,
records the pin and dispatches its existing pipeline once. GitHub's documented
GITHUB_TOKEN push suppression requires that explicit dispatch. No new cross-repo
write secret is needed. Same, forward, older, divergent, unknown and malformed
source selections were exercised against an actual isolated Git repository.
The parent changes are on main; Cloud follower changes are published on
`feat/qualified-source-handoff-20261012`, awaiting successful upstream publication
before promotion/activation. Two pre-existing parent CI bootstrap failures were
reproduced: missing locked ACP dependencies and stray JSX outside a render body.
Minimal fixes are on main, including a missing fixture submission helper. The
Windows package then built and exercised its conversation successfully, but its
diagnostics gate rejected an account 409. A controlled concurrent-sign-in witness
reproduced provider discovery's mutation-lock refusal. Public provider discovery
now remains independent, while a second mutation still refuses; 49 account checks
pass. This is not yet a successful end-to-end GitHub handoff.

Cloud already builds the parent source pin and performs an automated synthetic
canary transition before promoting the new-machine default. General fleet
progression remains Gate 5. RuntimeCompatibility is a candidate data reader, not
a complete retained-Tool operational check. The public idle-stop barrier is now
implemented in main (`d7e3e952`, fixture follow-ups `5166c3df`); its contract is maintained in
[Updates](UPDATES.md#machine-runtime). Eighteen Control/Host/HTTP checks pass,
including ordered input races and cleanup writes. The first qualification retained
an original compatibility-worker SIGSEGV; an independent unchanged-file check and
canonical continuation subsequently passed. The packaged witness initially compared
process-specific device observations, then an unused Usage observation's `since`
revision. Both original failures remain. Its final assertions preserve exact
configured selections, every original History value, account/machine identity and
all financial totals; the unused accounting baseline is recorded separately after
explicit zero-dispatch assertions. These are fixture corrections, not data repair.

Follow-up capture `ce39a062` passed both typechecks, architecture, 121 selected
tests and all three packaged journeys. Its artifact `f5cc42a4` was installed, but
an intervening independently delivered frontend `e323e900` had superseded its
predecessor. A shell precondition failed without stopping the subsequent install;
three newer peer files were temporarily replaced. Original profile data was
retained. This delivery error is recorded in `delivery-handoff/incident.json`.

The canonical native installer now checks `--expected-installed` both before
stopping processes and under the existing SQLite writer exclusion before copying.
An exact predecessor mismatch refuses replacement. Its controlled witness covers
both the initially stale candidate and a release changing during process stop.
Combined source is rebuilt from the exact qualified peer release, retaining all
its runtime/catalog inputs and renderer, plus the owned follow-up changes.

The combined account journey exposed a separate desktop lifecycle race: reading
an already owned live connection republished Starting, temporarily revoking the
same window's reopen authority. The shell now returns its observed owned endpoint
without re-entering startup. The existing child lifetime still fences actual stop,
Reset and process exit. A regression witness asserts both stable ownership during
another read and revoked ownership during a real reopen. Capture `7d13ca1d` passes
both typechecks, architecture and 137 selected tests. Its rebuilt artifact
`5ba1ae75` retains the peer renderer byte-for-byte; only `machine.mjs` differs in
app.asar, alongside the five owned runtime files. All three native journeys pass, including account/server reconnection. The exact
artifact is installed and running under the checked predecessor. All 3,808
original exported History values, generation 26400, revision 26814, preparations,
installations, Targets, configuration, secret observations and Usage are retained.
A first post-install read reached the still-restoring process and received
ECONNREFUSED; after observed readiness the original profile check passed. The
original failed attempts remain evidence; there is no clean full-platform claim.

The parent CI also revealed stale release witnesses: an explicitly named grant
selection was absent; a documentation-only reader accidentally narrowed its Tool
document scope to empty; removed-agent input ignored the current grant owner;
and routing used an iteration count as a child-process deadline. Scoped corrections
pass their exercised behavior, preserve removal's refusal and retry the original
unaccepted input only after explicit selection restoration. The shipped ACP
scenario lacked its declared resource adapter and machine catalog; the subsequent
canonical Tool surface change supplies these on main. Original CI and local
failures remain recorded. A complete GitHub source handoff is still unqualified.

Directory/Fleet must retain their exact revision and writer fences; closed-loop
cohort progression must be durable, paged and restartable.
A failed candidate pauses progression; an old image alone is not safe data rollback.
No fleet-wide update, zero-downtime or hundred-thousand-machine capacity is claimed.

### Release continuation, 2026-10-13

Optional browser provider discovery is now independent of account mutations and
session authority (`6a3b85b0`). A held discovery read cannot block email sign-in;
a late 401 or transport failure cannot revoke an already verified account. Both
new regression cases failed before the fix and all 22 browser-owner tests pass
after it. Cloud's actual asset-server witness also passes with that endpoint
returning 503, without signup, mail or paid effects.

A clean Windows CI found that Metro watched only one root dependency, hiding
newly imported AJV packages. `0d0fdf32` exposes the root `node_modules` closure
without duplicating dependency versions or scanning the protected reference tree.
The clean Windows build and packaged journeys pass. This follows Metro's explicit
source/dependency visibility requirement; Expo's automatic monorepo setup applies
to declared package-manager workspaces, which this selective configuration does
not claim to be ([Expo monorepos](https://docs.expo.dev/guides/monorepos/)).

The shared-entry desktop was rebuilt from the independently delivered source
lineage with the current installation's captured UI catalogs. Source capture
`eb867e25` at `e781aa1e` passes 120 selected tests, both typechecks, architecture
and two actual packaged journeys. Artifact `5c077bba` is installed and verified
running; only `Berry.exe` and `resources/app.asar` differ from `82081180`. All 2,891
values in the preflight observation remain, the generation/configuration/secrets
observations are unchanged and all five agent entries are available. Concurrent
user work advanced History from 27029 to the installation fence at 27128; that
same revision remained after restart. Usage changed in the preflight interval,
so this is not an unchanged-Usage claim. The task made no model/payment request.
Earlier candidates omitted sixty retained catalog files and were not installed;
the first delivery command had no generated catalog and failed before stopping
Berry. These original attempts remain in the private evidence.

The full machine regression then exposed two production problems and outdated
witnesses, independent of account entry. `5a68688b` restores component services
through the original retained driver constructor and exact version under the
current grant ceiling. The existing Services owner verifies that identity before
restoration, and PackageComponent reuses the accepted binding. No new journal,
record conversion, permission broadening or replacement by current driver name
is introduced. A missing or incompatible constructor still refuses. The real
fixture captures orderly cleanup after closing its original host, retains both
service IDs/bindings across a grant change and exercises their actual processes.
A different reconstructed driver cannot launch or mutate service intent.

Authored native transfers can progress beside their original asynchronous calls;
conversation positions without a successor still wait without receipt-only
inference. Both transfer races and Video Studio's real conversation/production
fixture pass. MCP observation uses its management owner; the retained-program
refusal checks the current diagnostic. Thirteen selected files pass 105 checks,
both typechecks and architecture. The maintained async-entry suite now includes
these adjacent service/workflow boundaries. This repair is committed to main but
has a separate final desktop and full CI gate; it is not certified by the earlier
shared-entry artifact. A first local admission refusal and a later sensor-loss
cancellation are retained rather than counted as passes.

Cloud candidates `38319331430` and `38321441545` retain their original browser
and seven machine-regression failures. Their image/host-inspection stages were
skipped. The next candidate selects public `f33a2b44`; its branch pin is a test
input, not a promotion of the qualified channel or a staging deployment. Physical
host inspection, operational retained authority, bounded durable fleet cohorts
and migration/deployment gates remain as described above.

The retained-service desktop continuation is now delivered too. Capture
`650a5778` at private retained-source revision `9c4a3ebf` passes both typechecks,
architecture, all 225 tests in the twenty-file selection and both actual Windows
account/smoke journeys. Rebuilt artifact `75b25138` is installed and verified
running (desktop 22328, runtime 8288). Exactly four owned runtime files differ
from `5c077bba`; its shell, renderer and captured catalogs are unchanged. All 3,257
original values, History revision 27146, generation, preparations, installations,
Targets, configuration, secret observations and exact Usage remain. All five
original agent entries are available. No source selection, Reset or paid request
was made. The initial fixture adaptation errors, missing generated fixture input
and guard refusals remain in the evidence; no clean aggregate attempt is claimed.

Cloud candidate `38323019565` passes both full machine shards (2,387 passes,
thirteen skips), Cloud checks and exported-account journeys. The hosted image
then fails because its context omitted the new common UI build owner inputs.
Public `5d705487` fixes the build closure without adding another packager or
shipping client build dependencies in the runtime. A further Cloud correction
places the reviewed declaration at the parent's canonical
`assemblies/hosted/machine.yaml`; the published command and declaration bytes
must pass the existing artifact verifier on the disposable runner before staging.
These candidate corrections still require successful image/physical CI and
deployment; the installed desktop evidence does not qualify the server rollout.

Public source `28cee5c8` subsequently passes the full Linux check (2,392 tests,
thirteen skips), both typechecks, architecture, the browser journey, packaged
Windows journeys and qualified-source publication in run `38327960714`. The
pending-input witness now compares the exact wire identity/content, excluding
the separately retained local display timestamp. Its original failure is retained.
Cloud candidate `108b1c5` passes 513 Node checks, 72 Python checks, both full
machine shards and the exported account interface. Account-fixture teardown
first disables its isolated browser network, releases held work and waits for
route callbacks before closing the browser.

All three candidate images build successfully. The first actual gVisor trial
then exposes an eval-launcher error: a file-backed SQLite worker inherits the
parent's `--input-type=module`, which Node refuses for a filename. The seeder now
uses an ordinary module; the runtime inspector uses an ordinary eval with dynamic
import. Both actual local seed cases and the actual readonly reader pass; an
unavailable retained component still refuses with unchanged SQLite bytes. Fifteen
host-inspection checks pass. The original physical failure is preserved, and
physical acceptance must still run on these corrected commands.

Normal application delivery now selects Cloud/API and the shared web application
independently of machine activation. Explicit hosted activation keeps its original
canary, declaration and retention gates. The current canary's retained Tool names
and MCP version differ from the candidate declaration; changing an approved hash
alone cannot qualify that transition. No machine update is admitted by this
application release.

The separately reviewed zero-intent schema expansion is active on staging.
The original allocator was retired; the existing Database owner applied 033–035
in one transaction while the old contact endpoint continued lease renewals.
That predecessor exposes no update-inspection API. All four database-backed
control owners then selected the checked Cloud image `ff6beb29` from `108b1c5`,
before any update admission. The transition took 8.308 seconds including its
four-second stability observation. All 34 original migration hashes remain,
three forward records are added and the update table remains empty. Both running
allocations retain their original runtime IDs, images, start times and restart
counts; their leases advance. Host worker, expiry, hosted artifact selection and
protected configuration remain unchanged. This bounded empty-table expansion is
not permission to retain an old allocator over accepted update intents.

Public acceptance after that control transition passes on the previously shipped
web application: account controls work while this browser holds catalog, billing
and machine entry; the unsaved profile draft survives connection; reload retains
the original machine, generation and Home instance. No API or page errors and no
inference occur. Its 1.856-second shell and 2.002-second editable-profile readings
include actual sign-in and public network time; the deliberately delayed machine
arrives at 7.988 seconds. This single sample is not a load or percentile result.
The subsequent final main application release and its public acceptance pass.
Cloud source `06b9ab9` completes run `38330327542`, including both full machine
shards, Cloud checks, shared-account qualification, all image builds, actual
gVisor inspection and deployment. The physical witness retains both original
database bytes and allocation identity, releases the exact reader/filesystem
and reconstructs its receipt without another inspection. It proves the scoped
same-image readonly boundary, not operational compatibility across Tool versions.

The running API/control image is `6d60f9fb…`; the shared web image `44396df3…`
selects parent `28cee5c8`. Public acceptance on that final image passes with no
page/API errors: shell 1.338 s, editable profile 1.475 s, deliberately delayed
machine 8.593 s. The draft, original machine, generation and Home survive
connection/reload; logout succeeds and no inference is submitted. Both existing
hosted processes retain their IDs, images, start times and restart counts through
the full release. Protected configuration and hosted artifact selection remain
unchanged. Local dev Cloud also answers `ready` after main integration.

Operational retained-Tool qualification and durable bounded fleet cohorts remain
unfinished. No fleet-wide upgrade or complete commercial-readiness claim follows
from this application release. Final receipts include `final-stage-receipt.json`,
`final-runtime-preservation.json`, `host-inspection-final.json` and
`public-final-1/report.json` in the private evidence directory.

The independently delivered desktop successor `edf01578` retains all four runtime
files from this task's installed `75b25138` artifact byte-for-byte. This continuation
does not replace that newer installation. Private records are under
`artifacts/async-entry-2026-10-12/`, especially `forward-control-receipt.json`,
`control-public-1/report.json`, `seed-module-check/` and
`release-continuation-20261013.json`.
