# Berry serverless foundation audit

Date: 2026-10-14. Initial source baseline: `c439567b`.
Status: initial whole-platform coverage ledger; semantic audit and refactor open.

The [research](SERVERLESS_FOUNDATION_RESEARCH_2026_10_14.md) selects durable
logical machines with demand activation and shared trusted execution as the
candidate architecture. This ledger tests that candidate against the existing
platform rather than declaring existing names or all resident state obsolete.

## Evidence and scope

The initial inventory contains 3,301 tracked regular files, including protected
reference material. Its SHA-256 manifest is
`artifacts/serverless-foundation-2026-10-14/inventory.json` in the primary checkout.
Inventory means located and fingerprinted, not semantically audited. The initial
residency search found 139 source lines mentioning workers, process environment,
timers or related lifetime mechanisms; these are candidates, not 139 defects.

The fresh isolated witness in `residency-witness-1.json` and its retained script
uses actual Node 24.21.0 and FileStore. Four empty stores increase the process
thread count from 11 to 15, one per store; closing them returns it to 11. A
Workspace constructed twice at one path has the same version; an equal explicit
scope at another path produces a different version. These establish specific
allocation and identity behavior, not production capacity or latency.

The relevant source roots are `machine`, `components`, `adapters`, `native`,
`composition`, `server`, `clients`, `bundles`, `assemblies`, `utils`, `deploy`,
`.github`, `scripts`, `evals`, `tests`, `bench`, `examples` and `vendor`.
`berry/` is protected reference material; its files are classified separately.
`cloud` is a separate repository at the recorded gitlink, not part of the kernel.
Its incomplete pooled-host draft is retained separately and is not a qualified
implementation of this design. Generated dependencies, package archives and
historical artifacts are not rewritten by a source audit.

Concurrent client, History, delivery and website work remains outside this task's
ownership. Source inspection here does not certify the installed desktop or the
remote Cloud release. No production state, credentials or paid request changed.

## Confirmed constraints and correction owners

These findings distinguish a current constraint from a violation of the previous
single-process deployment contract. A path can have been correct for that
deployment and still require replacement for demand activation.

| ID | Current source and trigger | Observation and consequence | Correction and acceptance |
| --- | --- | --- | --- |
| S01 | `composition/host.ts`, `run-host.ts`, `host-pool.ts`; open several logical machines | Each Host constructs a Server; runHost listens before reporting readable. Sharing a process still retains per-activation listeners. | Separate the request handler from socket ownership; one shared listener resolves authenticated logical machines. Preserve ordinary local use through the same handler, and test cross-machine refusal and concurrent wake. |
| S02 | `adapters/stores/file.ts`, `worker.ts`; open several FileStores | Every store creates a Worker, including otherwise idle machines. The four-store physical witness confirms linear thread growth. | One explicit storage pool owns physical workers and independently closeable store handles. Preserve machine ordering, exclusive files, durable acknowledgement, fair queueing and uncertainty on lost worker. No alternate private storage protocol. |
| S03 | `machine/history/history.ts` `#open`, `#commits`, `#index`, `#blocks`; reopen long History | Opening reads every stored record; metadata indexes and commits remain resident. Bounded value caches do not bound these indexes. | Establish measured History-size sensitivity; implement an authenticated derived checkpoint/index and demand reads through the existing Store/History owner if needed. Test suffix recovery, corrupt/missing derived state and exact old content. |
| S04 | `machine/schedules.ts:run`; evict the only Host before the next due occurrence | Wake currently depends on a live Clock wait. Retained schedule intent alone does not cause an inactive process to receive work. | Add host wake delivery backed by a reconstructible projection of Schedules intent. Preserve occurrence identity and revalidate due state. Drop/duplicate/reorder wake signals and prove exactly one admitted occurrence. |
| S05 | `machine/control/control.ts:quiesce`; attempt unload during a dispatched Tool | In-flight, computing and unresolved effects correctly refuse quiescence. A pending HTTP Promise cannot be serialized as a continuation. | Keep that refusal until an operation supplies a qualified durable receipt and independent observation owner. Test lost result without resubmission. Do not weaken quiesce to make idle metrics look better. |
| S06 | `composition/host-pool.ts`; leave an unused Host open | Ownership ends only on explicit close; no demand cache or idle eviction exists. | Use existing atomic quiescence and positive release before removal; wake must converge on one owner. Race new input with eviction and test cancellation of opening. |
| S07 | `components/computer/resource.ts`, `components/sandbox/resource.ts`; run arbitrary native work | Computer depends on local process/workspace facilities and a concrete local Docker sandbox. Kernel pooling does not isolate native effects. | Introduce the demonstrated local/isolated execution variation at the existing ProcessResource and Services contracts; preserve exact route and incarnation. Qualify filesystem, process, network, credentials and neighbor isolation. |
| S08 | `adapters/workspace/workspace.ts`; move an explicit workspace scope to another root path | The absolute root remains part of version identity. The physical witness confirms that relocation changes it even when the explicit scope is equal. | Define portable workspace access separately from a native mount location, retaining actual path/containment checks. A migration must review dependent exact bindings rather than alias the old Target. |
| S09 | `components/mcp/component.ts`; activate a configured MCP integration | HTTP connections open during component start and stdio connections during channel opening; discovery/readiness is tied to resident IO. | Audit retained catalog versus live access. Reconnect through the original Services/connection owner, with explicit readiness and authority. Preserve existing nested Tool and exact-schema repairs. |
| S10 | `components/browser/resource.ts`; use local browser access | Browser resources own persistent contexts and live protocol state. Closing an activation may close this use. | Make cold acquisition explicit and preserve sessions only where the backend has a real handle/recovery contract. Share immutable software, never implicitly merge user contexts. |
| S11 | `composition/run-host.ts`, `components.ts`, `assembly.ts`; supply a shared storage backend | Lower-level compose/openAssembly accept Store, while runHost selects a state path. Physical storage selection is not yet shared by the host pool. | Inject the storage collaborator at host construction without moving it into component configuration or adding a second assembly path. Reopen must obtain a fresh store use after positive release. |
| S12 | `server/channel.ts`, `machine/ports/subscriptions.ts`; retain a connection while unloading | HostChannel observations and in-memory notifications are transient; accepted Port state is separate. A socket is not a durable mailbox. | Shared transport resumes from original accepted cursors and explicit gap handling. Disconnect must not create a new conversation, repeat input or discard a draft. |
| S13 | `machine/services.ts`, `composition/hosting.ts`; stop or replace the kernel while a service exists | Services already owns intent and driver incarnation. A new serverless supervisor could duplicate that authority. | Keep this owner; qualify the host-independent driver handle and wake/reconnect behavior. Preserve uncertainty and the recent boot/incarnation recovery fixes. |

S01–S13 are source-confirmed constraints; only the two behaviors described in the
isolated witness have new physical evidence. No claim that all these areas are
already repaired or unsafe in the current supported profile is made.

## Whole-platform coverage ledger

`I` means selected source inspection, `W` the new bounded physical witness,
`D` governing document review, and `U` semantic review still required. Historical
tests are useful candidates but are not marked as rerun acceptance here.

| Platform area | Concrete owners and initial evidence | Status and remaining work |
| --- | --- | --- |
| Machine foundation | `machine/machine.ts`, `composition/compose.ts`, Structure, Manifesto | I/D: preserve ordinary machine mechanisms; audit every injected facility and lifecycle edge. |
| Control/Tools | `machine/control/control.ts`, `bindings.ts`; quiesce/dispatch/restore paths | I: preserve original Targets and commit-before-dispatch. Whole transition/retry/cancellation matrix U. |
| History/Store | `machine/history/history.ts`, `store.ts`, `adapters/stores/*` | I/W: S02/S03/S11. Pool and checkpoint failure qualification open. |
| Named State | `machine/history/state.ts`, `machine/state.ts` | U: confirm CAS/read-set semantics across eviction and writer replacement. |
| Content/Memory | `machine/memory/*`, `content.ts`, `content-resources.ts` | D/U: preserve current packed pages and content identity; measure metadata and demand reads. |
| Packages/manifests/build | `composition/build.ts`, `manifest.ts`, `package.ts`, package descriptors | D/U: retain bounded immutable capture; audit shared compilation/cache and exact release resolution. |
| Software preparation | `machine/installations.ts`, `native/load.ts`, `composition/assembly.ts` | I/D: retained declaration selected before Control capacity; remaining accepted preparation reconstruction U. |
| Component configuration | `machine/components.ts`, `composition/components.ts`, `machine-config.ts` | I/D: supplied access distinct from selected installation. Demand activation and removed defaults U. |
| Component activation | `machine/component.ts`, component start/close and Host attachment | I/D: inspect dependency order, open cancellation, shared borrowing and uncertain release. |
| Resources/catalogs | `machine/resource.ts`, `composition/components.ts`, component owners | I/D: preserve one supplier owner; audit cached catalog freshness versus actual acquisition. |
| Devices | `machine/device.ts`, `components/audio/*`, `webrtc/*` | D/U: streams pin actual uses; withdrawal and late client permissions need eviction scenarios. |
| Models | `machine/models/*`, `components/openrouter/*`, other providers | I/D: provider IO retains exact operation scope. All provider continuation/close paths U. |
| Context/language | `machine/context/*`, `native/*`, `composition/context.ts` | D/U: exact retained input, no process-local-only continuation, no model policy in Control. |
| Compositions/agents/apps | `bundles`, `assemblies`, `native/compose.ts` | D/U: ordinary behavior must survive activation boundaries; audit timers and file assumptions in every packaged application. |
| Model allowance/accounting | `machine/usage.ts`, `composition/usage.ts`, `model-admission` owners | D/U: original reservation, settlement and uncertain provider costs across shutdown. |
| Credentials/custody | `machine/secrets.ts`, `adapters/secrets`, `composition/key-protection.ts` | D/U: local key protection versus hosted custody, no credential copies in checkpoints or shared caches. |
| Browser/workspace/sandbox | `components/browser`, `computer`, `sandbox`, `adapters/workspace` | I/W: S07/S08/S10. Full native isolation and migration qualification U. |
| Processes/services/schedules | `machine/services.ts`, `schedules.ts`, `composition/hosting.ts`, `service-connections.ts` | I/D: S04/S13; external wake and independently retained handles open. |
| Ports/messages | `machine/ports`, `composition/communication.ts`, `recipient.ts` | I/D: transient notifications distinct from retained delivery; drop/duplicate/cursor trials open. |
| Streams/media | `machine/realtime-audio.ts`, `components/gemini-live`, `openai-realtime`, `webrtc` | D/U: bounded buffers and actual active IO must survive or refuse unload truthfully. |
| Mail/search/external data | `components/mail`, `web`, `machine/mail.ts`, `search.ts` | D/U: ingress and delayed receipt delivery to sleeping machines; another session owns mail implementation. |
| Server/HostChannel | `server/http.ts`, `channel.ts`, `composition/host.ts` | I: S01/S12. Shared request handling and connection lifetime still open. |
| Presentation/UI | `machine/ui`, `server/presentation.ts`, `composition/ui-*` | D/U: retain original action authority through unload/update; read-only replay cannot dispatch. |
| Shared client/platform shell | `clients/app/src/client.ts`, shared protocol, platform shells | I/D: current input identity/reconnect checks must remain. Every platform's activation/status UX U. |
| Update/runtime delivery | `machine/updates.ts`, `composition/runtime-*`, build/install scripts | D/U: exact retained compatibility and writer handoff; new final packaged and remote acceptance required. |
| Reset/account affinity | `composition/reset.ts`, `checkpoint.ts`, `cloud-account.ts` | I/D: reset differs from eviction; account, custody, configuration and machine generation preservation U. |
| Cloud/fleet/commercial | `cloud` separate repository; public cloud-client package | U: pooled draft unqualified; audit leases/fencing, ingress, account gateway and billing independently. |
| Machine networking/external harness | `components/acp`, `mcp`, `composition/harnesses.ts`, networking contracts | I/D: capture routes and external session evidence; no transparent resubmission after partition. |
| Diagnostics/observability | `utils/log.ts`, lifecycle logs and development timing | I/D: correlation exists; activation/storage queue and memory metrics plus bounded label review U. |
| Evaluation/build tooling | `evals`, `tests`, `bench`, `scripts`, `deploy`, `.github` | I/D: actual four-store witness; new matched serverless workload and negative controls open. |

Every area remains in scope. `U` is an explicit unfinished audit item, not a
decision to exclude the area from the refactor.

## Alignment invariant ledger

The IDs refer to the complete matrix in Platform alignment. This table names
the serverless-specific challenge and evidence needed before closing it.

| ID | Required examination or retained property | Present status |
| --- | --- | --- |
| A01 | One execution path; shared physical owners remove resident duplication. | I: S01/S02/S11; implementation open. |
| A02 | Component/Resource separation survives lazy activation. | D; family implementation review open. |
| A03 | No second accepted-state, wake-intent or service registry. | I/D; wake design and crash tests open. |
| A04 | Machine, activation, process, placement and account remain independent. | I/D; full consumer audit open. |
| A05 | Reused route/path is not proof of original backing identity. | I/W: S08; migration contract open. |
| A06 | Exact Targets remain available or explicitly unavailable after wake. | I/D; predecessor cases open. |
| A07 | Resource lifetime and physical incarnation are distinct. | D; native/device cases open. |
| A08 | Cached discovery cannot grant execution. | I/D; eviction/catalog negative tests open. |
| A09 | Actual admitted caller authority across callbacks and wake. | D; whole nested/callback matrix open. |
| A10 | Transient readiness does not mutate retained permission ceilings. | I/D; component wake tests open. |
| A11 | Durable acknowledgement and exclusive writer after worker loss. | I; pooled Store fault tests open. |
| A12 | No repetition of uncertain external effects during activation. | I: current quiesce refuses; full recovery cases open. |
| A13 | Stable original request identity across duplicate wake/delivery. | I/D; concurrent ingress cases open. |
| A14 | Stop, quiesce and positive release are separate. | I: HostUse retains release; distributed cleanup open. |
| A15 | Every retained process/connection has an actual lifetime owner. | I: Services and component owners; full integration review open. |
| A16 | Bounded/fair queues across machines and physical workers. | I: code pool, Store capacity; shared storage fairness open. |
| A17 | Original failures, partial results and unknowns remain. | W: original witness retained; mutation/recovery cases open. |
| A18 | Clock domains, due time and latency boundaries stay explicit. | I/D: Schedules; suspend/clock changes open. |
| A19 | Exact custody survives wake without ambient credential selection. | D; hosted and local custody qualification open. |
| A20 | Provider costs remain correlated with original dispatch. | D; lost-result accounting tests open. |
| A21 | Cached readiness and requested activation are not successful use. | I: readable/running separation; client cold UX open. |
| A22 | Reviewed versions rechecked during update/replacement. | D; concurrent update/eviction trials open. |
| A23 | Retained History and preparation interpretation remain exact. | I/D; checkpoint and predecessor qualification open. |
| A24 | Client/host/remote placement does not imply ownership. | I/D: native/browser paths; all integrations open. |
| A25 | Cleanup uses original route and incarnation. | I: native/Services; cross-host handoff tests open. |
| A26 | Reconnecting/restored views cannot start new work. | I/D: client stable request identity; packaged journey open. |
| A27 | Trusted shared code is distinct from confined tenant code. | I: Node and sandbox contracts; adversarial native qualification open. |
| A28 | Agent/model policy stays above execution mechanisms. | D; full package/Control dependency audit open. |
| A29 | Eviction is not Reset; Reset preserves intended configuration/custody. | I/D; combined lifecycle cases open. |
| A30 | Cloud account and machine-local authority independently enforced. | D; cross-account and third-party machine cases open. |
| A31 | Runtime compatibility includes native environment and lifetime. | D; full rebuilt artifact and retained setup qualification open. |
| A32 | Static constraints, physical witnesses and production capacity remain distinct. | W/D: no capacity or complete-release claim. |

## Refactor acceptance gates

The order follows dependencies, not the volume of old code removed. Each change
must remove its superseded path and retain original failure evidence.

1. **Physical storage ownership.** Share backend workers through an explicitly
   owned pool while retaining one FileStore protocol. Prove per-store ordering,
   fair progress, exclusive writer refusal, queued-close handling, unrelated
   store survival, and ambiguous acknowledgement behavior. Keep local callers
   on the same implementation with a privately owned pool when no pool is injected.
2. **Activation and ingress.** Separate socket ownership from machine handling,
   use one ordinary construction path, and add safe atomic idle eviction and
   convergent wake. Preserve unreadable versus readable versus usable states.
3. **Durable wake.** Project schedule/input/provider obligations from their
   existing owners. Qualify dropped notifications, duplicate delivery, clock
   changes, old generations and process death after each handoff boundary.
4. **Demand state.** Measure and then remove mandatory whole-History warmup and
   per-machine metadata residency using checked derived state and original
   content. Keep one authoritative accepted History.
5. **Integration residency.** Finish all resource, native, external harness,
   stream and service rows; qualify isolated execution and portable workspace
   access without pretending native handles can be serialized.
6. **Whole product and delivery.** Carry the same semantics through local,
   self-hosted and Cloud, clients, reset, update, packaging and operational
   tooling. Run matched performance/failure journeys, build affected desktop
   artifacts, integrate owned work into main and verify actual delivery.

Gate 1 is a physical substrate improvement, not completion of serverless. The
remaining gates are required by the user's whole-platform objective.

### Gate 1 implementation and qualification

The first slice resolves S02's unconditional worker-per-machine allocation and
S11's HostPool storage injection. `adapters/stores/pool.ts` owns physical workers,
per-connection fair queues, deadlines and termination. `file.ts` remains the
Store facade; `worker.ts` uses one protocol for private and shared connections.
`run-host.ts` accepts a storage acquisition collaborator and closes it if assembly
validation fails before handoff. HostPool owns the pool and joins it at shutdown.
The socket-per-machine path, full replay, wake delivery and native residency
constraints remain open.

New witnesses prove independent files on one actual worker, cross-file read
refusal, exclusive writer refusal, selected close/reopen, fair queue rotation,
close before open acknowledgement, lost opening/commit acknowledgement and
failure containment across workers. Existing real SQLite SIGKILL, History,
Reset, bundle and HostPool witnesses retain their scope. The final static checks
and selected tests pass; original failed fixture/preparation and incremental
compiler attempts remain retained. See the measured table in the research.

This closes only the examined portion of A03/A11/A14/A16 for shared physical
storage. It does not close their cross-platform or distributed obligations, and
it does not certify any unexamined row above.
