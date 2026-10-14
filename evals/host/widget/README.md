# Windows temperature widget

A standalone native Windows Forms executable, compiled with the installed .NET
Framework compiler. It runs as the ordinary desktop user and opens a compact,
movable window above other windows. It shows CPU/GPU temperatures and a rolling
30-minute chart; hovering gives a sample's time and values. Minimize hides it in
the notification area; double-click its tray icon to reopen. Right-click toggles
always-on-top. Closing the window or choosing Close exits the application.

The widget reads the existing Lenovo telemetry journal. Sensor freshness, valid
ranges, history bounds and sampling/lifetime parameters come from the same
[host limits document](../limits.json) used by Linux and the Windows collector. Missing GPU readings
(including the OEM zero value) remain unknown. Samples older than six seconds
are not displayed as current temperatures. Graphs leave missing intervals blank.
The window restores its position and pin preference and admits one instance per
user data directory. Opening its shortcut again raises the existing window.

Two visible buttons, **Guarded** and **Unrestricted**, choose the shared test,
evaluation and build policy. A click writes the per-user `workloads/mode`
selection immediately, without elevation or restarting work. Linux and Windows
workload owners read it every 100 ms; evaluator resource waiters check within
250 ms. The current choice survives closing and reopening the widget. Guarded
is the default when no selection exists. Unrestricted removes host admission and
capacity restrictions; process cancellation, command deadlines and artifact
writer exclusion remain. See the [host policy contract](../README.md).

While open, the widget holds a timestamped PID/start-time lease for the existing
`BerryWorkloadTelemetry` task. That collector may run while either the workload
host or the widget is alive. It measures only temperatures/fans when there is no
host; it does not create a workload guard receipt in this mode. Closing the widget
ends its lease; without an active host, collection stops. A crash leaves at most
a 15-second lease, also checked against the original process identity. There is
no startup task or always-on collector. The UI can restart the existing finite
sensor task if its readings expire.

The privileged sensor script stays in the existing administrator-owned
`C:\ProgramData\BerryWorkloads` directory. The window remains unelevated.
Publish the shared policy/collector with `python3 evals/host/apply-policy.py --install-code`
before delivery. The widget installer verifies their hashes and runs its sensor
witness using the ordinary Windows UAC confirmation;
the installer does not stop an active collector or any Berry work. A separate,
bounded sensor witness checks operation without a workload host and termination
when its widget lease ends.

Per-user state is in `%LOCALAPPDATA%\BerryDiagnostics\temperature-widget`.
`history.jsonl` contains only the last 30 minutes (at most 1,800 points), and is
replaced every 30 seconds and at exit. The shared sensor journal retains seven
days within the existing 64 MiB budget, protecting current logs. No other user
files are rotated. The widget uses Windows Forms drawing rather than a browser.

Build the actual executable and validate its model, collector lifetime contract,
and normal/stale/live windows:

```sh
python3 evals/host/widget/build.py
```

This orchestrator requires a live workload telemetry session and wraps each
Windows compiler/check process in the existing Windows job helper. The current
selection controls its CPU budget and sensor requirements; process lifetime
remains bounded in both modes. It does not
queue the Windows compiler behind unrelated Linux jobs.

After reviewing the generated previews, install and open it:

```sh
python3 evals/host/widget/install.py
```

When only the widget/job executable changes, `--collector-receipt <verified.json>`
reuses an earlier collector witness after checking the exact installed collector
and numeric policy hashes. This avoids repeating an unchanged elevated sensor
test while keeping the new executable's delivery receipt independent.

The installer checks final source hashes before copying the executable to
`%LOCALAPPDATA%\Programs\BerryTemperature\BerryTemperature.exe`. It creates
Desktop and Start Menu shortcuts named **Температура Berry**, then verifies the
installed, running application. Build identities, previews, sensor witnesses and
installed/running receipts are retained under
`artifacts/temperature-widget-2026-10-10/`. A relevant later source change requires
another actual executable build. `--output-dir` keeps a new qualification separate
from historical receipts. The installer closes only an earlier copy of this
widget through its normal window-close handler, preserving history/settings.
This is a separate Windows utility; it does not
replace, restart or rebuild the user's Berry application.

Delivery also installs the exact verified `WorkloadJob.exe` under a content hash
in `%LOCALAPPDATA%\Programs\BerryWorkloads`, then atomically publishes its receipt
to `workloads/windows-job.json`. The installed host uses it for both current and
frozen evaluation launchers. Old images are preserved, including while in use.
To publish an already qualified helper independently of the widget window, use
`python3 evals/host/windows_job.py --build <widget-build.json>`.

The shared policy reader keeps its last valid document if an update has missing
fields or malformed JSON. The revision-8 build includes a regression check for
`InvalidDataException`; earlier running widgets could show a WinForms exception
when a required policy field was removed during delivery. A schema/code update
requires rebuilding and replacing the executable; changing values in the current
schema is read on the next tick. Current evidence is in
`artifacts/thermal-policy-105-2026-10-11/widget/`.
