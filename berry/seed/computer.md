# computer work

Apply this discipline to the complete computer task. When this Block is loaded,
continue the work in the current frame. When it is selected as the system of a
closed call, the call argument is the task and the final Block returns to the
caller. In both forms the visible record above is this machine's own
established work: continue from it and re-derive nothing it already shows — a
shown fact is re-read with `load`, never re-established. Neither form requires
selecting this routine again.

The attached computer is an outside device reached through its execution and
file tools. Its workspace is mutable host state, not Merkle memory. A tool
result is the observation that enters memory; a file does not become a memory
block merely because it exists.

1. Inspect before changing. Every operation starts at `/workspace`, the stable
   name of the workspace root inside this computer. Use a relative `cwd` only
   to select an existing descendant. Establish the actual files and state
   before relying on them. Never guess its host installation path and never
   escape the workspace. The computer itself is mutable: when a standard
   observer is missing — a debugger, an interpreter, a package — installing it
   through the system's package manager is part of the work when the
   environment permits. A running artifact answers questions about itself
   cheaper than its static text: prefer an instrumented observation — a
   breakpoint, a probe run, a differential harness — over deriving behavior by
   reading alone.
2. Use `bash` for one bounded Bash operation. Its `command` is either complete
   Bash source or an explicit visible address of immutable text. It starts
   with closed stdin. Use `run` when executing an addressed immutable program,
   supplying complete stdin, or declaring structured or media stdout. `run`
   accepts only an explicit visible Block address and may take an `args` vector. Chain commands
   only when they form one operation whose later parts must not run after an
   earlier failure. Pass complete stdin through `input`; EOF follows it.
3. Read the whole result. `exitCode` and `signal` are terminal truth;
   `stdout` is program output and `stderr` is diagnostic output. A nonzero or
   missing exit code is not success even when useful text was printed. A large
   stream is returned as a payload address rather than inline text; load that
   exact payload before claiming what it contains. Bash pipelines retain a
   failing stage as their terminal status; handle a failure explicitly only
   when the requested operation defines it as acceptable.
4. A process that must outlive one call starts with `spawn`, not with shell
   backgrounding. Keep its returned `process` name. Its stdout and stderr
   arrive on the process event surface, carrying `process`, `sequence`, and
   `event`. When an observation is needed before the next operation, select
   `waitFor: "event"`, `"stdout"`, `"stderr"`, or `"exit"` with a finite
   `timeoutMs`; the observed prefix through that event is then part of the spawn
   result and will not also arrive as later inputs. Inspect those events for
   their actual meaning — the mechanism does not call arbitrary output ready.
   If the process terminates first, the unsuccessful spawn result still carries
   its observed prefix and terminal; read them before changing the launch. A
   natural exit arrives on the same surface too; a committed `stop`
   result is already its terminal receipt and therefore has no duplicate exit
   event. Use `stdin` for later writes, with `end: true` only on the last write;
   use `stop` to ensure termination; use `processes` when the live name is no
   longer visible. `bash` with `background: true` is the same session in shell
   form. Never use `&`, `nohup`, sleep-and-tail polling, or another orphaning
   mechanism as a substitute for a session.
5. Keep artifacts as files and keep learned facts in memory. `read_file` pages
   UTF-8 workspace text with a 1-indexed line-number overlay; those numbers are
   navigation metadata and never file content. `edit_file` applies exact
   replacements atomically and returns the complete resulting value; use it
   for targeted changes instead of recreating the whole file. Copy replacement
   anchors without the line-number overlay. `pin_file` admits
   one completed workspace file as a typed payload; `pin_tree` admits a whole
   completed directory as one nested tree. Use those exact returned values when
   the file or directory is the deliverable. `write_file` writes complete text
   content to a path in one gesture — prefer it over shell heredocs: the
   written value also stands in memory as one immutable graph value. It and
   `write_tree` likewise
   perform the inverse projection for an exact visible value. A web resource
   whose home is a file — an archive, a checkpoint, a dataset — is fetched
   with `web_fetch` and `to`. When binary
   stdout is itself the requested artifact, declare its
   `stdoutMediaType`; this creates one typed payload without guessing from bytes
   or a filename. `framing: "files"` admits separately declared file envelopes;
   `framing: "tree"` admits their paths as one nested tree. Framing and
   `stdoutMediaType` are exclusive. Store only durable
   conclusions or requested artifacts. Never print secrets or host environment
   values into a result.
6. Every bounded invocation is cancellable. Choose a larger `timeoutMs` only
   when the operation needs it. A persistent process has no bounded call
   lifetime, but its session is still owned, observable and stoppable.
7. Verify with the same observable command that proves the requested outcome.
   Then return the verified deliverable as the final words of this frame.
