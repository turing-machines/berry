# ratchet machine — the computer

The **computer** is the machine's second executor: a deterministic
executor outside the model that runs commands — whatever the mounted
adapter fronts (a host subprocess, a docker jail; the machine is blind
to which). The pair reads true: the port is the door to the human's
world, **`exec` is the door to the computer's** — a direct `command`
runs without a record, and a recorded tool is the named, versioned way
to keep commands. The sandbox is an adapter, never a redesign: a user
who keeps the machine local mounts the host adapter, one who wants a
jail mounts the docker adapter, over the same `exec` contract — and the
machine cannot tell. (The computer also holds one standing shape of
running — the resident, behind the `connect` door; that is the
transport's own document, TRANSPORT.md.)

## 1. The tension that forces the floor

Every floor is forced by the tension the previous one left behind. Floor 4
gave the machine artifacts — named, versioned, on the log — and marked one
kind by content: a body whose first line starts with `#!` is code
(dispatch-by-content, the POSIX canon; core/registry `isCode`). But with
the model as the only executor, tool fetch and data load are the same
operation — `lookup` shows a `#!` body as SOURCE, and that is all a
one-executor machine can do with it. The tension:

- the machine can KNOW code but not RUN it — a recorded `git-helper` is
  prose about git, not a hand that runs git;
- everything the machine "computes" is a burst: paid in tokens, bounded by
  the window, and only as exact as sampling — the model multiplies large
  numbers the way a poet does;
- a skill that is really a procedure (parse this, count that, transform
  the other) burns the model's one scarce resource on work that hardware
  does deterministically for free.

The resolution is the second executor. The moment it exists, the
collapsed execute/inspect pair is forced apart: one executor never needs
the distinction, two cannot live without it. Unix keeps exactly this
pair over the same file — `read()` vs `exec()` — and the machine
completes to it: `lookup` stays the read, **`exec` is the exec**.

## 2. What the computer is — and is not

Floors 1–5 each added a carrier of state and its class (memory, the port,
the registry, the agent table). The computer adds NO carrier: it is
**stateless hardware**, like the embedder — a second process that answers a
question and holds nothing between answers. There is no computer class in
the machine (`exec` is a dispatch branch delegating to the mounted
adapter, the embedder precedent), no computer log, no ambient session. A
call is a pure event: logged source + logged input → output, on the
trajectory. If a COMPUTATION wants state between calls, the state goes
where all state goes — onto the log (the output lands in M; the model
records what deserves a name). FILES are a different kind: a file the
model writes is the WORLD's working state, not the machine's — and the
world's working state lives on named ground. The law that splits a
call's leavings:

> **Processes die with the call; files live on the ground.**

The geography, whole — three named places, each with one reason:

- **the GROUND** — one persistent home directory (the jail's
  `/work/home`, which is also every process's `$HOME`): the DEFAULT cwd
  of every call and of every standing service. What one call writes,
  the next call reads and a service serves — no address to carry, no
  copy step, across reboots. A dying default cwd was the alternative,
  and it committed the one failure a memory hierarchy may never commit
  (§2/§5): a write reported "done" into a place the machine then
  silently erased.
- **a project** — a SUBDIRECTORY on the ground, like any home:
  isolation is `mkdir`, nothing more. No other model-facing workspace
  concept exists.
- **the machine's plumbing** — per-call side dirs (the body script,
  the reap count) and resident harness dirs live under one hidden
  machine-owned root (the jail's `/work/.machine`): what the model
  never needs, it never sees. An MCP resident also STANDS there (its
  cursor files are its own plumbing, not the author's work).

This placement keeps the concept's invariants intact:

- **One author of M.** The computer never writes the context. Its output
  rides back through the machine's own transport — a tool_result authored by
  the machine at the boundary, exactly like recall's episode. A computer
  that could append would be a second author — the interrupt basis,
  deliberately not built, same as harness-initiated recall.
- **Only logged text executes — literally.** Both doors keep it: a
  direct `command` is the tool_use block itself, on the trajectory
  byte-for-byte before it runs; a recorded `name` resolves through the same
  registry path as `lookup`, so the executed source is a message
  on the trajectory (or a committed episode). Nothing can run that is not
  on the record.
- **The frozen table stays frozen.** `exec` is a fixed operation of T —
  one of the fifteen. Frozen means "does not grow at runtime" — no
  record act ever adds an operation; recorded names stay operands
  (`exec(name)`, never a tool per skill), and a worn wire tool is
  software on the wire, not a descriptor grown at runtime.

## 3. The operation: `exec` — the dialect

POSIX is the dialect, because the shebang already committed to it: the first
line names the interpreter, and the computer honors it literally instead
of simulating it. A command without a shebang is a shell line and runs under
`/bin/sh` — the dialect's own default.

Two ways through the door, exactly one per call:

```
exec: {
  command: string?    — run directly: a shell line, or a full #! script
  name:    string?    — run a recorded tool instead (kebab-case, lookup's operand)
  args:    string[]?  — argv, after the interpreter (default [])
  stdin:   string?    — piped to the process (default empty)
  timeout: number?    — ms this run may take, clamped to the operator ceiling
  mount:   string[]?  — artifacts materialized under mnt/ before the run:
                        a recorded name (latest), name@vN, or a sha256:… blob ref
}
```

Each field carries weight: two doors, argv (a tool's only parameter
interface — and the injection-safety wall: data rides as one argv word,
never interpolated), stdin (the filter canon: feed a tool a document
without quoting it into anything), the call's own fuse ask, the
mount. There is no version pin on execution: a tool runs
at its latest — an old version is audit work, which is `lookup`'s
business (`lookup(name, v)` shows the body; `command` re-runs it, and
`mount` pins `name@vN` when a call needs old bytes as data.)

- **`command` — the direct exit into the computer.** No record required:
  the model writes the command and the computer runs it, exactly as an
  operator types into a shell. A tool is not a gate in front of the
  computer; it is a *name* for commands worth keeping (record once,
  `exec` by name forever, versioned). The economy: iterate with
  `command`, record what stabilizes. (An operator may pin the door shut:
  `GATE=record` refuses ad-hoc code and runs recorded bodies only.)
- **Dispatch-by-content at the executor too:** a recorded body that does
  not start with `#!` is refused — "text is for lookup" — the kind is
  read, never declared. A media record is refused the same way. A direct
  `command` needs no mark: asking to run it *is* the declaration, and the
  shell hat is the dialect's default.
- **Input is data, not code:** args and stdin land in argv and stdin — never
  interpolated into the source. The executed text is byte-for-byte the
  logged text (the tool_use block for `command`, the recorded body for
  `name`); the log stays the single truth of what ran.
- The answer format (one tool_result, machine-authored; stderr shown
  whenever non-empty — warnings on exit 0 are information, and hiding
  them is a silent cap):

```
--- exec: name@v3, exit 0, 84 ms ---
<stdout>
--- stderr ---
<stderr, only if non-empty>
```

Nonzero exit is a RESULT, not a fault: the tool_result carries it
(`exit 1`), the model reads and iterates — a compiler's error listing is the
useful output. Machine faults look different (§5).

## 4. The execution model — physics, not policy

One call = one subprocess: body written to a machine-side file, `argv`
passed, `stdin` piped, executed under its shebang in its own detached
process group, on the GROUND (§2). The
physics, all enforced by the computer, none negotiable by the model:

- **Time fuse** — wall-clock, because seconds are the subprocess's native
  resource the way tokens are the model's: `CALL_TIMEOUT` (default 30 s).
  On expiry the process tree dies and the answer says so honestly. One
  call may ask its own `timeout` past the default — a fetch or a build
  legitimately outlives it, and the model must not have to guess-park
  around a wall it can see — honored up to the operator's ceiling
  (`CALL_TIMEOUT_MAX`, default 600 s) and clamped past it. Each executor
  is metered in its own physical unit; the fuse canon from BURST_BUDGET
  applies — a fuse sized below the machine's real calls strangles it, and
  the model is TOLD the number when the fuse fires (it adapts to limits
  it is told, not to limits it hits).
- **Output budget** — tokens, because the output lands on the context and
  the context is priced in tokens: `CALL_OUTPUT` (default 4096, the rod
  measures). Overflow truncates tail-first with an honest label naming the
  budget and the full size. Underneath it the adapter's byte guard kills
  a flooding process outright — never a silent drain.
- **No ambient authority** — the subprocess runs with env cleared to the
  minimum that lets `#!/usr/bin/env` work plus the keyring's secrets by
  name (SECURITY.md — values cross from the broker straight into the
  call, never through M). Its cwd is the GROUND (§2): a home directory,
  persistent by design — files the model writes are the world's working
  state and stay. The ground is a shared home, NOT an access boundary —
  on the host adapter the filesystem is the host's, reachable by
  absolute path — and the model is TOLD so in `exec`'s description: an
  untold cwd reads as a jail and breeds a confabulated one, the same
  way an untold refusal breeds confabulated sandboxes (the degradation
  paragraph below). The call's MACHINE artifacts (the body file, the
  reap count) live in a per-call side directory that dies with the
  call — the machine's plumbing never litters the ground.
- **No process survives the call** — at the call's end its whole process
  tree is REAPED (the host adapter kills the call's process group, the
  jail its session) and the answer counts what was killed
  (`ExecResult.leaked`, said as a note pointing at connect). A nohup
  cannot stand a server: it would die with its call in silence —
  answering "up" while already gone, the ghost the model then debugs —
  so the wall holds by physics and teaches its own cure. The one
  standing shape is the resident (TRANSPORT.md); the named residual: a
  leaker that re-daemonizes with its own setsid() escapes the group —
  the jail's idle TTL and reboot still bound it. Files are the law's
  OTHER half (§2): they live on the ground, deliberately.
- **The volume** — the machine's mount: recorded code tools materialize
  in `bin/` and ride the PATH (the registry IS the installed software —
  a script runs `web-search` by name exactly as it runs `ls`), and
  explicit `mount` entries land under `mnt/` — a record's text or bytes,
  a blob by ref, a `name@vN` pin for reproducibility. The one wall is
  the dialect's own: an entry that would escape the call's world
  (absolute, or `..`) never lands. The farm lives exactly one call —
  `bin/` and `mnt/` are the machine's own roots on any workspace,
  refcounted across concurrent calls (adapters/std projection) and
  swept at boot; a model's own files never wear those two names safely,
  and everything else on the ground is never the farm's to touch.
- **Harvest** — the optional `read` half of the contract lifts a produced
  file's bytes back onto the blob plane, out of band from the output
  budget (`record(name, file: "/abs/path")` — a plot or a binary a call
  wrote becomes a named, citable artifact).
- **Concurrency is free** — a subprocess per call, no shared computer
  state, so parallel agents call in parallel like they burst in parallel.
  Within one agent, dispatch stays synchronous at the boundary: the protocol
  demands every ask answered in the next message, so a long call is exactly
  a long burst — that agent waits, the machine does not.

The contract is adapter-shaped, the store.ts precedent — a computer
adapter is a wire format, never an author:

```
exec(body, { args, stdin, timeout, volume })          → { out, err, exit, ms, killed }
read?(path)                                           → { data, media_type } | null
transport?(body, { name, args, volume, wires })       → { send, close }     (TRANSPORT.md)
```

Two adapters stand behind it, and the machine is blind to which is
mounted, exactly as it is blind to store-fs vs pg:

- **computer-host** (the default): the host subprocess. Isolation = the
  OS process boundary + cleared env + the fuses; the ground is a
  machine-owned host directory. A REAL boundary but NOT a jail — see
  the honest prices (§7).
- **computer-docker** (`COMPUTER=docker`): the jail — the machine's PC
  as ONE standing container over ONE disk (`COMPUTER_DISK`, bind-mounted
  at /work): the ground (`/work/home`, the shared $HOME) and every named
  session persist across calls, reboots and remounts, and residents run
  INSIDE the same jail — what a call writes on the ground, a service
  serves from the same paths. Resource walls (`COMPUTER_MEMORY_MB`,
  `COMPUTER_CPUS`, `COMPUTER_PIDS`, `COMPUTER_DISK_MB`, an idle TTL
  that powers the container down and keeps the disk; CONFIG.md), an
  in-container time wall with a host backstop above it, and a boot
  reaper for containers a crashed process left behind. The jail runs
  as root inside the container and the package managers are unlocked
  (apt-get, pip — the container is the wall; installs outside /work
  last while the jail stands and revert at a reboot). Egress and
  packages work by default; the wire is the operator's dial —
  `COMPUTER_NET` (a per-jail network, an operator's egress network,
  or none at all) and `COMPUTER_PROXY` (the proxy's names ready-made
  in every call's and resident's env), enforced by the infra/egress
  stack; unset, the wire is open (SECURITY.md prices it). Same
  contract, different medium.

A machine whose computer is detached (`COMPUTER=off`) degrades honestly,
the storeless canon: `exec` answers `[no computer mounted: the operator
detached it (COMPUTER=off) — tell the user to restart without that flag
to execute; lookup reads recorded sources]` — never a crash, and
everything else works (a REMOTE resident rides the network alone,
TRANSPORT.md). The refusal names the cause and the cure, not just the
fact — the model adapts to limits it is TOLD (the fuse canon), and a
bare "cannot execute" breeds confabulated sandboxes instead of a word to
the user.

## 5. Failure modes — all named, none fatal

The recall/embedder precedent: an executor's absence or fault is a bus
error of that subsystem, never machine death. Every path answers a
tool_result naming what happened:

| path | answer |
|------|--------|
| unrecorded name | `[nothing recorded under "x" — lookup("/registry") lists recorded tools; command runs unrecorded code directly]` |
| text or media body | `[exec refused: x@vN is not code — no #! opening its body; lookup(name) reads it]` |
| no computer mounted | `[no computer mounted: the operator detached it (COMPUTER=off) — …]` |
| missing interpreter | the exec error plus the shebang doctor's diagnosis (a bare name, a relative path, a CRLF tail — named from the text itself) |
| timeout | `[exec killed: the time fuse fired after N ms; partial output below — one run may ask a larger timeout …]` + what emerged |
| output overflow | output truncated + `[truncated: CALL_OUTPUT (4096 tokens); full output N tokens]` |
| a standing resident's name | redirected in words (TRANSPORT.md — a one-shot copy of an MCP server hangs on its handshake; a second copy of a service fights the standing one for its port) |
| cut call (budget fired mid-ask) | the recall/spawn cut protocol: name the cut, ask again |
| nonzero exit | not a failure — the result, exit code in the header |

Observability: the `exec` event — `{ agent, label, binding, exit, ms,
killed, tokens }`, label naming what ran (a tool as `name@vN`, a direct
command by its first line) — plus the `exec-refused`/`unbound`/`dangling`
refusals. No new journal record kinds: the exchange itself lands on the
trajectory as tool_use/tool_result, which is the whole record a call
deserves — the same reasoning that keeps machine views unlogged.

## 6. Why this shape is correct by construction

- **The pair completes, nothing else moves.** lookup = read, exec = exec,
  record = write, over the same one entity (the named artifact). No new
  entity, no types added — `#!` stays the only kind mark, read at the
  executor.
- **Reproducibility is inherited, not built.** Immutable bodies +
  input-as-data mean every call names a computation the log can replay
  verbatim: the executed text is on the trajectory (the tool_use for a
  command, the recorded body for a tool), and the registry's versions keep
  every old body reachable through `lookup`. Nothing new was added to get
  this; it falls out of the ratchet.
- **The skill economy inverts at the right line.** Procedures (exact,
  repeatable) migrate to `#!` bodies costing zero tokens to execute;
  judgment stays in prose skills the model follows. The model chooses per
  artifact — the no-types principle applied to execution: the same `lookup`
  shows both, the reader decides what a text is, and the machine honors
  the decision.

## 7. Honest prices, and what is deliberately not built

Prices this floor pays and admits:

- **Determinism is the interpreter's, not the machine's.** Same body, same
  input → same output holds only as far as the program refrains from time,
  randomness and the network. The machine guarantees the executed BYTES,
  never the program's semantics.
- **Side effects outlive the log's sight.** A call that touches the world
  (network, if the adapter allows it) mutates state the trajectory does not
  carry; the log records the call and its output, not the world's new
  shape. Same price the port already pays for the human.
- **The host adapter trusts the model with a shell.** Process boundary,
  cleared env, time fuse — real, but a determined program
  escapes to the host (it IS the host). Model-authored code on real
  hardware is this adapter's genuine risk; the docker jail is the answer
  and is an adapter, not a redesign. The computer mounts by default — a
  machine that cannot execute confuses more than it protects — and
  `COMPUTER=off` is the operator's explicit act of detaching it: the risk
  is priced, not hidden.
- **The host's network is the host's.** The host adapter inherits it
  (honest, because the operator mounted the host); a network policy knob
  belongs to a jailed adapter, where it can actually be enforced — the
  docker jail holds it (`COMPUTER_NET`/`COMPUTER_PROXY`, infra/egress),
  the host adapter never will. The wire is TOLD to the model either
  way, in `exec`'s description and on the jail's surface — an untold
  open network breeds a confabulated offline cage and stub tools where
  `curl` would answer, and an untold wall breeds dead fetches debugged
  as faults (the shape says NO NETWORK, or names the proxy).

- **The ground is shared, deliberately.** Every call and every service
  stand on one home directory — parallel work can collide on a
  filename there, exactly as two shells in one home can, and a session
  is the named bench for work that must not. The alternative was a
  default cwd the machine erases at the call's end, and its price was
  observed live: a write answered "done" into a place that died with
  the answer — silent loss at the file plane, the one failure §5
  forbids everywhere else.

Deferred, with its trigger (the compaction-list discipline):

- **Blob spill of oversized output** — when truncation is observed eating
  results the model then re-computes: full output → blob plane, address
  label in the answer. (Until then, a call writes its big product to the
  ground or a session workspace and `record(name, file:)` harvests it.)
