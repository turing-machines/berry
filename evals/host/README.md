# Development workload host

This opt-in host protects local Berry tests, evaluations and builds on the
configured WSL/Windows laptop. It owns operating-system workload groups and their
finite telemetry session. It is independent of the product's Machine Control,
State, resource admission and provider retry contracts.

## Installed use

Ordinary `npm test`, `npm run check`, `npm run eval` and build scripts acquire the
host automatically through the user's npm `script-shell`. The hook selects Berry
package names and test/eval/check/build/export lifecycle names; unrelated packages
retain `/bin/sh`. It covers Cloud and other Berry checkouts using this user config.
Nested scripts inherit their existing cgroup; environment flags alone do not
establish admission. Direct `scripts/test.ts`, `eval.ts`, `eval-nightly.ts`,
`desktop-build.ts` and `desktop-runtime.ts` also acquire the same host.

Use `npm run workload -- <command> [arguments]` for other direct commands,
including a bare compiler or a script outside those entrypoints. Use
`npm run workload:status` to read the current session and last temperature without
starting either the service or the collector. A last sample after shutdown is
historical; its age is displayed. Arbitrary shell commands and unrelated background
services are outside this admission boundary.

The configured service starts on demand, admits only the same Linux user over a
0600 Unix socket, runs commands as that user, and exits 30 seconds after its last
job. The socket carries the caller's environment but journals never record it.
Disconnect or SIGINT/SIGTERM cancels that caller's original job. No failed or
uncertain evaluation is automatically rerun. The command interface is for
noninteractive jobs; child stdin is closed.

Guarded nightly `start` remains attached until its supervisor finishes; its
detached worker cannot escape the parent cgroup's lifetime. `status` and `stop`
remain available without acquiring a workload slot. Windows UI/device scheduling
leases apply while Guarded is selected.

## Capacity and thermal policy

The temperature widget selects **Guarded** or **Unrestricted** for all agent
sessions using this host. The initial selection is Guarded; the user-owned
`workloads/mode` file persists the choice across host and widget restarts. This
selection is separate from the administrator-owned numeric limits document.

Unrestricted admits every queued invocation, removes Linux CPU, memory, swap and
task ceilings (including existing invocation groups), permits all Windows CPU
capacity, and ignores sensor availability and resource pressure for admission and
lifetime. Explicit evaluator resource scheduling also stops waiting, and the
Docker workload wrapper allows commands without its capacity restrictions.
Cancellation, command deadlines, exact process ownership, artifact writer locks
and cache-use leases retain their ordinary meaning. Other applications and
product permissions are unaffected.

The widget publishes each selection atomically when clicked. Linux observes it
every 100 ms and wakes admission independently of the sensor loop; Windows jobs
read it on their existing 100 ms lifetime check. Waiting evaluator resource
requests observe it within their 250 ms fallback interval. These are observation
intervals, not hard real-time latency guarantees under OS contention. Existing
jobs are neither relaunched nor replayed. Returning to Guarded reapplies limits
to running jobs. The same 100 ms loop reasserts the accepted cgroup limits when
systemd rewrites the parent during Docker scope creation. Guarded
leaves excess admitted jobs running and restores sensor checks
with the normal recovery allowance. As with any lowered memory ceiling, work
exceeding the restored limit is subject to the OS memory policy. Invalid mode
updates retain the last accepted selection and are visible in host/widget status.
An incompatible executable host owner must drain before replacement. A qualified
compatible delivery records the exact installed and accepted running identities
in the root-owned `compatibility.json`; it admits new work immediately through
the installed client while existing work continues. The client supplies the
Windows dispatch binding before submission, so an older compatible owner need
not reload Python code. A later different code update cannot reuse that receipt.
Policy changes require no service restart. Windows
helper selection belongs to this installed host, including for frozen evaluations.
The widget installer publishes a verified immutable helper and an atomic
`workloads/windows-job.json` receipt. New preparation uses it directly. The Linux
host also supplies its small Node preload to descendants: calls to the known
evaluation-cache `job-<hash>.exe` paths resolve to that same installed helper.
This preserves old source captures and images, arguments, deadlines and lifetime
pipes. It reports the selected helper hash in diagnostics. Other executable paths
are untouched. The preload checks the installed image against its receipt on each
dispatch; it contains no second capacity or sensor policy. Filtered Node worker
forks retain only this binding, without restoring filtered credentials or other
parent Node options. Nightly `spawn` workers, including their explicit `taskset`
launch, preserve the same binding. Custom filesystem-isolated executable paths
remain separate. The scheduling reader also retains its last valid mode on a
malformed update, matching the Windows and Linux owners.

This host does not rewrite a frozen scenario's own application-level locks or
explicit old scheduling implementation. Use the current evaluator for its live
resource scheduling switch. Remote services and commands launched outside the
configured workload entrypoints do not acquire this local policy implicitly.

All numeric policy parameters live in **[limits.json](limits.json)**. Python,
the Windows job helper, the sensor collector and the widget read its installed
copies; their receipts retain its SHA-256. The user installation config contains
paths and environment identity only, with no second CPU ceiling. Hardware sensor
IDs, OS flags, units and drawing coordinates are implementation details, not
policy defaults.

To publish an edited, validated document to both operating systems:

```sh
python3 evals/host/apply-policy.py
```

Windows asks for UAC because its shared document is administrator-owned at
`C:\ProgramData\BerryWorkloads\limits.json`. Linux's copy lives at
`/usr/local/lib/berry-workloads/limits.json`. The existing host rereads parameters
on each observation, retaining its queue, processes and thermal history. Existing
Windows helpers built with the shared reader also reload the document; older
captured helpers retain their original implementation. A malformed update keeps
the previous valid settings and is reported rather than cancelling accepted work.
The publisher writes the systemd slice's memory/task settings for its next
activation; per-invocation limits apply when the next invocation is admitted.
Sensor scheduling, journal retention and widget timing reload through their
own observation loops; service construction settings apply on the next start. A code update
uses `--install-code`; an older incompatible host drains its accepted work normally
before new code starts. No active service is restarted. New submissions compare
the installed executable identity and any exact qualified compatibility receipt.
Use `--compatible-running-host <implementation>` only after validating that
owner's request and execution contract with the delivered code. Compatible
submissions do not wait for its active work. At the next ordinary host start, before admitting any
work, that sole owner rotates an outdated collector kept alive by the widget.
The collector reports its captured source identity in each observation. No
external idle-window watcher can race admission.

The following numeric rules apply in Guarded mode. Revision 11 starts with two logical CPUs of aggregate WSL execution time and
permits growth by 0.5 CPU every ten seconds, up to eight CPUs/eight invocation
slots. Every valid, fresh CPU reading up to and including **105 C** has identical
admission, capacity and growth behavior. There are no hidden 80/95/98/100 C
thresholds or recovery timers. Independent resource pressure can still close
admission and reduce capacity.
Growth measures elapsed time between accepted observations. A supervisor loop
slower than the six-second sensor freshness allowance does not make a newly
sampled reading stale: freshness uses that reading's age. Repeated timestamps
cannot advance growth; an observed stale reading or backwards clock resets it.

Strictly above 105 C, Linux execution time is temporarily capped at 0.25 CPU
and Windows' private job at 25% of its separate shared one-CPU budget. Work
continues without cancellation; an otherwise idle host can admit one queued job.
The first fresh reading at or below 105 C removes the thermal cap immediately,
restoring the capacity allowed by independent resource pressure. No historical
heat latch holds the queue back. CPU time budgets are not affinity masks.

The Intel Core Ultra 9 275HX
[maximum operating temperature is 105 C](https://www.intel.com/content/www/us/en/products/sku/242293/intel-core-ultra-9-processor-275hx-36m-cache-up-to-5-40-ghz/specifications.html).
Intel explains that even sustained high temperatures can be normal, depending
on design and workload, in its [temperature FAQ](https://www.intel.com/content/www/us/en/support/articles/000005597/processors.html).
Our backoff thresholds are provisional host policy, not an OEM recommendation,
a measured BSOD boundary, or proof that other laptop parts are safe. The OEM WMI
reading is not qualified as the hottest core's DTS value. A reduced quota does not
control unrelated Windows kernel work or Windows-launched WSL processes outside
the owned cgroup; it does not guarantee that the laptop will cool.

Below 4 GiB available
memory or PSI `some avg10` above memory 1%, admission also closes
and the quota halves at most once per four seconds, down to 0.25 CPU.
CPU PSI above 20% requires actual WSL CPU utilization above
75% (or an unavailable utilization sample); quota-induced waiting on an otherwise
idle host must not reduce its own quota in a feedback loop.
IO PSI above 10% closes admission and prevents growth, but does not lower the CPU
quota of already running work. Independent thermal backoff still applies. Disk
waiting is not evidence of CPU saturation; repeated quota reductions for IO alone
previously starved some runs down to 0.25 CPU.
GPU temperature is telemetry only: it cannot affect admission, capacity or
cancellation. The sole thermal threshold is CPU strictly above 105 C. A CPU sample missing/stale by more than six seconds closes new admission and
caps already accepted work at the same minimum CPU allowance. The original
process continues while the collector recovers. A new valid measurement restores
ordinary policy; copied, malformed or repeated observations cannot renew the
monotonic recovery deadline. Thirty seconds from the last valid measurement
without recovery cancels work. A new Windows evaluation still requires a fresh
measurement before creating its child. No operation is replayed.
GPU zero is unknown, not a zero-degree reading. Fresh receipts must match the
current host session. Windows helpers independently check that receipt.

Every Linux invocation gets a separate descendant cgroup, a 6 GiB memory ceiling
and 1,024-task ceiling. The common slice has a 12 GiB memory ceiling, 1 GiB swap
ceiling and 2,048-task ceiling. On cancellation the host requests termination and
then kills remaining descendants after five seconds. Final systemd cleanup also
stops containers bearing this host's reserved workload label. A fixed privileged
shutdown fence kills remaining container scopes in this private slice even if
the Docker daemon is unavailable; it does not act on other slices.

The Node test runner reads its worker ceiling from the same document; a guarded run
chooses its lower worker count from the initial admitted allowance. The OS quota
changes while it runs. Individual Node file concurrency is not resized mid-run.
Independent invocation slots round fractional allowances up: 1.25 CPU permits two
jobs to share that 1.25 CPU, and 2.25 permits three to share 2.25 CPU. Invocation slots never exceed the configured aggregate CPU ceiling. During thermal backoff only one
invocation slot is offered; existing peers retain their place and share the
lower quota until completion. Memory/pressure admission conditions still apply.
Low utilization alone never authorizes growth.

## Containers and Windows

In Guarded mode, the workload PATH provides a Docker CLI that admits new `run`/`create` containers
only on the configured local systemd/cgroup-v2 daemon. It adds the common slice,
an exact invocation label and `--pull=never`. `start` and `computer.exec` require that exact
owned container. The wrapper derives identity from its actual cgroup even when a
component strips environment variables. Completion stops only labelled containers
owned by that invocation.

Unrestricted local `run`/`create` still attach to that shared parent and retain
their exact invocation label, while omitting device/download restrictions. The
parent has no workload capacity ceiling in Unrestricted; switching back to
Guarded reaches the same running containers, and cancellation still stops only
the owned containers. Explicit remote Docker endpoints, contexts or custom
cgroup parents are respected in Unrestricted and are outside this local policy.
Docker builds/Compose and pre-existing external services are admitted without
these wrapper restrictions in Unrestricted; they are not retroactively adopted
into the local parent's resource limits when Guarded is selected.

GPU/device/privileged containers, unowned-container starts, Docker builds,
Compose, image downloads/imports and alternate endpoints are refused before
dispatch: their containment is not qualified by this slice. Use already cached
ordinary images. This CLI is an integration guard, not a security sandbox against
code deliberately calling a daemon socket or `/usr/bin/docker` directly. A remote
or already running embedding/model server is not made CPU/GPU-limited by a client
calling it; such a server requires its own qualified resource limit.

`evals/windows/job.cs` retains each evaluation's original unnamed lifetime job and
adds a common named CPU-budget parent when telemetry arguments are supplied. Both
jobs are assigned atomically at process creation. Closing one evaluation does not
kill its peers. In Guarded mode, missing/invalid/stale telemetry refuses initial creation. During accepted work,
a short observation gap reduces the private CPU rate; expiry of the original
recovery deadline closes that evaluation's job,
including detached descendants. High
CPU temperature lowers the private job's CPU rate and continues execution.
Unrestricted skips these sensor checks before creation and throughout execution,
and permits 100% of system CPU capacity. The helper is compiled from the harness
sources independently of the Berry desktop package: an existing package and frozen
harness can run through the installed host. Direct launches outside that host are
outside its admission boundary. Existing old OS processes cannot acquire new code;
delivery verifies their retirement before claiming adoption by all active work.
CPU rate containment is not a GPU power limit.

## Evidence and retention

The optional [Windows temperature widget](widget/README.md) shows current CPU/GPU
readings and the last 30 minutes in a compact native window. Its process-bound
heartbeat can keep the sensor task alive while the window/tray app is open,
including when no workload host is running. Closing it ends that extra lifetime.
The widget does not acquire work. Its policy switch publishes the shared mode;
the workload owners apply the corresponding limits.

The Windows collector uses the existing Lenovo
`LENOVO_OTHER_METHOD.GetFeatureValue` CPU/GPU temperature and fan sensors. It runs
every two seconds during the host session and the 30-second tail, or while the
explicitly opened widget is alive. Host-backed rows
contain UTC time, sensor validity, original OEM values, session/job identities,
CPU quota, Linux cgroup accounting, available memory/PSI, and the largest observed
Linux/Windows process CPU deltas. Package watts and CPU throttle reasons are not
available from this source; no values are fabricated. Widget-only rows contain
temperature/fan readings without the host or process census. No periodic `nvidia-smi`
poll wakes the GPU.

The installed journal is
`C:\Users\LEGION\AppData\Local\BerryDiagnostics\workloads`.
`events-*.jsonl` retains admission, cancellation and final job counters;
`windows-*.jsonl` retains temperature/resource samples. Individual files rotate at
8 MiB. Age/size retention removes closed logs after seven days or to stay within
64 MiB, retaining a write margin and the current journals. Temperature publication is independent of process census, retention and journal
flush. One diagnostic worker consumes a bounded queue of sixteen observations;
when it falls behind, oldest diagnostic rows are dropped and the count is exposed
in subsequent samples. Sensor timestamps are never refreshed by this handoff.
The worker flushes every retained row; a sudden power loss may still lose the final in-flight sample. Only
this dedicated directory's JSONL files are rotated. Evidence copied into an
evaluation artifact directory is not part of that retention policy.

There is no boot trigger or 24/7 polling. A failed host heartbeat stops the Windows
task after 15 seconds unless the opened widget still owns a fresh process lease;
the task's independent maximum lifetime is 12 hours. The widget can start the
same task again on demand after its readings expire. Losing that
task fails admission closed. It does not silently disable the guard.

## Installation and validation

Run `python3 evals/host/install.py` as the development user inside WSL. It installs
root-owned Linux helpers and fixed systemd units, the user config at
`~/.config/berry/workloads.json`, and an elevated on-demand Windows task named
`BerryWorkloadTelemetry`. The task executes only its fixed administrator-owned
script in `C:\ProgramData\BerryWorkloads`; installing it requires Windows UAC.
The Linux service itself runs as the ordinary user. The installer preserves the
previous npm configuration in `~/.config/berry/npmrc-before-workloads` and refuses
to replace a different existing `script-shell`.

Other hosts without the config retain their existing runner behavior. This
collector is qualified only for this Lenovo WMI implementation. Do not install it
on a different host and interpret a missing sensor as permission to run.

Policy/retention/Docker refusal checks run through
`npm test -- tests/workload-host.test.ts`. Dated real Linux cgroup/container and
Windows lifetime/fault receipts are in `artifacts/thermal-host-2026-10-10/`.
The CPU policy correction, recorded-trace replay and Windows parity/lifetime
checks are in `artifacts/thermal-policy-correction-2026-10-10/`. The original
80 C cancellation evidence remains unchanged; replaying its recorded temperatures
does not predict the temperatures or result of a new physical run.
The correction passed 14 policy/retention/container checks, both typechecks and
the 499-file architecture check. All 180 recorded readings avoided CPU cancellation
under the revised policy. Eight synthetic traces matched the Linux and Windows
cancellation decisions; actual idle Windows children survived brief 80/85/97 C
fixtures and were closed, including detached descendants, by the sustained 95 C
fixture after 30 seconds. These are synthetic receipts, not hardware heat trials.
The full root suite has not been rerun as part of this correction.
The later user-requested relaxation is retained separately in
`artifacts/thermal-tuning-followup-2026-10-10/`: immediate 100 C cancellation became
15 seconds of confirmed heat, with immediate 103 C and sustained 95 C protection;
IO pressure no longer cuts CPU, and fractional quotas allow shared slots. This
policy reported `policyRevision: 4` in host receipts. Historical artifacts retain
their original policy and outcomes. Recorded-trace comparisons do not establish
how a cancelled workload would have heated the laptop had it continued.
Seventeen Python checks passed, and thirteen synthetic temperature traces matched
the compiled Windows helper. Idle Windows descendants survived a brief 102 C
fixture, and were terminated after the 100 C/15-second and 95 C/30-second windows.
The focused root check passed both typechecks and the 499-file architecture check.
The subsequent explicit user correction removes all CPU-temperature cancellation
at or below 100 C, including the earlier 95 C/30-second rule. Revision 5 retains
the 15-second window strictly above 100 C and immediate cancellation at 103 C.
Admission/backoff, sensor freshness and GPU rules remain independent. The bounded
boundary, Linux/Windows parity and lifetime evidence is retained separately in
`artifacts/thermal-cpu-100-2026-10-10/`.
Twenty policy/client/retention/container checks and the focused root check passed.
Twelve synthetic traces matched the Windows helper, including an hour at 100 C
without CPU cancellation. An actual idle child completed normally after 38 seconds
under fresh 100 C fixtures; a 101 C fixture cancelled its child after the 15-second
window. Both paths cleaned up detached descendants. These are synthetic sensor
receipts, not a physical sustained-temperature trial.
Algorithm source changes take effect in a new host process; numeric parameter edits reload live. Do not interrupt admitted jobs
to replace a policy. An updated client waits before submitting work to an older
running policy, so that host can drain its existing queue and retire naturally.
Nested commands already inside a workload inherit its admission and do not wait
for their own host to retire. The ordinary on-demand start then loads the installed
policy. Windows helpers are compiled by source digest; a previously
captured evaluation snapshot retains its earlier helper and must be refreshed
through its ordinary preparation path to use the new one.
Revision 6 follows the user's explicit choice to reduce CPU load and continue
work instead of cancelling on heat. It replaces both critical CPU cancellations
with quota reduction and permits serial queue progress at a warm idle host.
Sensor validation, the independent GPU limit, explicit cancellation, operation
deadlines and descendant cleanup remain in force. Its bounded synthetic and
Windows lifetime evidence is retained in `artifacts/thermal-continue-2026-10-10/`.
The earlier study and small one/two-CPU measurements remain in
`artifacts/thermal-harness-study-2026-10-10/`. Neither software guard nor a passing
short trial establishes repair of the laptop's BSOD/hardware cause.

Revision 11 (2026-10-12) removes the GPU threshold and its cancellations from
both operating systems. GPU is observation-only, including missing/invalid
readings. This supersedes the GPU rules in the historical revisions above.
The one thermal action remains CPU backoff strictly above 105 C; bounded CPU
sensor recovery, resource limits and operation lifetimes retain their owners.

## Cache retention and disk space

`limits.json` also owns the `storage` policy. Revision 9 extends the schema;
CPU/GPU, pressure, admission and thermal behavior are unchanged from revision 8.
An existing revision-8 owner finishes its accepted work before normal retirement;
new clients wait for that retirement. Do not restart it to activate this schema.

`python3 evals/host/apply-policy.py --install-code` installs the maintenance code
and enables `berry-storage.timer`. The timer runs every five minutes while Ubuntu is running,
with a 25% CPU cap inside the workload slice, idle IO priority, 512 MiB memory
and a 30-minute run bound.
It does not keep the temperature collector alive. Reapply the installer after
changing timer/service resource parameters; cleanup parameters are read each run.

`npm run workload:cleanup` previews eligible caches; add `-- --apply` to delete
them. The installed maintenance service has already been exercised on this host.
Its reports under `~/.local/state/berry-workloads/storage` retain seven days,
at most 8 MiB total and 1 MiB per report. Preview performs no cache deletion.

- Windows preparation and maintenance share a kernel file lock. Experiments,
  nightly runs and predecessor trials pin exact artifact identities through
  `retainDesktop`; active cached processes protect their own artifacts too.
  Unrelated old builds remain eligible. Unknown/older leases conservatively
  protect the whole cache until their original owner releases them.
  The cache keeps eight recent generations, never evicts a selection used within
  six hours (longer than the four-hour queue allowance), and expires unused
  generations after three days. Active protection takes priority over retention.
  Reuse refreshes the timestamp. Valid manifest identities and non-linked cache
  directories are required. Retired caches leave the lookup namespace atomically;
  unfinished deletion is retried only in the dedicated `desktop-trash` directory.
  Each pass starts at most eight cache evictions and stops starting deletions after
  30 seconds; an already-started filesystem deletion is allowed to finish.
- Docker prunes unused build cache older than 24 hours toward a 4 GiB budget.
  Old immutable Berry image tags expire after seven days while the newest two
  per repository remain. Every container reference, including stopped containers,
  protects its image; removal never uses `--force`. Containers and volumes are
  not pruned. The one-time cleanup also removed unused downloadable benchmark
  images; automatic maintenance does not evict that broader image collection.
- When installed, uv prunes its own unused download cache using `cache prune --ci`
  and its own in-use checks, without `--force`.
- A closed isolated desktop session immediately removes its derived HTTP/shader
  caches. A native Windows sweep retries old completed trials, excluding paths
  referenced by live processes. Machine data, credentials, logs and workspace
  files are never part of this cache selection.
- Once every native evidence object has been verified and durably collected,
  the collecting Evidence owner retires the duplicate native objects. It keeps
  the original index and a receipt pointing to the retained destination. Failed,
  partial and unsealed transfers preserve their original objects.
- Windows WSL crash dumps older than five minutes are deleted, including old
  compressed copies and archival temporary files. The user explicitly chose
  deletion on 2026-10-12: do not recreate compression or retention of crash bytes.
  `storage-files.ts` limits the sweep to recognized regular files in `wsl-crashes`,
  with a 30-second pass budget. Recent files and links are excluded. Textual crash
  analysis and test failure reports remain; crash deletion is not a crash repair.

Registered projects also expire generated desktop packages, staged runtimes,
renderer exports and downloaded Node/browser archives inside old source captures.
`snapshot.json` must identify the
exact directory, and none of its captured input paths may fall under an output
being removed. The existing minimum-age and per-pass time budgets apply. Live
process paths, qualification leases and build-stage leases protect current work.
The timer registers its source project; `npm run workload:cleanup` discovers the
current Berry project, and `--project <path>` adds an explicit project when run
elsewhere. Reports list every retired output. Missing builds must be rebuilt;
their old passing receipts do not certify an artifact that was removed.

Captured inputs, original test reports, machine History,
profiles, model stores, installed dependencies, `C:\Berry` and Docker volumes
remain outside automatic cleanup. Output retention is not deletion of an entire
source capture or an age-based sweep of the `artifacts/` tree.

Linux free space and Windows free space are different measurements. This host's
non-sparse ext4.vhdx retains its allocation after deletion and online TRIM.
`compact-wsl.ps1` previews the registered VHD and, with `-Apply`, compacts it only
after Ubuntu has stopped. It never stops WSL itself and is not scheduled.
The Windows copy and desktop shortcut can be used after ending active work.
Microsoft documents that [compact vdisk requires a detached or read-only VHD](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/compact-vdisk).
Do not replace offline compaction with zero-filling or undocumented sparse-file
changes on this laptop. Cleanup/installation evidence is retained under
`artifacts/disk-cleanup-2026-10-11/`.

## Primary-source basis

The shared admission pattern follows the [GNU Make jobserver](https://www.gnu.org/software/make/manual/html_node/Job-Slots.html)
and [CTest resource allocation](https://cmake.org/cmake/help/v4.1/manual/ctest.1.html).
OS enforcement uses [Linux cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html),
with [PSI](https://docs.kernel.org/accounting/psi.html) as a separate contention
signal. Windows uses [nested jobs](https://learn.microsoft.com/en-us/windows/win32/procthread/nested-jobs)
and their [CPU rate control](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_cpu_rate_control_information).
The OEM sensor IDs are independently visible in
[Lenovo Legion Toolkit's implementation](https://github.com/BartoszCichecki/LenovoLegionToolkit/blob/master/LenovoLegionToolkit.Lib/Controllers/Sensors/SensorsControllerV3.cs).
The temperature thresholds are this host's conservative policy, not values
prescribed by those scheduling specifications.
