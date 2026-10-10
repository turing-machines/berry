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
remain available without acquiring a workload slot. Existing Windows UI/device
leases still apply independently.

## Capacity and thermal policy

The installed configuration starts at one logical CPU of aggregate WSL execution
time. Sustained readings below 80 C allow another 0.5 CPU every 20 seconds while
work is pending, up to three. A separate shared Windows Job Object reserves at
most one logical CPU across all guarded desktop evaluations. The maximum combined
CPU allowance is therefore four logical CPUs; no affinity mask is imposed.
These are conservative development defaults, not a hardware safe-temperature
rating or a permanent recommendation for every host.

CPU temperatures of 80–85 C do not cancel work, reduce its quota or prevent
admission. At 90 C new work waits; after ten seconds of continuous readings at
least 90 C the common CPU quota halves, at most once every ten seconds. Ordinary
thermal backoff bottoms out at one CPU so a running test remains usable. Admission
reopens after ten seconds continuously below 85 C; this hysteresis avoids toggling
on every sample. Growth still requires continuous readings below 80 C.

CPU temperatures up to and including 100 C never cancel running work, regardless
of duration. CPU cancellation requires readings strictly above 100 C continuously
for 15 seconds, or an emergency reading of at least 103 C. Shorter excursions
invoke admission/backoff without cancellation. Returning to 100 C or below resets
the duration timer. Duration uses fresh
sensor timestamps: repeated receipt polls and gaps
over six seconds cannot establish continuous heat. The Windows helper applies
the same CPU cancellation rules independently. The Intel Core Ultra 9 275HX
[maximum operating temperature is 105 C](https://www.intel.com/content/www/us/en/products/sku/242293/intel-core-ultra-9-processor-275hx-36m-cache-up-to-5-40-ghz/specifications.html).
Intel explains that even sustained high temperatures can be normal, depending
on design and workload, in its [temperature FAQ](https://www.intel.com/content/www/us/en/support/articles/000005597/processors.html).
Our duration limits and 103 C emergency limit are provisional host policy,
with a two-degree emergency margin to that CPU specification; they are not an
OEM recommendation, a measured BSOD boundary, or proof that other laptop parts
are safe. The OEM WMI reading is not qualified as the hottest core's DTS value.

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
The separate GPU policy is unchanged: an available GPU reading at
least 78 C cancels active work. The CPU specification does not qualify a GPU
temperature increase. A CPU sample missing/stale by more than six seconds also
cancels active work.
GPU zero is unknown, not a zero-degree reading. Fresh receipts must match the
current host session. Windows helpers independently check that receipt.

Every Linux invocation gets a separate descendant cgroup, a 6 GiB memory ceiling
and 1,024-task ceiling. The common slice has a 12 GiB memory ceiling, 1 GiB swap
ceiling and 2,048-task ceiling. On cancellation the host requests termination and
then kills remaining descendants after five seconds. Final systemd cleanup also
stops containers bearing this host's reserved workload label. A fixed privileged
shutdown fence kills remaining container scopes in this private slice even if
the Docker daemon is unavailable; it does not act on other slices.

The Node test runner keeps its existing maximum of eight files; a guarded run
chooses its lower worker count from the initial admitted allowance. The OS quota
changes while it runs. Individual Node file concurrency is not resized mid-run.
Independent invocation slots round fractional allowances up: 1.25 CPU permits two
jobs to share that 1.25 CPU, and 2.25 permits three to share 2.25 CPU. At most three
jobs run under this host's three-CPU ceiling. This changes admission, not the OS
CPU budget. Temperature and memory/pressure admission conditions still apply.
Low utilization alone never authorizes growth.

## Containers and Windows

The guarded PATH provides a Docker CLI that admits new `run`/`create` containers
only on the configured local systemd/cgroup-v2 daemon. It adds the common slice,
an exact invocation label and `--pull=never`. `start` and `exec` require that exact
owned container. The wrapper derives identity from its actual cgroup even when a
component strips environment variables. Completion stops only labelled containers
owned by that invocation.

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
kill its peers. Missing/hot/stale telemetry refuses creation or closes that
evaluation's job, including detached descendants. This is CPU rate containment,
not a GPU power limit.

## Evidence and retention

The Windows collector uses the existing Lenovo
`LENOVO_OTHER_METHOD.GetFeatureValue` CPU/GPU temperature and fan sensors. It runs
every two seconds only during the host session and the 30-second tail. Each row
contains UTC time, sensor validity, original OEM values, session/job identities,
CPU quota, Linux cgroup accounting, available memory/PSI, and the largest observed
Linux/Windows process CPU deltas. Package watts and CPU throttle reasons are not
available from this source; no values are fabricated. No periodic `nvidia-smi`
poll wakes the GPU.

The installed journal is
`C:\Users\LEGION\AppData\Local\BerryDiagnostics\workloads`.
`events-*.jsonl` retains admission, cancellation and final job counters;
`windows-*.jsonl` retains temperature/resource samples. Individual files rotate at
8 MiB. Age/size retention removes closed logs after seven days or to stay within
64 MiB, retaining a write margin and the current journals. A collector flushes
every row; a sudden power loss may still lose the final in-flight sample. Only
this dedicated directory's JSONL files are rotated. Evidence copied into an
evaluation artifact directory is not part of that retention policy.

There is no boot trigger or 24/7 polling. A failed host heartbeat stops the Windows
task after 15 seconds; its independent maximum lifetime is 12 hours. Losing that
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
Source changes take effect in a new host process; do not interrupt admitted jobs
to replace a policy. An updated client waits before submitting work to an older
running policy, so that host can drain its existing queue and retire naturally.
Nested commands already inside a workload inherit its admission and do not wait
for their own host to retire. The ordinary on-demand start then loads the installed
policy. Windows helpers are compiled by source digest; a previously
captured evaluation snapshot retains its earlier helper and must be refreshed
through its ordinary preparation path to use the new one.
The earlier study and small one/two-CPU measurements remain in
`artifacts/thermal-harness-study-2026-10-10/`. Neither software guard nor a passing
short trial establishes repair of the laptop's BSOD/hardware cause.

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
