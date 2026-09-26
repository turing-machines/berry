# Machine reset

Reset is an explicit destructive owner operation, separate from cancelling an
execution or clearing a client view. Settings requires a second confirmation.
It stops admission, closes the machine and joins host resource cleanup before
erasing retained history and the dedicated machine workspace. The host then
boots the configured assistant with no prior conversation.

Machine identity, assembly and model configuration, API credentials, browser
sign-ins, appearance and dock width survive. Browser tabs are closed. Admitted
content and installed compositions are retained in History and are erased by
this whole-machine reset; configured startup content is built again. Attachments
recorded in history and files in the owned workspace are removed; originals
elsewhere on the user's computer are untouched. This is not a promise of forensic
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
2. Close the old server and machine, abort active work, and join adapter cleanup.
   Cleanup failure stops the host rather than booting a fresh live machine.
3. Complete the pending reset while holding the SQLite writer lock. Refuse a
   workspace root replaced by a symlink. Delete workspace contents, then replace
   history atomically with a fresh empty origin.
4. Remove the pending marker and rebuild the assembly, adapters and server.
   Keep the same endpoint and bearer during this in-process restart.

Startup completes a pending reset before opening components or admitting work.
A crash before the history transaction leaves the intent pending. A crash after
the history transaction is recognized by the newer generation; startup removes
the obsolete intent without clearing the newer workspace again. An invalid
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

The SQLite adapter replaces rows in one transaction and enables `secure_delete`
for deletion. SQLite documents that it overwrites deleted ordinary-table content
with zeros ([PRAGMA secure_delete](https://www.sqlite.org/pragma.html#pragma_secure_delete)).
This does not extend to filesystem snapshots or external copies.

## Client reconciliation

The client submits the destructive request once, then observes the machine until
a newer generation appears, with a 60-second bound. A lost acknowledgement does
not trigger another reset. It clears the local draft, pending input, attachments
and transcript when the new generation is confirmed. On reconnect, a saved
execution older than the retained origin also invalidates its local draft and
receipt. Preferences have separate storage keys.

Legacy references checked: `berry/composition/runtime.ts` reset lifecycle,
`berry/server/server.ts` generation check, `berry/adapters/computer/host-computer.ts`
workspace cleanup, and `berry/clients/desktop/main.cjs` browser sign-in retention.
These supplied behavior and failure history, not dependencies.

Controlled witnesses are in [reset.test.ts](../tests/reset.test.ts). Installed
desktop acceptance is separate from these storage/HTTP/client tests.

## Verified implementation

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
