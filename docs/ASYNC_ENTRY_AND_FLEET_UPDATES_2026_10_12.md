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

Client gates 1–3 are implemented in the existing shared owners. Initial entry
publishes authenticated account identity before commercial projections, and one
Workspace persists across connection readiness. Background machine admission and
account actions have independent bounded lifetimes. Account/profile edits remain
mounted when the machine catalog arrives; machine operations still require their
real authenticated API. No new machine state owner or placeholder machine exists.

Feedback: 26 focused account tests and two actual shared-web export journeys pass.
The broader seven-file selection passes 117 tests with both typechecks and the
architecture check. Controlled delayed-response web trials observed the shell in
256–284 ms and an editable profile in 372–412 ms; these are two local observations,
not WAN percentile measurements. Windows qualification rebuilt artifact
`9cc70a5f…`, but its original journey failed because the fixture assumed Home and
the account gate were mutually exclusive. The corrected fixture observes the
local process receipt separately. Its next run passed delayed-machine profile
retention, then exposed another outdated assumption: social sign-in used to
remount Home instead of retaining the selected account screen. Original results
remain under `artifacts/async-entry-2026-10-12/`; neither failed aggregate run is
reported as a pass. The newer installed `d94316ca…` visual/runtime release is being
combined before final qualification; no older artifact is authorized to replace it.

Current release gap refinement: Cloud already builds the exact parent source pin
and performs the automated canary transition. The missing gates are a qualified
upstream-source handoff and durable progression beyond that canary. The public
platform architecture does not imply current repository visibility: the repository
was observed private, and this work does not change its visibility. RuntimeCompatibility
is a read-only candidate reader, not a complete operational retained-Tool check or
an atomic admission barrier. Full automatic running-fleet activation must retain
those distinctions; a successful image build cannot authorize replacing all disks.

Gates 4–6 remain open until their specific implementation and delivery evidence
are recorded. No fleet-wide update, zero-downtime or capacity claim follows from
these client changes.
