# Machine reset

## Reset latency investigation and delivery (2026-10-13)

The reset changes are merged into main. The combined installed-runtime capture
`31d46dffb7af57848560bee0ea0cc085e20e7c63466910888ed869480942c6a3`
at `757d51d4` passes both typechecks, architecture, 216 selected tests with one
platform skip, and all three actual Windows desktop journeys. Artifact
`89a366b20e8a754f71cba87ebabd1bfd104821c4b33ab63c69a6d5c6141893a1`
is rebuilt, installed and verified running. The separate main integration passes
59 targeted tests and its root typecheck. Existing main compiler/Tool naming work
and dirty drafts remain intact; the delivery preserves the previously installed
runtime vocabulary. Each cohort's real predecessor fixture tests its own exact
accepted contracts. No full-platform pass is claimed.

On the same exported Windows profile, offline Reset fell from 9.41 s to 3.30 s.
Actual packaged controlled Reset took 3.10 s; the service-recovery/repeated cases
took 3.70/3.96 s. On identical fresh Linux configurations, native construction
records shrank from 6,234,998 to 1,441,023 bytes, interface copies fell from 15 to
zero, and measured reset operations fell from 3.87/4.00 s to 1.86/1.81 s.
These are individual bounded observations, not a universal latency guarantee.
The installed user's machine was never reset: all 3,647 values, original
preparations, instances, agents, permissions, configuration, secrets and Usage
remain exact at History revision 27895 and generation 27481.

Cold application startup remains a distinct cost: the final installation took
about 28 s to connect, including about 13.4 s before runtime logging and 8.82 s
binding configured components. The ordinary Reset loop stays in its runtime;
neither that cold launch nor a reset of the real user's profile is claimed as a
3-second measurement. Native component opening and durable writes remain real
costs. Original fixture errors, the pre-existing Node/WSL SIGSEGV and an early
post-install observation before the listener opened remain retained evidence.

The installed `f542cc76` trace took about 22 seconds even with little chat
activity. Erasure itself took about 60 ms. The expensive work was retaining
configured immutable content, releasing native helpers, contacting process
owners and reopening the configured assembly. Message count did not describe
the retained workload: the observed five-agent configuration retained 423
values in an approximately 10.9 MB packed commit.

The retained values total 10,821,765 bytes. Of those, 8,466,544 bytes belong to
native routine construction records. Their `codeInterfaces` fields contain
6,778,400 bytes: 35 copies of five interface catalogs whose unique representation
is 896,877 bytes. This was derived duplication, not user settings. New native
preparations no longer serialize those per-routine catalogs: the captured Tool
reader already owns their exact targets and permissions. Binding computes that
reader projection once per composition. Original preparations retain their
original descriptions and Target identities; the ordinary reader still checks
their contracts. Reset never silently recompiles or rewrites accepted programs.
The real predecessor fixture and the same permitted invocation qualify both
representations, including refusal of a changed Tool contract.

The corrected ownership rules are:

- SQLite owns one disposable parsed-record window and reusable read statements.
  Reading one addressed value no longer reparses a packed JSON commit each time.
  The window is bounded at 64 MiB, matching the ordinary bundle allowance, and
  clears on generation replacement and close. Original durable records, canonical
  JSON spelling, hashes, read-only snapshots and writer exclusion are unchanged.
- Assembly selects and validates its retained declaration before Control is
  constructed. Component binding consumes that same declaration; absent initial
  packages are exported only when actually needed. The desktop host compiles its
  distribution default once per host lifetime. Reset retains the selected source.
- Reset uses one content-capture implementation for live shutdown and interrupted
  recovery. Restoring subsequent State batches does not hash or admit the entire
  retained closure again. The shared immutable boundary validates restored
  values once before repeated address/admission operations. Durable intent and
  custody fences remain mandatory.
- A foreign Computer persists its exact cleanup route before process acquisition,
  not during discovery. An unused component creates no process-cleanup obligation.
  Previously recorded routes still receive ordinary authenticated cleanup.
- Native helper shutdown joins admitted callbacks and output. Its one-second
  forced-exit deadline bounds incomplete work; it is no longer a mandatory delay
  for an idle helper. Transport loss never fabricates a durable process outcome.

`reset.selection`, `reset.content`, `reset.prepared`, `reset.processes` and
`reset.restored` report monotonic durations and bounded metadata. Assembly logs
separate source selection, component binding and installation initialization.
No payloads, credentials or arbitrary process output enter these records.

The maintained `scripts/reset-profile.ts` writes CPU profiles, operation timings,
FileStore read counts/bytes, event-loop delay and exact-preservation assertions.
Run it through the workload owner with an output directory and optional immutable
source root. An optional fourth argument is a History export: that mode restores
only a disposable copy, performs offline Reset and never binds components,
resumes calls or dispatches inference. It accepts no existing machine directory.
Actual desktop acceptance lives in `evals/suites/reset-lifecycle.json`.

An unchanged observed export took 5.76 s with the original storage implementation
and 1.62 s with the corrected implementation on Linux. The Windows original took
9.41 s; the first qualified correction took 3.90 s, including 1.37 s of retained
closure capture, 0.45 s durable intent and 1.05 s restoration. These are isolated
storage/lifecycle measurements, not installed-client
readiness claims. A first 8 MiB read window still missed the real configuration;
that insufficient candidate and its 7.06 s result remain evidence. Original
fixture failures and a Node/WSL SIGSEGV also remain retained. Final packaged
results and delivery identities belong in the task's `verified.json` receipt.

Evidence: `artifacts/reset-lifecycle-2026-10-13/`. Profiling follows Node's
[Inspector CPU profiler](https://nodejs.org/api/inspector.html); the disposable
read representation uses SQLite's [JSONB](https://sqlite.org/json1.html#jsonb).

Earlier delivery (2026-10-11 01:57 UTC): the reset rewrite and silent loading UI
are installed and verified running in artifact
`5f132227933c1a993669a2c076311d8a6ac0a221151810d6cc13656e5c847880`.
Account, configured components, all four agents and existing user state are
preserved. Read [the rewrite qualification](RESET_REWRITE_2026_10_11.md) for final
source, packaged journeys, inherited evidence and the deliberately scoped release;
earlier dated results below remain historical.

This document owns the desktop whole-machine reset boundary. Entity and lifetime
meanings come from [Terminology](TERMINOLOGY.md) and [Lifecycles](LIFECYCLES.md).
The reset rewrite is being qualified on 2026-10-11. Historical verification
records are not acceptance of a later source or installed artifact.

Reset is an explicit destructive owner operation, separate from cancelling an
execution or clearing a client view. Settings requires a second confirmation.
It stops admission, closes the machine and joins original host cleanup attempts.
An unavailable old process owner is retained as private cleanup evidence outside
the active namespace; it cannot prevent publication of the new generation.
Reset replaces retained History and removes the dedicated workspace contents. The desktop host
then builds its configured assembly against the fresh History generation. A
configured startup agent may start under that new configuration.

Machine identity and configured setup survive: the selected assembly source,
reviewed execution limits, component and agent selections
and package content, configuration overrides, host permissions, exact secret references and
custody namespace, consumed credential-import receipts, and the account connection.
Removed agents and removed or disabled components stay removed or disabled.
Selected behavioral preparations retain their exact Targets, captured implementation
inputs, permissions and connections. Pending selections remain pending with their
original configuration. Reset erases unselected preparations, application data and
execution/UI/service/schedule records. Attached content and files in the dedicated workspace
are removed, except immutable content referenced by retained setup.

The retained assembly content survives through the same Reset intent and History
closure as component packages. New distribution defaults cannot replace its
reviewed limits or reinterpret a technical entry as a public agent. Desktop
preferences, browser profile and secret-store files outside History/workspace
remain. The machine rebuilds from its current saved configuration; the initial
assembly initializes only absent selections. It never replaces a retained selection
or removal. Configured agents reopen against retained connections without requiring
environment keys again. Retaining the
complete consumer configuration avoids pairing an existing key with a different
endpoint. Defaults cannot replace existing selections or widen retained host
permissions. Pending credential imports refuse erasure because their original
State-version fence cannot be rebound to the new generation. Settled import
receipts stay consumed; reset cannot resurrect a deleted credential from the
environment. Component operational data in the erased workspace is not retained.

The account keeps its exact origin, original subject/account/machine/enrollment
identities, saved per-origin records, secret references and Berry Vault selection.
Reset never logs out, deletes the Cloud account, removes another machine or
registers a replacement enrollment. Fresh session validation remains mandatory.
Unsupported account custody refuses erasure. The account owner defines its
projection in [Berry Account](../composition/CLOUD_ACCOUNT.md#custody-and-recovery).
`retainMachineSetup` composes it with existing component, Installations and Secrets State; it
adds no second configuration or credential store. [Secrets](SECRETS.md) owns
custody and reference semantics.

Installations projects only current selections and their referenced accepted
preparations into the existing Reset intent. Their captured implementation inputs
follow History's existing content closure; no bindings are activated during capture.
Acceptance is restored before membership. Ordinary loading still validates complete
Targets and authority; reset cannot repair a changed implementation by selecting a
newer same-name one. Readiness remains an observation, separate from configuration.

Resource cleanup follows its owner: an owned browser context closes, whereas a
borrowed CDP connection disconnects without deleting external pages. The desktop
guest owner also retains tabs across backend disconnect; reset currently has no
separate operation that closes those guests. Browser-profile preservation must
not be described as guaranteed tab closure. Originals elsewhere on the user's
computer and external services are untouched. This is not a promise of forensic
erasure from backups, storage hardware, provider records or websites.

## Owners and ordering

`Server` exposes `POST /reset` only when composition injects a reset callback.
The request contains the `generation` previously observed through `GET /machine`
and requires the existing trusted-owner bearer and origin checks. A stale
generation is rejected. Reset is not an agent Tool.

Desktop composition supplies the callback for its dedicated machine directory.
The standalone server accepts an arbitrary project workspace and does not expose
reset: starting a server does not grant permission to erase that directory.

1. Persist `reset-pending.json` with the machine ID and observed generation,
   before acknowledging HTTP 202. Reject further admission.
2. Close the old server and machine, abort active work, and join component and
   host-owner cleanup.
   Ordinary shutdown still reports cleanup failures. An accepted Reset records
   them privately and continues with generation disposal and replacement.
3. Complete the pending reset while holding the SQLite writer lock. Capture the
   existing owners’ current setup and its referenced content after accepted writes
   settle, before closing History. A normal live reset never reopens or decodes
   discarded History to rediscover configuration. An interrupted request without
   capture still obtains and validates its setup from the original history. Credential values stay in
   their original custody and are never copied into the intent or History. Refuse
   a workspace root replaced by a symlink.
   Ask `ProcessOwners.erase` to assess its private evidence and stop surviving original owners.
   That owner validates record identity, version, shape, bounded files and absence
   of symlinks or pending starts before contacting any owner. A live original
   endpoint is authenticated with its captured identity; Reset issues only stop,
   joins completion and checks the durable terminal journal before deletion.
   The validated inventory retains identities and completion flags, not all old
   output pages. Independent stops run in batches of at most eight and all dispatched stops
   are joined, including on failure. No process is launched or identified by a
   guessed PID. Temporary observers are released on refusal. Reset does
   not interpret native journal fields or boot an unavailable component. Unknown,
   conflicting or incomplete records refuse physical-cleanup confirmation. Reset
   moves their original evidence into its private reset-discard generation; it
   does not interpret uncertainty as termination or reopen that evidence as new work.
   Foreign Windows/WSL execution retains its original scope locator under
   `<machine state>.host-processes` before admitting a process. The supplied
   HostComputerResource owns these bounded locators; they contain neither native
   credentials nor another process-status journal. They survive component removal.
   Reset asks the original native ProcessOwners to assess and erase its private
   evidence through that exact OS/account route. An unavailable host, changed
   native directory/principal or unconfirmed termination preserves the original
   locator and diagnostics outside the new generation instead of blocking Reset. Linux private
   journals are stored on the Linux filesystem rather than relying on DrvFS's
   translated Windows permission bits. Reset never deletes the harness's own
   account profile, software or native session history.
   Remove confirmed owner journals; retire uncertain evidence separately. Move
   immediate workspace entries into private disposal directories in bounded
   batches, keeping the original workspace root and therefore its exact Tool
   authority. Do not traverse discarded directory contents on the publication
   path. Replace History with a small database containing a fresh empty origin;
   recursive workspace reclamation follows asynchronously.
   Restore the retained selection through ordinary State commits in the new
   generation. The initial History anchor remains empty.
4. Remove the pending marker only after restoration, then rebuild the assembly, installed components and
   server.
   Keep the same endpoint and bearer during this in-process restart.

Startup completes a pending reset before opening components or admitting work.
When the retained setup was already durably captured, History's existing erasure
boundary checks the exact original next revision under the writer lock. Recovery
captures the reviewed machine, generation and revision before reading storage
boundaries; later caller mutation cannot change the erasure precondition. Recovery
does not decode discarded old payloads again. A changed original head refuses
before cleanup; a newer generation is never erased. Only the resulting small
History is opened for ordinary restoration. An offline request without captured setup must still validate the
original history. Normal live capture reads only current configuration.
A crash before publication leaves the intent pending. A crash after
publication is recognized by the newer generation; startup finishes
the retained State restoration without clearing the newer workspace again.
Partially acknowledged batches are reconciled against their exact values; changed
records refuse replacement. Legacy intents without retained State never re-erase
a newer generation. An invalid
marker fails closed. This recovery covers the owned history/workspace; it cannot
roll back external effects already performed or guarantee termination of a
process detached outside the host's tracked resource lifetime.

## History identity

The origin's sequence is the generation. Initially it is zero. Reset creates an
empty origin at the previous history's next sequence, preserving `machineId`.
Subsequent sequences remain contiguous and monotonically increasing. The new
origin has `previous: null`; no retained edge points into erased history.
Execution and call IDs therefore never repeat after reset. Historical revision
queries are restricted to the retained generation.

The SQLite adapter holds an exclusive transaction on a stable sidecar database
through data-file replacement. The data database cannot supply that exclusion
across its own rename. A staged database contains only the validated new origin;
a flushed intent pins its sequence, exact original head hash and canonical origin.
Recovery validates both files and the original boundary before continuing the
same replacement. Readers cannot complete a pending replacement. A second writer
is refused even when the active data filename is temporarily absent. Process-exit
recovery is covered at each publication boundary; it is not a claim of universal
power-loss or filesystem guarantees. Retired data-file reclamation is asynchronous,
with cleanup failures retained as private diagnostics. Reset is logical erasure,
not forensic overwriting of storage devices, snapshots or external copies.

## Client reconciliation

The client submits the destructive request once, then observes the machine until
a newer generation appears, with a 60-second bound. A lost acknowledgement does
not trigger another POST. On the same-host desktop, its existing process observer
continues after the first readiness message and records Reset/restart phases.
These phases remain internal observations. The loading screen presents only the
Berry mark and an accessible indicator, with no stage text or elapsed timer.
A terminal host failure ends the wait immediately with its redacted cause,
without clearing drafts or pretending a new generation was observed. Other
clients retain bounded HTTP reconciliation. The process observer is presentation
evidence, not another durable reset state or retry owner. The client clears the local draft, pending input, attachments
and transcript when the new generation is confirmed. Open work selection and
view-scoped generation state are discarded; the main view opens fresh Home.
Reset does not present a separate Reconnect action. On reconnect, a saved
execution older than the retained origin also invalidates its local draft and
receipt. Preferences have separate storage keys.

Legacy references checked: `berry/composition/runtime.ts` reset lifecycle,
`berry/server/server.ts` generation check, `berry/adapters/computer/host-computer.ts`
workspace cleanup, and `berry/clients/desktop/main.cjs` browser sign-in retention.
These supplied behavior and failure history, not dependencies.

Controlled witnesses are in [reset.test.ts](../tests/reset.test.ts). Installed
desktop acceptance is separate from these storage/HTTP/client tests.

## Verified implementation

### Surviving process cleanup and bounded recovery, 2026-10-10

The observed blocked Windows startup had an already captured reset intent and
two live original WSL process owners. Completing their authenticated original
stop requests allowed that same pending reset to finish in 2,046 ms. All 47
retained State entries, 203 retained content values, Secrets custody and host
configuration matched. No second reset request was submitted. The running
predecessor subsequently exposed a connected account and available selected
agents; this operational recovery is separate from candidate qualification.

The source changes above passed 62 focused Linux tests, both typechecks and the
512-file architecture check. Disposable 16 MiB and 129 MiB histories plus 10,000
small records passed first-reset and durable-intent recovery checks. Timing
comparisons across the before/after runs are confounded by shared laptop load and
different GC conditions; they are not a controlled speedup claim.

The corrected Windows cohort passed 60 checks with two explicit privileged-file
symlink checks skipped. Native stress measured 1,707 ms for a 129 MiB first reset,
1,391 ms for captured-intent recovery, and 460/178 ms for 10,000 small records.
A real Windows-to-WSL original-owner cleanup completed in 1,756 ms with no relaunch.

A further account correction distinguishes refusal of the machine credential from
human-session expiry. All 45 account tests pass; machine refusal preserves verified
entry while actual human revocation closes it. The user confirmed operational
recovery after one ordinary Resume of the exact retained proposal. The original
cause of the prior human-session deletion is not established by retained logs.

The first fully qualified account/reset candidate is
`73fc20e9332a68e7f208da005ff9c07d79c2fe294ebf53f2c12e36742eb6e9b6`,
from source `692b730a739a773f4f1a9ff735bb69d1e1822d021a69dff385c5ad3876400c5c`
on base commit `045511e78cb7ec977d1bac116c00dc7e670593f7`.
Three packaged journeys passed: controlled account interruption, machine-credential
refusal and other-machine preservation (`/tmp/berry-eval-AZbJDn`); configured-agent
retention and stopping an original native process without relaunch, 4,142 ms to
editable Home (`/tmp/berry-eval-WM4hIs`); and a separate real Dev Cloud account with
three OpenRouter replies across Reset and credential-free desktop restart, followed
by explicit logout/relogin (`/tmp/berry-eval-D9G2vT`). The latter reached editable
Home in 3,525 ms. Both original histories were audited: six completed calls, no
failed calls or resource retries. Transport refusals only occurred while the
explicit server switch/reset had closed its old listener; all requested replies
were retained and displayed correctly. These timings describe these finite trials.

The concurrent account and component changes required combined rebuilds. The final
artifact `269e5ec77bcc0e4777af295c6a4b6e7164ce25531078c9501e273f6bc5ed10ca`
was built locally from source
`7961e360b43eac0bb6459b6ea02876f2a2a915e211c05db7ae8090efffddcb97`,
base `fcb52342` plus the configured-package admission fix in `9125c03b`.
Its three packaged journeys passed. The real account cycle reached editable Home
in 4,657 ms, retained account and enrollment across Reset and restart, and received
three actual model replies. All six calls completed; one initial OpenRouter
transport attempt failed with ECONNRESET and was retained before the existing
bounded retry succeeded. The complete original histories and final rendered feed
were inspected. The controlled catalog journey reached editable Home in 4,929 ms.
Both typechecks and the 512-file architecture check passed on this final source.

Delivery at 22:28 UTC on October 10 retained the intervening Higgsfield task's
ordinary component/agent updates. Immediately before closing, global Control had
zero unresolved calls, Usage zero outstanding operations, and both conversations
waited for input. The user authorized closing Berry; the tray's ordinary Quit
command completed. The standard installer changed three manifest-owned files
under its existing read-only/writer-exclusion transaction. The launched process
and manifest identify the same final artifact. Read-only live verification found
the same account/enrollment, generation 16030, 208 exact Targets, two exact
instances, Home, selections, permissions, Secrets references and Usage. All four
agents were available; Windows UI observation found enabled Home and Message,
without sign-in, setup or startup-error screens. This task did not reset the
user's machine during testing or repeat their conversation requests.

The intervening task's earlier component-removal delivery had already failed the
original Assistant execution. Its explicit current preparation and same-instance
continuation remain retained; successful final delivery does not rewrite that
incident. The new admission check refuses missing enabled configured packages
before installation. It does not certify every retained binding or provide an
atomic live admission handoff; see [Updates](UPDATES.md).

The attempted full root check remains incomplete: the shared GPU guard cancelled
it after 125 completed top-level checks. It was not automatically repeated. A
later intermediate build was interrupted when WSL hung, as the user confirmed;
Windows had not rebooted. Neither event is counted as a passing check or a repaired
hardware issue. Final qualification used the persistent combined snapshot and
three new packaged trials above. These bounded results qualify this reset/account
cycle, not a universal production or sustained hardware certification.
Earlier failed symlink fixtures, obsolete component selection and a credential-free
account-journey setup are retained as failures, not reset qualification.
Evidence and bounded thermal intervals are under
`artifacts/reset-performance-2026-10-10/`.

### Current configuration retention, 2026-10-09

The original failing witnesses in `tests/reset-configuration.test.ts` and
`tests/video-studio-catalog.test.ts` reproduced erased selected agents and removal
tombstones. They now verify exact current selections, selected preparations and
captured inputs, pending connection maps, reviewed limits and permission ceilings,
erased private activity, and successful fresh invocation. Existing custody/import,
interrupted-retention and account tests remain in the affected acceptance.

The rebuilt native Windows journey `video-studio-catalog@2` passed at
`/tmp/berry-eval-Lb04G8/trials/001`. It installs the actual Video Studio with explicit
machine resources, removes Agent Builder, opens the ordinary conversation, resets
through Settings, compares the complete configuration, checks old instances and
drafts are gone, and opens an editable fresh Video Studio conversation. Exact
selected preparation and removed-agent tombstone survive. No model or media
generation is dispatched; credentials are inert isolated fixtures. The first
journey failed during fixture credential intake and remains retained separately
at `/tmp/berry-eval-d0dNm9`; it is not a passing reset witness.

Sealed evidence and logs are copied to `artifacts/reset-agent-configuration/`.
Both TypeScript projects and the 470-file architecture check pass. The affected
40-test run, subsequent 11-test configuration check and 70-test installation/
connection check pass. The final full root run is not green: 1,729 pass, three
fail, six skip, with two CLI child-exit failures in `iteration` and a process-level
failure in `process-evidence`. Both files pass their separate 19-test diagnostic
run. The earlier full run's `connections` process failure is retained too. These
diagnostics do not establish a runtime repair or whole-suite acceptance.

### Original reset implementation

The following is the original 2026-09-25/26 evidence, before the later
State-backed component and secret-reference architecture. It does not verify
preservation of those subsequently introduced records. The current reset owner
is [Reset](../composition/reset.ts); [desktop hosting](../composition/desktop-host.ts)
owns reinitialization. Current configuration acceptance is recorded above.

`npm run check` passed 232 tests and both TypeScript/dependency checks. The reset
witness independently reads SQLite, rejects a live writer and replaced workspace
root, exercises pending-intent recovery, reconciles a lost HTTP acknowledgement,
checks new execution identities, clears drafts and rejects a stale reset.

[Windows acceptance](../clients/app/scripts/reset-live.mjs) passed on the installed
`C:\Berry\Berry.exe` in an isolated profile, with real model responses before and
after reset. It checked confirmation cancellation, removal of history and files,
retained identity/credentials/browser cookie/theme/dock width, closed old tabs,
fresh browser operation and a stale reset request. Native browser drag and
keyboard resizing also passed. Artifacts:
`%LOCALAPPDATA%\Temp\berry-reset-desktop-ZvVGJX\`.

On 2026-09-26, the user authorized a history reset for the ordinary development
profile, whose earlier journal envelope prevented startup. With the desktop
stopped, `FileStore.reset` replaced the retained records with a current empty
origin at the next sequence, preserving machine identity. This operational
history reset kept the workspace, browser data, credentials and host settings;
it did not use the whole-machine reset action described above. The current
`History` reader verified the new origin before startup. Subsequent ordinary
profile acceptance is recorded in [Clients](CLIENTS.md); its artifacts are in
`/tmp/berry-default-reset-0ytfU9/`.
