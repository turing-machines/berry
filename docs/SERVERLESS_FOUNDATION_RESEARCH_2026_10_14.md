# Berry serverless foundation research

Date: 2026-10-14. Baseline: `c439567b` in the parent Berry repository.
Status: architecture research and initial source audit; the first shared-storage
slice is implemented and qualified below. Whole-platform refactoring and
production performance qualification remain open.

Berry needs one machine implementation whose execution does not require a
permanently resident process. A desktop installation, a shared server and a
cluster should place and expose that same implementation. Kubernetes, Knative
and other deployment systems belong outside its execution semantics.

The candidate is **stateful serverless execution with virtual actor activation**:
durable logical machines, shared trusted workers, bounded demand-loaded state,
durable wake delivery, and separately isolated native execution. This is a design
selection for implementation and measurement, not a claim that the current
HostPool already supplies these properties or that a particular orchestrator is
the fastest.

The [audit ledger](SERVERLESS_FOUNDATION_AUDIT_2026_10_14.md) records source
findings and remaining coverage. [Platform alignment](PLATFORM_ALIGNMENT.md),
[Structure](STRUCTURE.md) and the domain contracts remain normative. This report
extends the earlier Cloud hosting study to the entire parent repository.

## What serverless means for Berry

Machine identity, accepted execution, configuration, permissions, subscriptions
and files outlive an activation. An activation is a temporary execution owner;
a Node process can host several activations. A process is neither a customer nor
a machine. A stopped activation must be reconstructible from accepted state.
An OS process, browser or stream that cannot be reconstructed needs its own
explicit continued owner, or must keep the relevant activation resident.

This does not require turning every Tool or Step into a network function. It
requires that accepted work and future wake obligations survive the disappearance
of the process that observed them. Short, pure work should remain a direct call
or bounded local computation wherever possible.

There are four independent placement decisions:

| Decision | Unit | Owner |
| --- | --- | --- |
| Durable state and authority | Logical machine and its generation | History, State, Control and their storage contract |
| Resident execution | Machine activation inside a shared worker | Host construction and the placement owner |
| Native or external activity | Original process, browser, service, device or provider operation | Its concrete Resource/Services owner |
| Deployment | Worker process, container or replica | Local launcher, Cloud Fleet or an orchestrator adapter |

Account-funded access is another independent boundary. A local or third-party
machine calls the same Berry commercial gateway as a Berry-hosted machine.
Account allowances, provider credentials and settlement remain in Cloud. Local
Tool authority and exact accepted model bindings remain in the machine. No
account requires a dedicated runtime, and no token plan implies a machine count.

## Industry architecture evidence

The following comparisons concern mechanisms, not interchangeable products.
The Berry implications are design inferences from those mechanisms and our
retained-state requirements.

| System and primary source | Relevant mechanism | Transfer to Berry and limit |
| --- | --- | --- |
| [Orleans virtual actors](https://www.microsoft.com/en-us/research/project/orleans-virtual-actors/) | Logical actor identity survives activation; placement and activation reclamation belong to the runtime. Locality avoids shipping all state on every request. | A machine can exist without a resident Host. Preserve our concurrent Call semantics: copying a globally serialized actor method model could unnecessarily serialize independent model requests. |
| [Cloudflare Durable Object lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) | Hibernation discards memory; supported WebSockets can remain connected. Timers, unfinished IO and requests constrain hibernation. Shutdown hooks are not a durability mechanism. | Separate client connections from machine residency. Persist progress before an effect or acknowledgement. A pending Promise or SSE connection is not a durable continuation. |
| [Cloudflare input and output gates](https://blog.cloudflare.com/durable-objects-easy-fast-correct-choose-three/) | Storage and concurrent request ordering are coordinated; outgoing effects must respect durable storage boundaries. | Retain History's commit-before-publication rule. Shared hosting cannot trade away this rule for lower latency. |
| [Restate architecture](https://restate.dev/blog/building-a-modern-durable-execution-engine-from-first-principles) | Partitioned log processing, epoch leadership and converged deployment roles; local communication can avoid unnecessary RPCs. | Separate logical owners without forcing a microservice per owner. Fencing must stop stale writers at the storage/effect boundary, not merely update a routing map. |
| [Temporal execution](https://docs.temporal.io/workflow-execution) and [Activities](https://docs.temporal.io/activity-execution) | Durable workflow progress is distinct from external activity execution and its cancellation/retry contract. | An external operation remains uncertain when its acknowledgement is lost. Introducing Temporal alongside Control as another workflow owner would require a deliberate replacement and compatibility proof. |
| [Dapr actors](https://docs.dapr.io/developing-applications/building-blocks/actors/actors-overview/) | Actor activation, placement and state are infrastructure services. | Useful comparison for activation; not a reason to introduce another actor registry and workflow journal beneath every existing machine. |
| [Netherite](https://www.microsoft.com/en-us/research/publication/netherite-efficient-execution-of-serverless-workflows/) | Durable execution combines partition locality, efficient state access and batched event processing. | Batch physical storage work while preserving individual durable acceptance. Its backend is not a compatible reader for Berry History. |
| [Boki](https://www.cs.utexas.edu/~witchel/pubs/jia21sosp-boki.pdf) | Shared logs support stateful functions, transactions and workflow libraries; local indexes and caches matter. | Examine shared physical storage with machine-scoped logical ordering. A shared log is not permission to share customer state or to make all machines contend on one application lock. |
| [AWS cells](https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/what-is-a-cell-based-architecture.html) | Bounded infrastructure failure domains with routing to the owning cell. | Scale a small useful deployment unit, then add units. Avoid global locks and an unlimited process failure domain. A cell is an operational grouping, not a new machine entity. |

Replacing Control/History with a third-party durable engine is a genuine
alternative, not an automatically invalid idea. It would need to represent exact
Targets, original ports and permission continuations, content closures, unknown
external outcomes, local offline operation and retained generations. No reviewed
engine demonstrates that migration for Berry. Running both as authoritative
execution engines would duplicate the hardest state. The current choice is to
keep these semantic owners and change their residency, storage and execution
boundaries; the benchmark should compare their physical costs honestly.

## Benchmark evidence and comparability

The numbers below belong to the cited systems and configurations. None is a
Berry capacity estimate. Startup, scheduling, workflow latency and completed
agent latency are different measurements.

| Study | Measured result and boundary | Conditions and decision value |
| --- | --- | --- |
| [AFaaS, OSDI 2025](https://www.usenix.org/system/files/osdi25-chai-xiaohu.pdf), sections 6.3 and 6.6 | In its JS concurrency experiment, E2E latency is 16.34–39.56 ms versus Catalyzer-only 51.32–117.92 ms at concurrency 1–24. The eight production Node.js functions show 1.80–8.14× E2E speedups. | Specialized secure runtime, shared initialization seeds, preallocated resources and shortened control path. The production comparison uses a day of AFaaS observations and mocked peer responses for the baseline on the same hardware. This is not stock Node `child_process.fork`, not an LLM round trip and not a Knative configuration switch. |
| [SeBS, Middleware 2021](https://arxiv.org/abs/2012.14132) | A portable function benchmark suite, including Node.js workloads, separates cold/warm behavior and application characteristics. | Use several real workloads and pinned runtime versions; a JSON/hello-world HTTP rate cannot select the Berry architecture. |
| [SeBS-Flow, EuroSys 2025](https://arxiv.org/html/2410.03480v3) | Six applications and four microbenchmarks across AWS, Azure and Google; no platform wins all application benchmarks. | Whole workflows expose orchestration and data movement costs. Published limits and results belong to the experiment dates, not today's service defaults. Use the same task graph, data and completion oracle across candidates. |
| [Dirigent, SOSP 2024](https://arxiv.org/html/2404.16393v3) | Reports 2,500 sandbox cold starts/s and a 1,250× difference from its Knative baseline. | A 100-node research setup and specific platform versions. It removes persistent placement updates from the invocation critical path. Useful warning against per-machine control-plane objects; it does not justify removing durable execution acceptance or fencing. Not evidence that all current Knative deployments saturate at two requests/s. |
| [Boki, SOSP 2021](https://www.cs.utexas.edu/~witchel/pubs/jia21sosp-boki.pdf), section 7 | BokiFlow workflows run 4.3–4.7× faster than Beldi in the paper. | EC2 us-east-2, c5d.2xlarge function/storage/sequencer nodes, three-way log replication; a different workload and engine, not a Node memory benchmark. Locality and retained indexes merit testing independently. |
| [Restate 1.2 engineering benchmark](https://restate.dev/blog/building-a-modern-durable-execution-engine-from-first-principles) | 94,286 actions/s means 8,571 complete workflows/s for nine intermediate steps plus invoke/result. At 1,200 concurrent clients, full-workflow p50 is 116.36 ms and p99 163.33 ms. | Vendor test against mock functions on c6id.8xlarge nodes with three-way replication. Exact node count is not specified in the inspected passage. This is evidence that durable operations can be efficient, not an independent Berry-versus-Restate result. |
| [TrEnv-X, revised March 2026](https://arxiv.org/html/2509.09525v2) | Agent experiments report 2–58% p99 improvement from browser sharing and 10–61% peak-memory savings versus E2B. | Specialized environment/page sharing, CXL/RDMA designs and VM changes; results vary substantially by task. Evaluate shared immutable files and warm environments, but do not infer that sharing browser contexts across hostile customers is safe. |
| [Aries, July 2026 preprint](https://arxiv.org/html/2607.29069v1) | Reports tool/harness costs up to 48% of task latency. In its cost model, tearing down sandboxes after every tool lowers sandbox running cost 65% but raises total modeled customer cost to 4.9× the persistent baseline. | Production traces plus controlled harness experiments and pricing analysis; not a measured Berry invoice. Retain a useful environment across a burst and measure pause/restore IO. Scale-to-zero after every Tool is not the objective. |
| [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/) | Explains tail amplification as work fans out and utilization rises. | Optimize goodput at a stated tail-latency target, not 100% CPU utilization. Hedged side-effecting model/Tool calls are inappropriate without the operation's repeat-safety contract. |

The research supports an efficiency frontier, not a universal worldwide minimum
latency. Berry controls routing, queuing, state hydration, compilation, retention
and Tool dispatch. WAN distance, upstream inference and native task duration
remain separate contributors. Compare within the same durability, security and
task-success contract. A faster result with lost state or weaker isolation loses.

## Node.js execution choices

The inspected Berry toolchain is Node **24.21.0**. Keep that version as the first
matched baseline; changing runtime and architecture together obscures causality.

| Choice | Assessment for Berry |
| --- | --- |
| Shared asynchronous Node process | Best first candidate for trusted admission and IO orchestration. Many waiting model calls need not each own a thread. Bound CPU work and buffers so one large input cannot block other machines. |
| Several Node processes per server | Provides multicore execution and smaller failure/GC domains. Measure workers per host and activations per worker; do not equate either with customer count. |
| Worker thread per machine | Duplicates a JS isolate and associated runtime state for every resident machine. Current FileStore does this for storage even when HostPool shares the main process. Replace the unconditional allocation with measured shared backend ownership. |
| Shared CPU and storage workers | Pool physical workers with per-machine ordering, fair admission, explicit handle ownership and positive close evidence. A storage worker crash must invalidate affected handles; it cannot manufacture commit failure or retry uncertain appends. |
| V8 startup snapshots | Possible optimization for immutable initialization only after a measured loading bottleneck. The Node 24 snapshot builder requires a single bundled entry and supports only suitable built-ins. It is not a portable snapshot of pending network operations. |
| V8 module compile cache | Candidate for cold process/module loading; validate exact source, Node version, dependency resolution and native compatibility. It does not remove History hydration or per-machine data. |
| `workerd`/isolates | An alternative hosting runtime, not drop-in Node with native process, SQLite, PTY and browser bindings. Its own project explicitly requires additional sandbox defense for malicious code. Qualify a restricted execution profile before considering it as a core replacement. |
| Wasm/Spin | Useful for a restricted computation adapter; a full Berry port would need replacements for Node/OS integrations. The existing pure proposal boundary already offers a smaller place to compare it. |
| Bun or Deno | Runtime experiments after the canonical workload exists. HTTP microbenchmarks alone cannot establish compatible storage durability, native modules, cancellation, recovery or better agent cost. No runtime substitution is selected by this report. |

Primary contracts: [Node workers](https://nodejs.org/download/release/v24.20.0/docs/api/worker_threads.html),
[event-loop guidance](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop),
[Node 24 snapshot constraints](https://nodejs.org/download/release/v24.21.0/docs/api/cli.html#--build-snapshot),
[workerd security boundary](https://github.com/cloudflare/workerd#warning-workerd-is-not-a-hardened-sandbox),
[SpinKube](https://www.spinkube.dev/docs/).
Node's [permission model](https://nodejs.org/download/release/v24.21.0/docs/api/permissions.html)
is not confinement for malicious tenant code. Trusted component modules, pure
guest code and arbitrary generated native commands need distinct trust treatment.

## Candidate architecture and its hot path

```mermaid
flowchart TB
  C[Shared desktop web mobile client] --> R[Authenticated machine ingress]
  R --> A[Current machine activation in a shared worker]
  W[Durable wake delivery] --> A
  A --> H[Control and History with machine scoped ordering]
  H --> D[Durable storage and retained content]
  A --> P[Shared bounded pure computation]
  A --> T[Granted Resource operations]
  T --> N[Owned isolated native environment when required]
  T --> G[Berry commercial gateway or explicit BYOK supplier]
  L[Local or third party Berry machine] --> G
  G --> B[Account allowances reservations settlement and provider services]
```

These are responsibilities, not mandatory network services. The local deployment
can combine ingress, activation and storage ownership in one host construction.
A shared server can combine ingress and activation while using a small pool of
storage/compute workers. A cluster may place the same units independently.

An incoming command authenticates the account/connection and resolves machine
authority, routes to its current activation, and enters existing admission.
History durably accepts its original command/call identity before dispatch.
The response acknowledges the specific accepted boundary; it does not wait for
the full agent task. Notifications and results resume from retained cursors.

Cold activation first acquires exclusive writer ownership, hydrates required
accepted state and exact implementations, then admits work. Concurrent wake
requests converge on that acquisition. Stale owners must be unable to append
or dispatch newly admitted work. Existing local file exclusion is useful locally;
distributed placement requires storage-enforced fencing or equally strong
positive termination and exclusive acquisition. A routing lease alone is not
sufficient.

A future scalable History reader should reconstruct current projections from a
validated checkpoint plus suffix, then demand-read historical content. Original
commits and content remain authoritative and inspectable; checkpoints/indexes
are disposable derived state. This changes startup cost without rewriting old
Targets, dropping History or introducing an alternate history interpretation.
The existing export checkpoint is not proof that this read path exists.

Shared storage must preserve machine-specific ordering and visibility. Group
commit may amortize fsync only when each acknowledgement still follows the
durable batch. Sharing a worker must not introduce one unbounded FIFO across all
machines. Storage locality and portable access are independent: start with a
valid local adapter, then compare partitioned hosted storage under the same
contract rather than moving every small read to an RPC by default.

## Residency and wake semantics

| Activity | Safe behavior |
| --- | --- |
| No active work, only retained conversations | Release activation after the existing admission boundary proves quiescence; retain logical identity and state. |
| Waiting for human input | Retain the input destination and authority. Client notification connectivity must not require the full machine graph to remain resident. |
| Future schedule or retry | Retain due intent and original occurrence identity. Publish a reconstructible wake projection atomically with the relevant accepted boundary, or through a recoverable outbox. Revalidate on wake. |
| Running pure Step | Finish within its bound or discard an unaccepted proposal. Do not turn an unrecorded partial proposal into accepted execution. |
| Outstanding LLM/HTTP request | Keep its concrete IO owner until completion unless the provider offers a durable, reconcilable operation contract. No automatic replay when the activation or connection is lost. |
| MCP/ACP session, shell, browser, hosted web service | Keep the concrete owner or a qualified resumable external handle. Machine inactivity alone does not prove that these can be destroyed. |
| Live microphone/video/model stream | Maintain the active media owners and their bounds. A connected physical source is not an idle machine eligible for transparent suspension. |
| Unknown effect or unconfirmed cleanup | Keep original evidence and refuse conflicting ownership. A missing heartbeat or timeout is not proof of release. |

Schedules remains the authority for scheduled intent and occurrence admission.
The hosting layer delivers wake signals; it must not create another writable
schedule definition. Duplicate, delayed and obsolete wake events are expected.
State/History must make it possible to rebuild a lost wake index without emitting
a second occurrence. Local wake delivery can use timers while Berry is running;
the contract cannot promise execution when the user's computer is powered off.

The same principle applies to subscriptions and provider job completions. A
durable ingress receipt and machine-local acceptance must be connected through
an idempotent handoff. A volatile `Map`, process timer or detached Promise does
not fulfill that handoff. The exact public contract should be selected from
existing Ports, request receipts, Resource recovery and History mechanisms.

## Native execution and shared hosting

Share immutable runtime code, package catalogs, file/page cache and physical
worker capacity. Retain tenant-scoped credentials, mutable workspaces, browser
profiles, accepted bindings and resource handles. Browser profile/session sharing
is not implied by sharing a browser executable or immutable image.

The trusted kernel does not run arbitrary generated shell code in its own
process or unrestricted host namespace. Computer, Browser, MCP stdio, ACP,
FFmpeg and model-server operations need qualified local or isolated execution
implementations behind their existing contracts. A kernel activation may stop
while an independently owned service continues only if its driver supports that
relationship and preserves the original incarnation.

Keep useful native environments warm across a burst of tool activity; choose
idle retention from measured startup cost, memory pressure and arrival patterns.
Snapshotting every tool call is not required. Plain containers, gVisor and
microVMs are candidates with different syscall compatibility and startup costs.
[gVisor's security model](https://gvisor.dev/docs/architecture_guide/security/)
and [Agent Sandbox](https://agent-sandbox.sigs.k8s.io/docs/) describe useful
enforcement/infrastructure mechanisms; neither supplies Berry's accepted-call
semantics or establishes suitability on the current VPS.

## Deployment systems after the foundation

| Target | Fit | Qualification still needed |
| --- | --- | --- |
| Local launcher or systemd/OCI on one server | First canonical implementation, few process/network boundaries, explicit host capacity. | Drain, writer handoff, restart, native ownership and complete local/hosted journeys. |
| Plain Kubernetes Deployment | Replicas of shared workers; keep machine count out of Pod/Service count. | Readiness/drain, storage fencing, placement, overload, rolling replacement and correlated telemetry. |
| Kubernetes with KEDA | Scale worker groups using backlog/age and other measured demand signals. | Replica count is not safe activation placement; CPU alone misses IO-heavy waits and memory pressure. |
| Knative Serving | Optional container/HTTP hosting, revision routing and scale-from-zero. | Request queueing/proxy hops, long streams, activation ownership and durable wake need separate validation. Do not make one Knative Service per logical machine. |
| Fission | Warm generic environments and specialization illustrate the value of amortized initialization. | Its function lifecycle does not by itself preserve Berry machine state or native sessions. |
| OpenFaaS/faasd | Function deployment alternative worth a bounded experiment when needed. | Workload semantics and product/edition constraints must be checked before selection. No evidence here establishes a performance advantage for Berry. |

Sources: [KEDA scaling](https://keda.sh/docs/2.18/concepts/scaling-deployments/),
[Knative request flow](https://knative.dev/docs/serving/request-flow/),
[Knative concurrency](https://knative.dev/docs/serving/autoscaling/concurrency/),
[Fission executors](https://fission.io/docs/architecture/executor/),
[OpenFaaS autoscaling](https://docs.openfaas.com/architecture/autoscaling/).

No Kubernetes object belongs on each agent step's critical path. Deployment
adapters supply placement, process identity, endpoints, health and termination
evidence. They do not select model policy, grants or workflow transitions.
This keeps the first server small while leaving orchestration replaceable.

## Latency and utilization measurement plan

Choose the design by **completed correct work per CPU-second and GiB-second at
the required latency**, not by registered account count or maximum open sockets.
Measure the overhead of retained inactive machines separately from resident,
waiting and CPU-active machines. In shared hosting those populations differ.

```text
response latency = ingress + routing + queue + activation/hydration
                 + local execution + durable acceptance + return path
task latency     = all causally required steps, IO and user/provider waits

resident memory  = process/runtime base + shared caches/pools
                 + active machine state + outstanding IO buffers
                 + separately measured native environments
```

The formula is a decomposition to measure, not a capacity estimate. Independent
parallel intervals overlap; summing them as wall time overstates latency.
Use Little's Law only for a stable declared population and boundary, with
consistent arrival rate, residence time and average concurrency. Registered users
do not determine an arrival rate without an observed workload model.

| Experiment | Comparison | Required observations |
| --- | --- | --- |
| Idle density | Same retained machines: resident, unloaded, then burst wake | PSS/RSS/cgroup memory, threads, FDs, background CPU, wake latency, exact state preservation |
| Storage density | One worker per machine versus bounded shared storage workers | Durable append p50/p95/p99, queue age, fsync/write amplification, isolated failure and reopen |
| History growth | Small and large retained histories with identical current task | Restore bytes/CPU, peak memory, current-state readiness, first useful action, historical access |
| Trusted orchestration | One process, several processes, measured pool sizes | Event-loop delay/utilization, GC, runnable CPU, fairness and correct throughput |
| Wait-heavy agents | Controlled model/provider latency, then selected real-provider acceptance | IO buffer memory, original dispatch count, gateway reservation/settlement, task completion |
| Native tools | Persistent environment, adaptive idle retention, optional snapshot | Cold/warm Tool latency, PSS/page cache, CPU, disk IO, reset/cleanup and tenant isolation |
| Transport | Direct owner, shared ingress, reverse proxy, optional orchestrator | Queue-inclusive latency, connection churn, streaming first byte and cursor recovery |
| Faults under load | Kill worker, lose acknowledgement, expire placement, drop wake, restart storage | No duplicate effects, no stale writer, recoverable intent, neighbor progress and bounded queues |

Use open-loop arrivals and burst traces alongside interactive closed-loop clients.
Keep offered, admitted, completed, refused, failed and late work separate.
An overloaded generator or suppressed arrival must appear in the report.
[k6's open/closed model documentation](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/)
explains why a closed loop can hide overload by lowering offered traffic.

Report p50/p95/p99 with sample counts, raw observations and independent runs;
include every arrival in its defined outcome population. Pair candidates on the
same host and interleave run order. Pin source, runtime, dependencies, image,
kernel, CPU allocation, storage/durability mode and payloads. Record CPU steal,
throttling, IO latency, memory pressure and network path. Preserve failures and
timeouts; do not drop them to improve a percentile.

The existing VPS's earlier CPU steal and pooled prototype results are historical
evidence, not the baseline of this refactor. The latest source scan is static;
no new server capacity or world-leading latency is claimed here.

At ingress, test persistent upstream connections and a bounded number of proxy
hops. Configure streaming buffering and timeouts by route. Do not enable proxy
retries of potentially accepted mutations. Nginx's
[proxy contract](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
distinguishes buffering, time between reads and upstream retry conditions;
changing global settings without those boundaries can hide streaming or repeat
work. No proxy settings are changed by this research.

## Dependency order for the whole repository refactor

1. Close the source/lifecycle coverage ledger, retaining a canonical fresh and
   predecessor journey and a workload manifest. Inventory is not acceptance.
2. Separate machine activation from listener/process lifetime. Keep one ordinary
   construction path for local, pooled and hosted execution. Route logical IDs
   through shared ingress without requiring a port for every resident machine.
3. Make safe unload and wake part of that same lifecycle. Preserve single writer
   ownership and existing idle refusal for active/unknown effects. Add durable
   wake projection from existing schedule/input owners and race witnesses.
4. Remove unconditional per-machine physical workers and full-history warmup
   where the measured storage/profile cost justifies it. Preserve one Store
   contract and the existing History format/identity laws. Validate cached
   projections rather than invent a second history.
5. Rework every integration's residency contract through its actual owner:
   lazy acquisition, exact retained handles, external continuation when supported,
   or explicit residency while necessary. Qualify native isolation separately.
6. Carry these contracts through UI observation, CLI, reset, updates, packaging,
   desktop and Cloud. Delete the superseded runtime branches and their tests
   only when replacement behavior and predecessor preservation are qualified.
7. Run matched complete trajectories and fault/load trials; choose worker and
   cache policies from measurements. Build/deliver affected clients and qualify
   the actual deployed artifact. Add orchestrator adapters after those contracts
   are stable, then measure their additional overhead.

Resource-family changes join the existing sequence in
[Capability composition](CAPABILITY_COMPOSITION.md#resource-migration-order).
These steps coordinate dependencies across existing owners; they do not create
a second universal runtime manager or authorize reinterpretation of user data.

## First measured implementation

FileStore now uses one connection protocol for private and shared physical
workers. HostPool injects an owned FileStorePool into ordinary runHost assembly.
Connections remain independently locked; close drains accepted operations and
releases only the selected file. A lost worker poisons its affected handles until
positive exit; no append is automatically repeated. Ready file queues rotate
after acknowledged operations. `storageWorkers` selects physical worker count
independently of token plans and machine count.

The following **local Linux storage microbenchmark** uses eight distinct machine
files, 32 rounds of eight concurrent durable History commits, and 1 KiB payloads.
Each profile runs in a fresh process twice, with reversed profile order in the
second half. All 256 commits per run pass the original identity/last-event oracle.
Source baseline is `8d18ca16`; candidate source hashes and raw results are retained
in `artifacts/serverless-foundation-2026-10-14`. SQLite durability is unchanged.

| Physical storage layout | Process threads after opening | Additional PSS on opening | Commit p95, two runs | 256-commit wall time, two runs |
| --- | --- | --- | --- | --- |
| Original private worker per file | 19 | 192.8–193.6 MiB | 5.89–7.68 ms | 139.5–167.8 ms |
| Shared pool, one worker | 12 | 29.0–29.2 MiB | 11.36–11.82 ms | 353.1–363.2 ms |
| Shared pool, two workers | 13 | 51.5–52.1 MiB | 8.16–8.82 ms | 243.7–260.3 ms |
| Shared pool, four workers | 15 | 100.7–101.3 MiB | 6.04–6.13 ms | 166.6–168.4 ms |

Every process returns to 11 observed threads after closing its stores. PSS is
the observed process delta, including state initialization, not a production
per-customer allowance or host page-cache measurement. The test is a closed
loop; it does not establish saturation capacity. The overlap of the private and
four-worker p95 ranges is not statistical proof of equal performance.

One worker trades write concurrency for a large memory reduction. Four workers
reduce this test's additional memory by about 48% with p95 inside the original
observed range. This justifies a configurable shared owner; it does not justify
setting production capacity or declaring one worker universally best. The
bootstrap default remains one storage worker per HostPool, with explicit
configuration available; deployment tuning requires the full offered-load,
native-work and History-size experiments above.

Both typechecks and the 616-source-file architecture check pass. The eight-file
cohort passes 69 checks, including real SQLite process loss, reset, bundles,
demand reads and HostPool routing; the final six-case pool suite also passes.
Initial fixture/build-preparation errors and failed incremental compiler
diagnostics were retained. The failed cache reported unrelated fixture errors;
both an uncached compiler and a fresh canonical incremental check pass.
No desktop or remote Cloud delivery is claimed for this first slice.
