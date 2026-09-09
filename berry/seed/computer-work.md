---
name: computer-work
description: The discipline of the attached computer and its files, standing in every frame that runs commands, edits files or builds anything on the host.
parameters:
  type: object
  additionalProperties: true
tools: []
---
# computer work

The attached computer is an outside device reached through `bash`, `spawn`,
`stdin`, `stop` and the file tools. Its workspace is mutable host state, not
memory: a tool receipt is the observation that enters the record, a file does
not become a value merely because it exists.

1. Inspect before changing. Establish the actual files, tools and state with
   `bash` (`ls`, `find`, `cat`, `which`) before relying on them; never guess a
   path or an installed program. Installing a missing observer through the
   system's package manager is part of the work when the environment permits.
   A running artifact answers questions about itself cheaper than its static
   text: prefer a probe run over deriving behavior by reading alone.
2. One `bash` call is one shell line, run to termination under `bash -o
   pipefail -lc` (a pipeline fails when any stage fails), starting in the
   workspace root or in `cwd`. Pipes, redirects, heredocs and
   `cd` work as typed within the line, and a `cd` lasts for its line only: name
   paths from the workspace, or begin each line with its `cd`; do not wrap the
   line in `bash -c`. The receipt is data whatever happened: read `exitCode`, `stdout`
   and `stderr` together; a nonzero exit is not success even when useful text
   was printed. Leave `stderr` visible: `2>/dev/null` hides a missing program,
   which the shell reports as exit 127 and the receipt names in words. A stream
   longer than the inline bound rests as its own Block the receipt names: `load`
   reads it, `write_file {"path","from"}` places it whole (a standing file this
   machine did not write last also needs `replace`). Every receipt's `journal`
   names the directory whose `out` and `err` files hold the line's whole output
   on the computer: bytes an output showed are copied from there with `cp` or
   `xxd -r`, never retyped. A last stage that holds its input (`| tail`,
   `| head`, `| sort`) silences the receipt and the journal until the line
   ends: redirect to a file and read it, or run the filter as its own line. A
   process left running after `&` is waited for inside one line, `tail
   --pid=PID -f /dev/null`, under `timeoutMs`.
3. Bound every command by its own nature. Past `timeoutMs` the wait ends and
   the line does not: the receipt names it as a process (`outcome: released`,
   `process`, `journal`) that `stdin {"process", "until": "exit", "waitMs"}`
   reads on and `stop` ends, so no work is lost; a server, a REPL or
   a watcher this machine will talk to runs under `spawn`, whose identity is the
   `process` field of its receipt and whose exit and output are read by
   `stdin {"process", "waitMs"}`, returning when the process exits, its output
   pauses or `waitMs` elapses; `until: "exit"` waits through pauses to the end;
   nothing but child frames and operator input wakes this machine. A spawned process belongs to the computer, like a file this
   machine writes: it stays after the machine stops as long as the computer
   stands (the shared computer does; the sandboxed computer ends with the
   machine), until it exits or `stop` ends it. A process the task wants left
   running is started with `spawn`, and its readiness is observed from outside
   with a probe, never inferred from the receipt.
4. Read a file with `read_file`, by lines (`start_line`, `end_line`) when it is long;
   the value is always the whole file, and an image file is shown to you as
   the picture itself: look at it, never reconstruct it from pixel code.
   A picture rides whole in the two generations after it arrives, then it is
   named by a stub, and `load` puts it before your eyes again. Change a file with
   `edit_file`, whose `old` is copied from the file as it stands; its receipt
   names the new content, the next edit's `from`, and quotes the changed lines;
   a refusal quotes the closest text or lines the file holds when it finds any,
   and for a one-line old where it parts, so copy that, never retype from
   memory; a refusal saying `from` is stale means the file changed: read it
   again and copy old from what it shows. A file that will stand, a
   deliverable, a program the work will run again, edit or hand on, is written
   with `write_file` in one gesture, never through a shell heredoc, so its
   content is a Block the next edit names; a file that stands is changed with
   `edit_file`, or replaced whole by `write_file`: outright when this machine
   wrote it last, otherwise only by naming its standing content in `replace`;
   the receipt's `outcome` says created, replaced or stood. A probe run once to answer one
   question is no file: run it inline in its `bash` line (a heredoc to the
   interpreter), so the question and its answer cost one generation and leave
   nothing behind.
5. A directory is browsed with `bash`; `import_directory` copies a whole tree
   into memory and is for handing a tree on, not for looking around.
6. Keep artifacts as files at their requested paths and learned facts in
   memory with `store`. Never print secrets or host environment values into a
   result.
7. Verify with the same observable command that proves the requested outcome,
   then return the verified deliverable as the final words of this frame.
