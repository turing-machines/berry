# Runtime loading, activation and interactive readiness

Date: 2026-10-14. Status: implementation in progress; no completed-platform,
final desktop delivery or latency-SLO claim.

The user requested a foundation-level redesign of loading and initialization,
using operating systems, Kubernetes, Unreal and other extensible platforms as
evidence. The requirement covers cold opening, restart, Reset, ordinary use and
background recovery. Showing a shell or improving one benchmark does not close it.

Baseline main is `3beac89d`; isolated worktree is
`refactor/runtime-readiness-20261014`. Thirty-three concurrent working paths were
unchanged by the preceding Reset integration. Actual installed and running
desktop is `d75b530f7d71ad9ad1f0e3aa49f956a09a3d2c94fe2b55440a4f8ad7b8a252f2`,
built from the retained delivery lineage at `c05dbb51`, not this new source.
That installation preserves all 1,684 values, revision 29656, generation 28999,
five preparations, original instances/continuations, settings, custody and Usage.
New source changes below are not yet installed.

## Primary-source comparison

The inspected [platform alignment](PLATFORM_ALIGNMENT.md),
[terminology](TERMINOLOGY.md), [structure](STRUCTURE.md),
[assembly](ASSEMBLY.md) and the existing
[resource migration sequence](CAPABILITY_COMPOSITION.md#resource-migration-order)
govern Berry ownership. The following transfers are design inferences, not claims
that Berry implements those platforms or their enforcement boundaries.

| Primary evidence | Relevant mechanism | Berry inference and limit |
| --- | --- | --- |
| [systemd v256 socket units](https://raw.githubusercontent.com/systemd/systemd/v256/man/systemd.socket.xml), [unit ordering](https://raw.githubusercontent.com/systemd/systemd/v256/man/systemd.unit.xml) | Socket activation supports demand-driven and parallel service starts. Ordering and requirement dependencies differ. | Expose the necessary endpoint before unrelated facilities finish. Retain actual dependency edges and cleanup ownership; no second generic supervisor. |
| [Windows driver startup](https://learn.microsoft.com/en-us/windows-hardware/drivers/kernel/improving-system-startup-performance), [application startup](https://learn.microsoft.com/en-us/windows/apps/develop/performance/app-startup-performance) | Defer unnecessary startup work, overlap required initialization, minimize modules in the critical path and load data progressively. | Classify work by the user journey it serves. A global all-components barrier is not justified by a declaration that those components are installed. |
| [Apple launch optimization](https://developer.apple.com/documentation/xcode/reducing-your-app-s-launch-time), [responsiveness](https://developer.apple.com/documentation/xcode/improving-app-responsiveness) | Keep expensive initialization off the launch path and non-UI work off the main thread. Joining background work from the main thread negates concurrency. | A Promise or `async` keyword does not remove CPU work or an application-wide readiness dependency. Measure actual event-loop and interaction latency. |
| [Kubernetes controllers](https://kubernetes.io/docs/concepts/architecture/controller/), [startup/readiness/liveness](https://kubernetes.io/docs/concepts/workloads/pods/probes/) | Desired and observed state differ; controllers own particular transitions. Readiness, startup and process health have different purposes. | Project configured membership immediately; track actual activation separately. Capability readiness gates the operation that needs it. Do not restart the whole UI because one supplier is pending. |
| [Unreal asynchronous asset loading](https://dev.epicgames.com/documentation/en-us/unreal-engine/asynchronous-asset-loading-in-unreal-engine) | Hard references can load a whole asset graph. Metadata and soft references permit inspection before loading; asynchronous loading retains dependencies until completion. | Package descriptions must not import every implementation. Load selected implementation code explicitly, then publish validated contributions under its existing scope. No new universal asset/resource manager. |
| [VS Code activation](https://code.visualstudio.com/api/references/activation-events), [extension host](https://code.visualstudio.com/api/advanced-topics/extension-host) | Activate for a relevant command/view/language; separate extension execution from UI work; avoid unconditional startup activation. | Declarative metadata, selected code, live acquisition and first use are separate boundaries. Dormant components must not spend startup CPU or start processes. |
| [Node worker threads](https://nodejs.org/api/worker_threads.html) | Workers address CPU-heavy JavaScript; asynchronous I/O has a different implementation boundary. | Keep the existing storage/code workers. Move measured CPU work only at its owner with bounded transfers and cancellation; wrapping it in an async function is insufficient. |

## Required ownership and loading law

Keep one authoritative owner per fact: History/State for accepted data,
Installations for preparation, ComponentManager for selection, ComponentScope
for activation, Services/Schedules for ongoing intent and occurrences, and the
existing client for navigation/drafts/feed. Loading does not grant authority.

Three paths are required, chosen by demonstrated dependency:

1. **Required before the particular action:** exact machine/generation and
   destination checks, authentication, durable acceptance before effects and
   the actual dependencies of an invoked operation. These waits remain bounded
   and cancellable; they do not freeze rendering or unrelated observations.
2. **Background:** independent activation, original-operation recovery, catalog
   refresh, optional services and bounded reclamation. The original owner joins
   work, records failure, rejects late publication into a changed lifetime and
   preserves uncertainty. Background never means detached or silently retried.
3. **On demand:** implementation modules, resource use and expensive views that
   are not needed for the current journey. Concurrent consumers share one
   acquisition under the existing owner. Inspection neither activates nor runs.

Chat history, navigation, selection and drafting must remain available while
unrelated capabilities load or fail. A preparation being loaded is distinct
from a permanently unavailable exact binding. Accepted Targets/grants are never
replaced by same-name placeholders. Earlier messages, publications, attachments,
UI mounts and drafts cannot disappear during readiness changes.

## Confirmed causes and ordered implementation gates

1. **Metadata imports code.** `Distribution.open` imported all 32 component
   implementations at module initialization, including unselected components.
   A fresh Linux process observed 1,170 distinct module load URLs and 602 ms for
   distribution import. The installed desktop also spent about two seconds
   between backend launch and its first runtime log; that interval is broader
   than the isolated import measurement and is not attributed entirely to it.
   Move the exact declaration to the owning package manifest, load code only
   when constructing a selected implementation, and reject declaration drift.
   Remove static declaration copies and eager profile implementation imports.
2. **Observation waits for activation.** `compose` restores History, State,
   Installations and Control before component binding, but `openAssembly` does
   not expose that restored owner until all binding/preparation completes.
   Desktop consequently publishes its HTTP connection only after those tasks.
   Separate restored read access, foundational account/UI channels and actual
   work readiness. Keep one Machine/History writer and one server lifecycle.
3. **Independent work shares global waits.** Component activation and
   `Installations.bind` still collect a global result. Prepare and publish exact
   independent entries under their owners; await only their actual dependency
   closures. Keep deterministic conflict checks, authority and cancellation.
4. **CPU work can delay observations.** Profiles show JSON validation/ownership
   and History reconstruction consume runtime CPU. Identify long tasks after
   gates 1–3, then remove redundant work or use existing bounded worker ownership.
   Do not weaken content validation or retain another configuration database.
5. **Client and shell readiness are coupled.** Desktop `ensure` resolves only
   on full runtime readiness; account authentication then creates the client.
   Chat display/drafts must hydrate once from the restored owner while relevant
   send/actions report their own preparation state. Remove full-screen/remount
   transitions caused solely by optional background initialization.
6. **Release the entire journey.** Qualify source, actual rebuilt distribution,
   installed predecessor compatibility and running artifact separately. Repeat
   cold open, Reset and slow/failed component scenarios on the final source.
   Preserve concurrent delivered UI/runtime fixes and all user state.

These are scoped loading gates at the existing owners. They do not create a
competing resource migration sequence or authorize uncertain effect replay.

## Coverage ledger

The full alignment coverage matrix is accounted for below. Inspection is not
qualification. Remaining rows are explicit work, not a platform pass.

| Alignment area | Inspected loading boundary / current finding | Remaining evidence |
| --- | --- | --- |
| Machine foundation | `compose`, Machine, Control restoration; one restored owner exists before binding | Early read publication and cancellation |
| Control/Tools | Exact Target lookups and Host driving inspected | Pending dependency versus missing binding; no premature dispatch |
| History/Store | Previous atomic Reset/direct page loading is installed | Slow storage and background CPU contention without duplicate writers |
| Named State | Selection/CAS remains authoritative | Configuration changes during asynchronous acquisition |
| Content/Memory | Physical page reuse and bounded loading inspected | Cache eviction and unchanged logical closure under staged loading |
| Packages/manifests/build | Eager distribution graph confirmed; declarative extraction implemented | Drift refusal, package building and final packaging |
| Software preparation | `Installations.open/bind` separates metadata internally but waits globally | Independent preparation publication and original captures |
| Component configuration | Existing saved selection and dependency plan retained | Removed/disabled components never imported or activated |
| Component activation | Existing scope/coalescing/cleanup and ordered admission inspected | Close/Reset during blocked module load and native acquisition |
| Resources/catalogs | Contribution publication follows activation | Slow supplier cannot hide unrelated metadata or chat |
| Devices | Audio implementation imported on startup; native opens are selected-owner work | Inert discovery, first use, cancellation and absent device |
| Models | Provider SDKs imported eagerly through distribution; profile binding can defer imports | Available model independent of another pending provider |
| Context/language | Loader is supplied above Control | No native work required for retained feed reads; captured context remains exact |
| Compositions/agents/apps | Agents derive membership/history from accepted preparations | Selected agent and original instance visible before runtime dependencies |
| Allowance/accounting | Existing Usage owner retained | No dispatch or accounting mutation from inspection/loading |
| Credentials/custody | Account/Secrets bootstrap precedes other acquisition | Authentication remains real; exact custody preserved during staging |
| Browser/workspace/sandbox | Concrete implementations remain selected-owner access | Browsing chat never starts browser/process/sandbox use |
| Processes/services/schedules | Existing intent and cleanup owners retained | Original recovery in background; no duplicated occurrence or replay |
| Ports/messages | History/Control readers need no live implementation | Input receipt, retained output and lost acknowledgement during readiness |
| Streams/media | Retained content differs from live resource acquisition | File/media display while corresponding live provider is unavailable |
| Mail/search/external data | Implementation code can be deferred by selection | No submission/discovery solely for opening chat |
| Server/HostChannel | Listener currently starts after all binding | Authenticated reads early; action-specific bounded waits; channel lifetime |
| Presentation/UI | UIHost currently constructed inside late attachment binding | Early retained publication, mount stability, stale action refusal |
| Shared client/platform shell | Local connection/account/client waits traced | Real packaged history/draft/scroll responsiveness under blocked suppliers |
| Update/runtime delivery | Actual predecessor d75 and preservation receipt captured | Final combined source/build/install/run identities and compatibility |
| Reset/account affinity | Atomic retained generation installed | New generation chat before optional activation, unchanged account/custody |
| Cloud/fleet/commercial | Public account/hosted-assembly boundary only | Shared staged contract qualification; private Cloud internals excluded |
| Networking/external harness | Component/Port ownership retained; protocol internals not yet audited here | Observation without harness launch; original remote work identity |
| Diagnostics/observability | Correlated phase logs and profiler evidence retained | First frame/chat/work milestones and bounded dependency waits |
| Evaluation/build tooling | Existing workload owner, frozen qualification and desktop delivery retained | Negative controls plus actual final Windows journeys and timings |

Protected `berry/`, vendor/generated code and private Cloud implementation are
not rewrite destinations. Their runtime dependency exclusion remains enforced.
The lifecycle paths used by the current platform are the refactor scope.
Alignment A01–A04/A21/A26/A28 govern decomposition; A05–A10/A19/A22–A25/A29–A31
govern identity/authority/preservation; A11–A18/A20 govern acceptance and bounded
effects; A32 governs the final claim. All remain release obligations.

## Evidence and completion requirements

Task evidence is under `artifacts/runtime-readiness-2026-10-14/`.
Initial metadata refactor observes 202 module URLs / 162 ms in a fresh Linux
process, versus 1,170 / 602 ms. Every one of the 32 original descriptor values
is unchanged. These individual measurements are not percentiles, a cold desktop
benchmark or completed UX acceptance.

Required counterexamples include: blocked/unavailable unused implementation;
one slow selected supplier while reading and scrolling original chat; unrelated
ready agent invocation; cancellation/Reset during initialization; stale completion
after replacement; changed descriptor/Target/grant; lost input acknowledgement;
missing native device; original service recovery without replay; retained UI and
attachment access without a live provider; shutdown joining exact owned work.

Record launch-to-frame, restored-identity-to-first-chat, action acceptance and
required-capability wait separately. Measure cold and warm launches, 0/100
messages, the observed configured setup, and foreground interaction during
background loading. Inspect frame/long-task and API latency distributions, not
only averages. No final numerical SLO is claimed before those workloads are run.
Completion requires removal of the eager/global legacy paths, passing relevant
failure and preservation witnesses, final desktop rebuild/delivery and verification
of the running artifact. This document and the first loading gate do not close
the user's goal.

## Staged restoration source qualification

The second source stage restores one Machine/History owner, publishes its
authenticated read API and foundational account/configuration/UI channels, then
continues optional component activation. Desktop progress explicitly distinguishes
background preparation from foreground Reset. A later initialization failure
cannot reclaim a published Host's History behind its finalization boundary.
ComponentScope now observes its attachment's cancellation before shutdown joins
acquisition; it remains the sole acquisition/cleanup owner. An unopened main Home
adopts only its verified same-agent instance and retains its Conversation/draft.
An independent view, another selected instance or another generation cannot adopt it.

`entry-check-2.log` passes 19 execution/recovery, read-access, cancellation and
Home checks. `entry-static-3.log` passes both typechecks, the 590-file architecture
check and 38 desktop/Component lifetime checks. `transition-check-1.log` passes
10 targeted checks including Reset while acquisition is blocked: cancellation
settles without opening the fixture gate, and the original configured source is
captured before History closes. Earlier parallel qualification retained two Node
SIGSEGVs; the unchanged affected files passed 29 checks sequentially. This is
neither a native-stability repair nor a clean aggregate/full-platform claim.

After incorporating main `1a779e17`, `merged-stage-check-1.log` passes both
typechecks, architecture and 72 selected checks. Its recorded runner used eight
test workers: the workload owner cleared the requested worker environment limit
in Unrestricted mode. It retains
the newer configured-capability repair and main's explicit storage-directory
test owner; no peer source or user installation is replaced during integration.

This stage still gates execution/software requests on overall initialization.
Secret-store setup and host-module acquisition also remain before read publication.
Per-dependency readiness, early fresh-Home presentation, CPU/interaction profiling,
actual packaged cold/warm/Reset journeys and final desktop delivery remain required.
The running application has not been updated with either readiness stage.

## Independent preparation restoration

Installations owns one transient loading operation per accepted preparation.
It loads immutable content and calls its composition loader outside the History
writer transaction. Only validated captures and exact binding publication enter
that transaction. Each result publishes independently and wakes the existing
machine observers. Preparing is distinct from unavailable in the same domain
projection; it is not another durable readiness record.

Bindings can hold an exact retained Target pending while its original owner loads.
Such a hold publishes no implementation, callable catalog entry or authority.
One borrower's release cannot withdraw another hold. Matching implementations
become usable immediately; same-name replacements cannot resolve old identities.
Control postpones missing pending programs/calls, including an already dispatched
effect's recovery, rather than recording a premature binding failure or unknown
result. Withdrawal or actual incompatibility retains the existing refusal and
uncertainty rules. Cancellation and original execution deadlines still apply.

Prepared HTTP openings now join their own preparation. History/content IO does
not join overall initialization. Agent admission rechecks the original selected
preparation/version after its wait; a removed/replaced selection cannot be invoked
by stale work. Host can drive independently restored roots before overall
initialization completes. Machine shutdown cancels and joins preparation loading
alongside owned resource release before final History capture.

`preparation-serial-1.log` passes 62 scoped checks with an explicit Node
`--test-concurrency=1` and compile cache enabled. The public-agent HTTP witness
executes ready work and restores its original active root while another exact
preparation remains blocked. Other witnesses cover a concurrent State write,
caller cancellation without shared-owner cancellation, Reset, selected-agent
removal, synchronous release failure, pending external receipt recovery and
changed/withdrawn Target controls. Both typechecks and architecture pass in
`preparation-check-6.log`; that parallel behavioral cohort retains 42 passes and
two file-level Node SIGSEGVs. The same two files pass 22 checks separately with
compile cache disabled (`preparation-affected-1.log`); neither observation proves
the cause or a native-stability fix. The earlier expected-release fixture hook
failure is retained in `preparation-check-5.log` and corrected at its cleanup owner.

Component contribution collection is still global before preparation binding.
Configuration changes and existing-instance input still join that remaining
catalog initialization boundary. The next refactor must separate retained Target
descriptions from implementation availability and publish component contributions
through their existing owners. CPU/native-worker profiling, first fresh-Home
presentation, packaged interaction qualification, final rebuild and installation
remain required. No readiness-stage desktop artifact has been delivered.

## Early Home presentation source

Home selection now includes its verified unopened agent, so retained preparations
after Reset can display the ordinary ConversationFeed and editable draft before
startup creates an instance. RetainedWork keeps one presentation key for Home
through that adoption; the late instance updates the same pane rather than
mounting another workspace. A preparing conversation can be selected for reading
without invoking unavailable code. The same Home selection projection drives
navigation and display. `home-shell-check-1.log` passes both typechecks,
architecture and seven client identity/draft/adoption checks. Actual DOM/focus,
first-frame and packaged Reset acceptance remain unverified at this source stage.

## Packaged blocked-acquisition witness

The maintained `runtime-readiness` desktop journey installs a real controlled
host-module Component in a private profile. Its start waits on the journey's
owned loopback HTTP supplier. Across restart and Reset, both the retained Home
and fresh Home remain editable while that supplier is still blocked. Reset
cancels the old acquisition, and late Home adoption retains the exact composer
DOM node and typed draft. No inference is dispatched.

The first actual rebuilt Windows artifact, `c567772a47d09e7c44782377836232e5cb53345a87b7d6444ccc5deb3964aedd`,
comes from source `c575e9e9`, capture `b28c4d3057aecfb5b7e3351ce542a0994daa1487a71bf38ce159282d511f35a1`.
Its `qualification-1-resume-1/experiment/trials/001` passes. In this one controlled
observation, restart through editable retained Home takes 3,663.902 ms and Reset
through editable fresh Home takes 1,742.757 ms. These are interactive boundaries,
not all-capabilities-ready timings or launch percentiles.

The original qualification retains 54 passes and a Node SIGSEGV in the assembly
readiness file. Unchanged captured-source resume passes the selected checks,
builds the actual desktop, then passes the blocked-acquisition journey. Its
next Reset presentation journey fails with `Unknown endpoint`; the aggregate
is not qualified. Earlier receipts remain intact. The resumed terminal attempt
is retained at `qualification-1-resume-1`; its original receipt paths reference
`/tmp/berry-qualification-BOhpoH`.

That failure exposed two distinct boundaries. Workspace resource observations
must leave the old generation during explicit Reset; their existing hook owns
abort and cleanup. They now disable while Reset is active, without toggling on
ordinary background reconnection. Separately, the evaluation must join the
specific Usage channel before asserting billing: an editable chat intentionally
does not certify every optional channel. The journey now checks for retired
service/schedule/notification observers returning 404, while its measured
interactive boundary remains the editable composer.

The running user artifact is independently delivered `58f28ab602d5f42331e7cfd403585bc07137b0b5e25a7b9c314de073f863e618`;
this task's candidate is not installed. A new build is required for the Workspace
correction. The global component contribution barrier before preparation binding
still remains: this journey proves responsive chat and cancellation, not ready
agent execution during a blocked unrelated Component start. That barrier,
action-specific input/configuration waits, workload profiling and final combined
delivery remain obligations of the active goal.

`qualification-3` qualifies the corrected stage from `14a6abbe`, capture
`af6282e3b824b777ed33f8a55df90bb0394c4fbd83ddcd7d8f4522a302af03ee`.
Both typechecks, architecture, 57 selected tests and all four actual Windows
journeys pass. Its rebuilt artifact is `0ffc2d9edd03c00633e21869fe5018dc221c66b2528222aecb6c94e5616bbfd4`.
The repeated controlled observation takes 4,058.022 ms through retained editable
Home and 1,870.704 ms through editable fresh Home after Reset; the corrected
Reset journey observes no retired service/schedule/notification 404 responses.
Feed reading, precision-wheel scrolling, pagination, streamed output, retained
restoration, entry layout and Gen UI lost-acknowledgement action delivery pass
their scoped cases. `packaged-stage-verified.json` records the original results.
The earlier attempt `qualification-2` stops at an evaluator type error before
packaging; the optional channel predicate is corrected in this qualified source.
These passes do not close the remaining component barrier or certify concurrent
later source changes. This artifact has not been installed.

## Accepted contracts before implementation availability

Bindings now owns separate exact Target descriptions and actual implementations.
Descriptions are transient indexes over accepted History, not another database
or permission store. An ambiguous historical name cannot select a version. Native
imports carry contracts and grants rather than host methods; restored loader
proposals return the original Target set separately from available implementations.
Installations verifies both that set and every supplied implementation against
the original immutable receipt. The `UnavailableTool` implementation is deleted.
Control admits a planned call against its contract, then waits for an exact owned
loading hold or refuses a missing new dispatch. Previously dispatched effects
remain unknown without original recovery evidence; access returning cannot rewrite
them. Current-name selection, grants and exact implementation checks stay distinct.

Restored binding can overlap a resource acquisition owned by the surrounding
attachment. It holds original preparation and execution Targets until that owner
settles, while each verified native preparation becomes usable independently.
The acquisition owner remains responsible for cancellation/join before final
capture; the promise does not create another resource lifetime. An exact ready
implementation bypasses any other holder immediately. Availability warnings now
derive from Bindings and its transient cache revision, rather than retaining an
independent stale warning string.

The native witness in `tests/installation-readiness.test.ts` restores the original
preparation with one real operation still absent, executes its ready branch,
records the delayed branch without dispatch, performs an independent State write,
then supplies the exact original implementation and observes one effect. Separate
controls cover changed/withdrawn identities, ambiguous names, lost acknowledgements,
retained unknown effects and access returning without reopening. Historical tests
now assert the retained installation contract and absence of a fake callable.

This removes the implementation-coupled refusal representation; it does not yet
wire incremental HostComponents publication or remove the overall component
collection barrier in openAssembly. Model/environment/document reconstruction,
specific action waits, CPU/native profiling and final combined delivery remain
required. The earlier packaged artifact does not contain this source stage.

`contracts-serial-1.log` passes all 95 selected checks on the final contract
implementation with an explicit Node `--test-concurrency=1` and compile cache.
Both typechecks and architecture pass in `contracts-check-4.log`; the three
focused final cohorts pass 23, 16 and 57 checks, respectively. The first parallel
cohort retains five historical assertions expecting refusal implementations and
one file-level Node SIGSEGV; the assertions now check the retained contracts and
absence of a callable. Serial success does not establish a native crash repair.
The initial check invocation also retains a WSL interop/service-start failure;
using the existing live system interop endpoint starts the same installed workload
owner without changing its mode or bypassing admission.

## Profiled CPU work and UTF-8 counting

The existing `scripts/reset-profile.ts` runs at `d8cdce62` in an owned Linux
profile with zero and 100 messages, controlled unused credentials and no inference.
It preserves the machine identity and exact preparations/selections through Reset.
CPU samples attribute 234.995 ms of initial opening to `utils/utf8.ts` and
682.511 ms to `machine/memory/json.ts`. The latter remains the larger measured
owner; this does not attribute the earlier Windows long task to an SDK import.

At `1a7aa9cd`, UTF-8 size counting uses indexed UTF-16 units without an encoded
buffer or per-character strings. All 20 UTF-8/document/chunk/storage checks pass,
including independent TextEncoder/Buffer oracles and malformed surrogate cases.
`utf8-benchmark-2.log` compares the two implementations in one process, alternating
order over identical inputs. Median costs per call are 5.902→1.346 ms for one
million ASCII characters, 8.211→2.046 ms for one million mixed UTF-16 units and
0.559→0.091 ms for the same retained diagnostic document. This is function-level
evidence only.

The second full profile does **not** improve: initial opening is 2,811→2,959 ms,
warm 0-message reopening 1,070→1,391 ms and 100-message reopening 1,034→1,330 ms.
Its physical reads also differ (711→744), and profiler work is present. These
observations do not establish an end-to-end benefit or the cause of the regression.
Both original profiles and `utf8-profile-comparison.json` remain evidence; final
identical-workload Windows acceptance is still required. The benchmark's first
attempt retains a wrong generated-file-path failure before executing comparisons.

After importing the development-timing owner from main, `development-time-contracts/`
records the current coding session's timeline. Its whole-session active wall time
is 88,027.719 s, measured union 39,404.717 s and unattributed 48,623.002 s; command,
tool and compaction lanes overlap and cannot be added. Those whole-session values
are neither this loading goal's elapsed time nor evidence of model inference.
See `evals/DEVELOPMENT_TIME.md` for coverage and native OTel limits.
The report has 44.76% measured coverage, three uncertain turns and one malformed
record. No native model-transport segment is associated with this session;
36 unassociated segments are retained separately. Unattributed time cannot be
assigned to inference, reasoning or another cause from this report.

The current installed manifest now identifies independently delivered
`4504492359491758dce0f73d8d331a24195ae66dd8674dbbd65e3a3e352742bf`.
Its ACP delivery includes later completed fixes; a future readiness delivery must
preserve that lineage. The contract and UTF-8 source stages are not yet packaged
or installed by this task, and no final-app readiness claim is made.

The first combined source with main's activation-refusal and development-timing
repairs passes both typechecks, architecture and 91 selected lifecycle,
account/agent/UI and installation checks (`contracts-merged-check-1.log`).
CPU caller analysis attributes the largest JSON sample groups to document-page
publication (127.693 ms), hashing (90.245 ms), packed-memory admission (82.439 ms)
and bundle writing (55.179 ms). `contracts-profile/machine-AxTUSf/json-callers.json`
retains that attribution; it is a sampling observation, not proof that validation
may be removed at an external boundary.

The subsequent combined source at `1fd9a3b0` includes main's native macOS,
shared JavaScript pool and ACP contract/feed repairs. Both typechecks, the
598-file architecture check and 29 selected pool, preparation and attachment
lifetime checks pass (`contracts-merged-check-2.log`). Main's later qualification
reporter change is imported separately; it changes no runtime input. These
source results still do not qualify a rebuilt or installed desktop. The actual
HostComponents/openAssembly activation barrier remains required implementation
work, along with final identical-workload Windows profiling and delivery.

## Existing-instance input and optional observation

HTTP no longer joins overall host initialization for existing-instance input or
explicit resume. Agents joins only that instance's applied preparation and its
selected access preparation, outside History admission. Current settings and
Control independently recheck selection and grants afterward. An original input
receipt reaches Control before any preparation or settings work; exact content
and provenance remain checked there. Its original receipt survives an unavailable
preparation, selection removal and an expired proposed replacement allowance.
Genuinely new input retains its original deadline and caller cancellation.

The HTTP witness recovers a retained input without a write, refuses changed bytes
with 409, accepts input to an independent ready chat, keeps the writer available
during another input's wait and releases only that caller on cancellation. A
selection-removal control refuses new input after loading and preserves the old
receipt. These paths do not load a missing implementation or grant a Tool.

Native audio publishes its unchanged callable contracts before endpoint discovery.
The supplier schedules its original bounded observation in the background and
joins it on close; explicit discovery shares the same in-flight scan. Ordinary
inventory getters remain inert, and an empty unobserved list proves no absence.
Capture fixtures now explicitly discover before using a Device reference.
The blocked-helper witness observes publication before discovery, one shared
observation and terminated acquisition before close returns, with no late Device.

`instance-audio-readiness-check-3.log` passes 31 selected input, permission-boundary
and native capture/recording checks. Both typechecks and architecture pass.
`instance-audio-readiness-check-2.log` passes 36 composition, server and restored
read/Reset checks. The earlier cohort retains six failures in one capture fixture
that assumed activation had already scanned devices; it is corrected and passes
in the final cohort. Original input-fixture failures (409 versus 400, null versus
undefined and the receipt projection's content hash) remain in the first three
input logs. They are not product regressions or evidence of a clean full suite.

## Demand-loaded trusted component modules

HostComponents no longer imports every selected host-code module before opening
foundational read access. Construction acquires only the selected module and its
declared dependency closure, with the attachment retaining the original import
operation and failure. Its module owners are captured before ComponentScope;
reverse release closes concrete components before removing their program files.
Secret stores and their actual dependencies retain the necessary earlier path.

The actual trusted-module witness blocks top-level module initialization, observes
the foundational UI channel first, then completes import and verifies that the
component can still access its program during close. Its directory is removed
only afterward. `module-readiness-check-2.log` passes both typechecks, the 598-file
architecture check and 21 module, recovery, capability and attachment/read/Reset
checks. The first attempt retains a missed live-construction argument type error;
all construction sites now use the same attachment owner.

This does not make arbitrary in-process JavaScript imports forcibly cancellable:
the original controlled top-level-await test explicitly releases its gate before
joined cleanup. Independent contribution admission/native preparation wiring,
model/environment/document readiness, the remaining global configuration waits,
CPU contention and final packaged Windows profiling/delivery remain required.
No production Reset, grant/source mutation, inference or desktop replacement was
performed by this source stage; no complete loading or latency claim is made.

Owned implementation `27cbf697`, combined with main at `cd96fc48`, passes both
typechecks, the 599-file architecture check and 20 selected JavaScript pool,
instance-readiness and module checks, with one platform skip
(`instance-module-merged-check-1.log`). The later independently delivered Windows
manifest is now `sha256:fcbe7eeeb8ee7d3aa4fb797829e20e15f9e45cc306498cc726ed68d5c3d48e80`;
its actual manifest bytes were re-read without scanning the installation. Its ACP
capture is `0e1ba9a2cdf17a5ba30e9ac07151cd045edee56585cf5b5d49a7fb8b89d95e7b`.
Future readiness delivery must preserve that newer combined application. None of
this turn's source changes is represented by an artifact built/installed by this
task, and the same Windows completion gates remain open.

## Declared contribution ownership and independent admission

All 33 shipped component manifests now declare possible channel, driver,
provider, model and environment names in `component.contributes`. This follows
the declarative contribution mechanism documented by
[VS Code](https://code.visualstudio.com/api/references/contribution-points),
adapted to Berry's existing Component/ComponentScope ownership. It is a design
transfer, not a VS Code compatibility or isolation claim. `components/contracts.ts`
owns the plain declaration; `components/descriptor.ts` owns its validation and
bounded namespace matching. No new registry, readiness record or database exists.

The metadata remains separate from the accepted descriptor. Guarded observations
before and after the change verify all 33 descriptor hashes remain identical;
every shipped source has a declaration. `contribution-descriptors-before.json`
and `contribution-descriptors-after.json` retain that evidence. Descriptions,
configuration, declared callable IDs, revisions and existing Target inputs are
unchanged. Reading contributions imports no implementation or supplier code.

HostComponents derives admission ordering from actual dependencies and possible
name overlap. Exact IDs, configured connection scopes and model namespaces share
the binding namespace. Each role's transient frontier retains the latest promise
per declared name/prefix; dense conflicts form chains rather than stored pairs
of every predecessor. Source declarations are captured before asynchronous
construction and actual supplied roles are checked before name reservation.
An independent contribution can admit while an earlier peer is blocked. Its
consumer still waits for its supplier's accepted contribution. A possible name
collision preserves original deterministic ordering; failure of the first
claimant permits the next valid one without another Tool effect. Configured
connection scopes participate in the same exact-name frontier.

The source witnesses cover independent admission, actual dependency ordering,
both successful and failed first-owner collisions, model-name versus callable
name overlap, channel namespaces and mutation of a captured declaration. An
undeclared channel refuses and closes its provisional scope without publishing.
`contribution-admission-check-3.log` passes both typechecks, the 599-file
architecture check and 35 selected checks. The subsequent fixture/source cohort
passes 19 module, provider, capability and read/Reset checks in
`contribution-admission-check-5.log`; prefix/manifest witnesses pass 17 checks in
`contribution-admission-check-6.log`. Original failures remain: the first attempt
put a type/helper outside the permitted root boundary, corrected by using the
existing contract/descriptor owners; check 4 used a nonexistent test path and
was refused before checks. Check 7 likewise refused an incorrect test path;
the corrected final capability/delegation cohort passes both typechecks,
architecture and 11 checks in `contribution-admission-check-8.log`.
No architecture waiver or new dependency is added.

Extensions lacking declarations still use their original ordered admission;
their migration/removal remains required. Component construction, incremental
binding/model publication into openAssembly and exact native preparation are
also incomplete: these checks establish contribution admission, not a ready
agent dispatch while an unrelated real component is blocked. Final resource
readiness, CPU/native profiling, packaged Windows journeys and delivery remain
open. No production data, grants, inference or installed desktop was changed by
this source stage.

Owned implementation `9a005ec5`, combined with main's pooled-host/Fleet and session
settings work at `fd93b7d0`, passes both typechecks, the 603-file architecture
check and 28 acquisition, early read/Reset, host-channel ownership and pooled-host
checks (`contribution-merged-check-1.log`). The original 33 descriptor hashes
remain the preservation baseline. This is source qualification; no desktop
artifact was built or installed by this stage.

Main advanced during integration preflight; the ancestry guard refused before
mutation. The new WebRTC/macOS source is retained in combined `50246937`, which
passes both typechecks, architecture and 16 native-selection, signed-identity
and contribution checks (`contribution-merged-check-2.log`). This is controlled
Linux source evidence, not a physical macOS build or final Windows delivery.

## Actual assembly publication and independent conversation execution

HostComponents now publishes each admitted contribution to openAssembly through
the original machine attachment. Foundational bindings publish first; later
actual Tools, channels, providers, environment and models enter the same owner.
Publication failures escape provisional supplier admission: a failure cannot
leave published capabilities while reporting that their supplier never admitted.
Live addition retains its existing separate supported-family restrictions.

ModelCatalog supplies actual resources atomically and rejects duplicate IDs or
invalid preferences before changing its inventory. Previously selected bindings
retain their original resource and operations. Model preparation restores the
captured connection even when another matching connection becomes preferred;
it neither substitutes a model nor changes an accepted Target or capture.
Accounting remains the existing Usage owner, and optional audio preparation
resolves the actual attachment owner when used.

The original preparation loader observes admitted implementations without
holding History's writer. A missing exact restoration dependency waits for
another publication only while acquisition remains pending, with the original
preparation cancellation signal. Final absence retains the existing unavailable
result. These are construction retries, not external-operation retries. New
preparation continues to read current authority and use actual resources.

The actual openAssembly/HTTP witness restores a selected OpenRouter conversation
with its original instance and grants. A second selected component stays blocked
in start. The ready conversation accepts one message and produces one controlled
model answer while the assembly still reports initializing and the unrelated
component remains pending. Releasing that component adds no model request and
preserves the original instance. The controlled fetch performs no external call.
Existing read, close and Reset witnesses retain 100 original messages, cancel
acquisition and capture setup under the same sole History owner.

`staged-publication-check-3.log` passes 34 checks, both typechecks and the 603-file
architecture check. The catalog/account/model/session/partial-agent cohort passes
97 checks in check 4. Check 5 passes 57 checks, both typechecks and architecture,
including the preferred-alternative original-connection witness and attachment
lifetime tests. Original check 1's TypeScript shadowing error and check 2's
duplicated account-provider refusal remain in evidence; the shared account
provider now enters its original contribution path exactly once.

Configured host entry validation now distinguishes pending absence from the
final requirement for a real Step. Partial publication never creates a placeholder
Target. The bounded witness opens the original 100-message History before that
Step is supplied and runs the actual configured Step after acquisition.
Check 6 refused a fixture's optional input type before executing tests; its
correction normalizes absent input to null. Check 7 passes 32 assembly/readiness
checks, both typechecks and architecture, including that pending Step and the
original invalid-entry controls.

This proves controlled Linux source behavior. Callback snapshots and restoration
retries still need CPU profiling; component construction, Services drivers,
undeclared extensions and global configuration waits retain work. Tool catalog
readiness needs its own operation-specific witness. No final cold/Reset latency,
packaged Windows, production model quality, installed or running readiness claim
is made by this stage. Current source has not yet been rebuilt or installed.

Combined source `29f837d1` retains main's History retrieval, consumer presentation,
ACP and pooled-host changes. Its final affected cohort passes 74 checks, both
typechecks and the 614-file architecture check in
`staged-publication-merged-check-1.log`. The later main change `2170cb7f` only edits
the independent live History journey's Usage observation and is also retained;
it does not change these checked implementation inputs. This qualification does
not include that paid journey or repeat unchanged checks.

## Dependency construction without a global implementation barrier

HostComponents no longer constructs every optional selected implementation in a
serial loop before admission. Its existing attachment derives dependency and
name-conflict ordering from captured metadata while implementation promises run
independently. One transient construction promise per installed identity joins
all consumers and preserves the original refusal. Constructors receive actual
supplier objects; they never receive a substitute or a promise-shaped Component.
Each validated object enters the existing ComponentScope before publication.
Secret-store bootstrap still precedes credential import, using its actual
dependency closure. Live additions join all their construction results before
batch withdrawal. No database, global supervisor or resource registry is added.

The source witnesses block a real ComponentSource.load while peers and two
consumers admit. They verify one shared supplier import/construction, original
failure visibility, reverse dependency cleanup and deterministic first-owner
name collisions across both delayed import and delayed start. The actual HTTP
assembly witness now restores and answers through a ready model with an unrelated
implementation import still blocked, as well as with an unrelated start blocked.
Closing owns the original import until it settles and rejects late construction;
an in-process import is not claimed to be forcibly cancellable.

Check 1 passes 37 original affected checks and static checks. Check 2 passes 31
acquisition, attachment, original module and assembly checks with both static
typechecks and architecture. The live conversation fixture previously called
run before reopening and consequently waited for its ten-second allowance to
expire. It now preserves the newly opened live instance without running it to a
terminal deadline; its original identity, input, answer and single model request
remain checked. That correction is test setup, not a desktop performance result.

Check 3 passes 24 checks but records native Node SIGSEGVs in two test files;
the aggregate is failed. Unchanged affected files pass all nine checks separately
in check 4. No native-stability repair is claimed. Check 5 refused a fixture's
inferred void return during typechecking; its throwing start now explicitly
returns never. Check 6 retains an overbroad fixture assertion delaying cleanup
of an independent component. Only dependency borrowers impose cleanup ordering;
the witness instead checks joined release, one cleanup and no late construction.
Check 7 passes all 25 acquisition/attachment/rejection witnesses, both typechecks
and the 614-file architecture check.

The same Services/Hosting aggregate, Tool-catalog dependencies, older undeclared
extension path, CPU/event-loop profiling and actual final Windows build/delivery
gates remain open. This stage is source progress; no installed app or final
latency claim follows from controlled Linux checks.

The private Linux profile at `739950ef` completes initial opening and full
0/100-message Reset with the same machine identity, advanced generation and exact
preparations/selections. No inference runs. The recorded operation boundaries
are initial open 3,248 ms, 0-message reopen 1,252 ms, 100-message reopen 1,184 ms,
with summed Reset stages 1,711/1,628 ms. Profiler output/serialization overhead
is recorded separately; these are single instrumented Linux observations, not
Windows latency, percentiles or a comparative causal improvement claim.

The longest sampled event-loop delay is 646 ms, so independent dependencies do
not finish the responsiveness objective. Canonical JSON validation/ownership
(`machine/memory/json.ts`) accounts for about 795 ms of initial-open self samples
and 368/365 ms of the two reopen profiles. UTF-8 counting samples add 404/100/97 ms.
Addressing, document packing, page validation and reconstruction are the main
JSON callers. The new contribution callback is not established as the dominant
cost. Continue at those measured owners, avoiding another unbounded content cache
or weakening canonical validation. CPU samples include profiler/native overhead
and do not sum to an independently measured user-visible critical path.
`construction-profile/verified.json`, its report and analysis retain the original
profile evidence. The required development-time report was inspected before
profiling; its unattributed time is not relabeled as model or application latency.

Combined `4bf61255` preserves main's native signing/smoke and guarded check
preparation changes. Both typechecks, the 614-file architecture check and 40
affected assembly, acquisition, component and pooled-host checks pass in
`component-construction-merged-check-1.log`. This is a scoped passing cohort;
the earlier aggregate's two native SIGSEGVs remain recorded failures. No desktop
distribution is built or installed by this construction stage.

## Canonical preparation shared by packing and bounded caches

Owned source `a7c147f0` replaces repeated logical-value encoding across preparation,
document packing and cache admission with one transient EncodedValue at the
existing value owner. It captures deeply immutable JSON, the unchanged SHA-256
address and canonical UTF-8 size. It retains no encoded payload string or global
encoding cache. The old unused preparation encoding array and separate size
array are removed. Existing ValueCache derives its key from the preparation and
keeps the same byte/entry limits; it cannot accept raw caller size claims.
Foreign pages still require canonical parsing and address verification. History
still checks original logical addresses and sizes; append still precedes
publication. No storage format, schema, preparation ID or durable acknowledgment
law changes. The portable guest JSON factory remains independent of host hashing.

Check 3 passes 28 codec, cache and bundle witnesses, both typechecks and the
614-file architecture check. Checks 1/2 retain unused-import and stale incremental
TypeScript diagnostics. A full compiler run passes without changing the unrelated
fixture; removing only the failed task-local build-info file lets the canonical
incremental command pass too. No diagnostic waiver or fixture annotation hides
that difference. Check 4 passes 29 storage/document/Reset/repack/cancellation
witnesses with one platform skip. Check 5 passes 66 checks but retains two native
Node SIGSEGVs; that aggregate remains failed. The unchanged affected files pass
all thirteen checks separately in check 6. No native-stability claim is added.

The independent preserved-source witness runs public Memory/History/archive
operations against archived `2649e3aa` and the candidate. Nine logical inputs
cover Unicode, lone surrogates, escaped text, numeric keys, business prototype
names, a large key, a long sequence and exact content references. All logical
IDs, physical descriptors, journal rows, content bundle and exported History are
byte exact, including 6,328 physical pages and eleven unique values. The original
observer attempt used the wrong Store.read record shape and remains a failure;
the corrected comparison and candidate input hashes are recorded in
`encoded-value-preservation/verified.json`. No production profile is used.

The repeated private Linux profile preserves machine identity, selections and
preparations across 0/100-message Reset without inference. It observes initial
open 3,557 ms, reopen 1,227/1,184 ms and summed Reset stages 1,753/1,633 ms.
The maximum event-loop delay is 782 ms. This does not establish a total launch
or responsiveness improvement over the preceding observation. Canonical work
reuse is proven mechanically, while the dominant remaining loading/CPU paths
still require refactoring. The original negative timing remains evidence.
The current development-time report was inspected before this profiling run.

The maintained runtime-readiness-delivery suite qualifies the combined sources
and actual Windows restart/Reset/feed/Gen UI journeys. Qualification 4 captures
`031d39bb` at `0b8cb8ba`, passes its source checks and builds actual desktop
`78187b2a` in 39.8 seconds. Packaged readiness and Reset journeys pass. The feed
journey fails when an upward paging gesture returns to the tail despite receiving
older History pages; Gen UI was not attempted after that failure. An unchanged
artifact diagnostic attempt then times out during precision-wheel traversal;
its original deadline and finalization errors remain recorded. No installation,
running-artifact readiness or complete foundation claim follows yet. The complete
loading objective, Services/Tool-catalog dependencies, in-process module
cancellation, remaining CPU work and final delivery remain open.

## Metadata-only configuration projection and cancellable feed following

The configuration resource previously exported and imported the complete retained
assembly closure to read metadata. It now reads the captured declaration and
its referenced model policy directly through Machine.value. The existing assembly
definition validator and model-policy reader remain shared with bundle admission;
no second configuration store, cache or permissive parsing path is introduced.
Configuration review validates that same metadata and retains a new source while
preserving the original declaration and application references. A real Machine
witness includes a multi-megabyte unselected implementation and refuses any call
to export while both reading and reviewing models. The four configuration/Reset
files plus conversation state pass all 28 checks, both typechecks and architecture.
The original test fixture's incomplete Clock annotation is retained as a failed
check; it is replaced with the real SystemClock.

The feed previously combined followOutput, autoscrollToBottom and its own queued
height correction. Inspection of the installed Virtuoso follow implementation
shows delayed subscriptions capturing earlier follow intent. The candidate disables
that independent follow policy and schedules insertion, size and composer follow
through one cancellable animation frame that checks current intent before moving.
An upward gesture cancels that frame; a late Latest response rechecks intent too.
Qualification 5 validates this correction in the rebuilt packaged journey.
The precision-wheel witness reads its visible marker from the current tree so a
lost marker fails immediately instead of waiting indefinitely for it to reappear;
paging failures now retain the already captured painted frames.

The maintained private comparison `evals/fixtures/configuration-projection.mjs`
compares qualification 4 with the candidate on the exact same retained source and
complete output hashes. Six baseline reads take 19.09–24.66 ms and perform six
archive exports; six candidate reads take 0.066–0.721 ms and perform none. This
isolates settings projection, not complete launch or Reset latency. The original
stdin-only invocation did not reach the guarded worker and produced no measurements;
the maintained file invocation and its original output are retained in
`configuration-projection-comparison-2.jsonl`.

Final combined runtime/UI source `df7c918a`, frozen capture `fda0b9d5`, passes both
typechecks, architecture and all 126 selected tests in qualification 5. Actual
Windows desktop `631c0b5c8b2f7244f1249b88b9eed2eb0931ee0193b63097ef369841f46bce54`
is rebuilt in 34.8 seconds. All four packaged readiness, Reset, conversation-feed
and Gen UI action journeys pass. The earlier failed/timed-out cohorts remain
failures. This is scoped qualification; full foundation performance and delivery
remain separate open obligations. The subsequent benchmark script and this
evidence text change no packaged inputs.

## Actual delivery refusal and retained predecessor recovery

Source through `c439567b` is integrated and pushed to main with all sixteen
observed concurrent files and the exact peer index preserved. Qualification 5's
four private packaged journeys pass; that does not establish compatibility with
the user's accepted preparations. Canonical installation of `631c0b5c` passes
catalog and read-only History/component review and launches the real profile,
but post-launch resource comparison finds a regression: eight public Tool version
hashes change although their displayed definitions are identical. FFmpeg and
Gemini-media hash their own component.ts source; moving declarative metadata
changes those execution identities. machine.service.replace changes too. Existing
Assistant/Builder report newly unavailable resources and Video Studio refuses
its captured ffmpeg.probe. No aliases or implicit preparation migrations repair
that difference, and no claim of production readiness follows.

Canonical recovery reinstalls the exact original `a7845cdffe6e8536f7761adc1d29a7343ed57b0b5929995746484a6788973f61`
artifact and verifies its running desktop 34588/runtime 3356. All original 255
Targets are byte exact again. Five agents and four original instances are
available, all 23 preparations and five selections remain, and credential custody,
configuration selection and exact Usage are unchanged. Generation 28999 is
unchanged; all 2,643 original commits and 3,738 original value references remain.
The candidate added only one commit/three values: final revision 31643. No Reset,
paid inference, agent source/grant selection or History rollback is performed.
The user's application therefore runs the recovered predecessor, not the newly
qualified source. The full foundation/loading task and final successful combined
delivery remain unfinished.

`evals/fixtures/desktop-preservation.mjs` retains native read-only before/after
evidence through the live runtime's authenticated export and GET owners. It
validates exported History in private MemoryStore, compares original commits,
value membership, selections, custody hashes and current agent/instance
availability. It never opens the live SQLite file or initiates work. The initial
native worktree API import fails dependency resolution; the next direct database
observation is correctly refused by the existing writer fence. Both failures
remain evidence. The corrected shared-owner observation passes, and the fixture
now fails explicitly on newly lost agent/instance availability. Actual delivery,
regression and recovery are retained in `delivery-before.json`, `delivery-after.json`,
`delivery-recovered.json` and their canonical installer/native process logs.

## Independent service restoration and operation ordering

The next source stage removes the global driver-IO queue in Services. `open`
validates and loads the original bounded intent records, then schedules each
restoration independently. Operations on one service join its existing promise;
replacement joins both exact service IDs. State writes alone remain globally
serialized, with fresh capacity checks before an external start. Eight active
intents, 64 records and 64 queued operations remain bounded. No new persistent
state or parallel restart owner is introduced. A failed acknowledgement stops
subsequent writes/dispatch while shutdown still releases physical resources.

Read/record/endpoint/IO consumers join only their exact service. A cancelled
endpoint or IO wait returns without cancelling the shared original recovery.
Listing exposes retained intent without joining pending drivers and does not
launch another inspection alongside an existing acquisition. Closing withdraws
the owner before joining all admitted operations, then releases acquired handles
once. Component authority is checked again before dispatch after asynchronous
validation. Bad reconstructed drivers fail locally without substituting another
implementation or stopping independent services.

The original counterexample in `service-readiness-before.log` fails: a held
restore blocks an independent record, list and new start. The corrected owner
passes 77 checks across ten service/hosting/IO files, including a real authenticated
HTTP resource read while a retained driver remains held. Independent quota races,
lost/refused writes, exact replacement, concurrent shutdown and waiter cancellation
are covered. Seven additional MCP, realtime audio, attachment, Reset and assembly
consumer files pass 55 checks. All original failed cohorts remain evidence.
Those source checks do not establish full Windows launch/Reset latency or a new
desktop delivery.

Incremental TypeScript again exposes the existing video-processing fixture's
inferred child/output cycle; a full compiler run passes. The fixture now names
the canonical ProcessHandle and ProcessObservation types explicitly, retaining
all runtime assertions. Changed incremental checks pass without suppressions or
continued cache deletion. Earlier diagnostics and the rejected cache-removal
command remain in the tool/check evidence. Service-owned-request tests now join
the requested service before asserting restoration. Injected storage-failure
tests explicitly inspect the expected cleanup failure and still release their
computer, evaluator and workspace in finally blocks; other teardown failures
remain errors.

Hosting construction still follows aggregate component admission, and Native's
tool selection still awaits all granted suppliers. Those remaining dependencies,
the measured loading/CPU path, accepted-preparation compatibility and final
combined desktop qualification/delivery remain open in the full objective.
