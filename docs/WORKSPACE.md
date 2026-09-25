# Workspace files and commands

Status: the first local workspace adapter is implemented; verification is below.
Date: 2026-09-25.

A host supplies one existing workspace directory. An assembly selects ordinary
Tools that use it. Files, processes and their cleanup belong to adapters; Control
continues to admit, record, cancel and recover ordinary calls. This stage adds
no shell interpreter, background-job protocol or external harness.

The subsequent [resource direction](RESOURCES.md) covers agents that create and
host a site, retain tracker data, or monitor observations. These require explicit
ownership beyond a finite command when the resource outlives that call. The
current `exec` contract below remains bounded and does not acquire detached
hosting behavior merely because an agent generated the command. Resource
lifecycle and [bundle installation](BUNDLES.md) need their own contracts first.

## Names and dependencies

The official [MCP filesystem reference](https://raw.githubusercontent.com/modelcontextprotocol/servers/main/src/filesystem/README.md)
names "read_text_file", "write_file", "edit_file", "list_directory", "oldText"
and "newText". Berry adopts those names, not that server's protocol or every
behavior. The `version` comparison is Berry's explicit extension. `exec`, `cwd`,
`stdout`, `stderr`, `exitCode` and `signal` use established process terminology.
[Node child processes](https://nodejs.org/api/child_process.html) provides the
maintained platform API; [Node filesystem](https://nodejs.org/docs/latest-v24.x/api/fs.html)
provides handles, staging and publication. Sources were checked on 2026-09-25.
No network protocol, process runner library or filesystem server is reimplemented.

The legacy reference motivates shared paths, conflict detection and explicit
process ownership. Its whole-workspace snapshots, per-process durable journals,
automatic argument repair and detached process recovery are not part of this
implementation.

## File Tools

All paths are relative to the supplied root. Reads and mutations reject absolute
paths, traversal outside the root, symbolic-link components and special files.
The root is resolved once by the host; its physical identity participates in
binding versions. Replacing the root requires reopening the adapter. Path checks
are not an OS sandbox against hostile concurrent directory replacement.

| Tool | Input | Result |
|---|---|---|
| `list_directory` | optional `path` (default `.`) and `limit` | Shallow entries and an explicit truncation flag. |
| `read_text_file` | `path`, optional zero-based line `offset` and `limit` | UTF-8 text window, whole-file `version`, byte count, total line count and next offset when needed. |
| `write_file` | `path`, `content`, optional `version` | Created/replaced file's version and byte count. Without a version the destination must be absent. |
| `edit_file` | `path`, `version`, `oldText`, `newText` | Exact replacement of one unambiguous occurrence, returning the new version and byte count. |

Files are capped at 1 MiB before full reads or writes. Pages default to 200 lines
or directory entries, at most 1,000. Binary or invalid UTF-8 files are refused.
The version is SHA-256 of the exact UTF-8 file bytes, including any BOM. It is
not a machine value address or an authority grant. A partial read still names
the whole-file version. An empty file has no lines.

One Workspace owner serializes its mutations. Writes stage complete bytes beside
the target and sync them before publication. Creation uses an exclusive link;
replacement checks the expected version again before rename. Staging is cleaned
up on success and ordinary failure. Parent directories must already exist.
Conflicts, ambiguous edits and cancellation observed before publication leave
the target unchanged. A crash may leave an unreferenced staging directory.

Version checks detect a changed observed file and serialize this owner's writes.
They do not implement atomic filesystem compare-and-swap against arbitrary
external writers between the last check and rename. Shell commands are external
writers too. Atomic publication is not a transaction with the machine journal;
loss of the result after publication retains the normal uncertain call outcome.
An uncertain mutation is never automatically repeated on reopening.

## Command Tool

`exec` takes `command` (one executable), optional `args` (an argument array),
`cwd` (relative directory) and `timeout` in milliseconds. There is no implicit
shell expansion. A shell can be invoked explicitly as the executable when the
host grants this capability. Standard input is closed in this initial finite
interaction. An interactive terminal is a subsequent integration.

The process adapter uses POSIX process groups on Linux and macOS. It uses asynchronous
Node spawn with an explicitly supplied environment, never the machine process's
whole environment. The CLI supplies PATH and a UTF-8 locale; provider credentials
and Node preload options are not inherited. Command execution has the host
account's authority. A working directory is not filesystem or network isolation.
On Windows it launches native executables without an implicit shell or console
window. Cancellation and timeout invoke the OS `taskkill /PID /T /F` with a
bounded wait, then require process closure. Microsoft defines `/t` as ending
the specified process and its children
([taskkill](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/taskkill),
checked 2026-09-25). This supervises a live foreground process tree, not a Windows
Job Object: commands that detach and outlive an exited parent are outside this
guarantee. Container isolation requires a separate adapter.

The host bounds one command to 30 seconds and 64 KiB of combined output. A caller
may request a shorter timeout. The execution's existing deadline and cancellation
also apply. UTF-8 stdout/stderr fragments are ordinary output port messages with
`{stream, text}` content. Non-UTF-8 output is decoded with replacement; raw bytes
still count toward the bound. Final output includes stdout, stderr, exitCode,
signal, timedOut and truncated. An exit code describes the process, not whether
the user's task is complete. Port publication failures stop the process and
cannot produce a successful Tool result.

Exec owns live processes and joins cleanup on host close. On POSIX, cancellation,
timeout, overflow and leader exit initiate group termination; after a bounded
grace, a remaining group receives SIGKILL. Windows uses the live-tree termination
described above. Cleanup itself has a terminal bound. Programs
that escape their process group or survive host death are not supervised by this
adapter. Failure to observe closure remains uncertain. Completed commands cannot
deliberately leave background work through the ordinary contract.

After a host crash, a recorded dispatch without a result becomes `unknown` under
the existing control rules. No PID is restored or command re-executed to guess
its result. A new explicitly requested command is a new effect.

## Composition and first acceptance

The CLI's `--workspace <directory>` supplies the physical resource separately
from `--assembly`. State storage must be outside the workspace. Inspection and
cancellation require neither workspace nor provider credentials. The installed
component owner exposes bindings and an asynchronous close operation; CLI close
first cancels machine work and then joins process cleanup.

File binding identity includes the root, directory identity and file limits.
Exec identity additionally pins process limits and the supplied environment's
hash. No environment values enter history through this identity. A missing host
workspace leaves these Tools unavailable to assembly loading. The installed
capability does not itself grant invocation rights.

Acceptance: a routine reads a small project, edits a file, runs a check, corrects
an error and returns a verified result. Independent witnesses cover stale file
versions, concurrent writes, symlinks, oversized data, bounded Unicode streams,
nonzero exit, cancellation and descendants, timeout, publication failure and
reopening without a second process invocation. Real-model task quality is
checked separately from deterministic lifecycle guarantees.

## Verification on 2026-09-25

The file witnesses use actual temporary files; process witnesses use actual
Node child processes. They cover the boundaries above, including a TERM-ignoring
descendant, leader exit, publication failure, and recovery with zero redispatches.
Existing Control and History contracts are unchanged.

`npm run test:workspace` runs the paid acceptance through the actual CLI and
OpenRouter Haiku. The first run passed: six model calls and five workspace calls
observed a failing test, read its source, edited the implementation with its
version, and observed a passing test. A separate check passed and the test file
was unchanged. Independent SQLite reads found identical commits after a
completed resume. Artifacts: `/tmp/berry-workspace-live-KBQn9G/`.
This is one small task, not a general coding-quality evaluation.

The full `npm run check` passed 152 tests and checked 43 source files with inward
dependencies and no cycles. An isolated copy disabled both stale-version
comparisons; two file witnesses failed. Its report is at
`/tmp/berry-workspace-mutation-rhglsro2/witness.txt`. The repository comparisons
remain enabled. Check output: `/tmp/berry-workspace-check.txt`.
