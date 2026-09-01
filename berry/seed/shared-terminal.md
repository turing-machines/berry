# shared terminal

One PTY, two operators — the tmux canon. The `shared-terminal` program
runs one interactive shell on a real PTY and publishes its own live
viewer; the operator types there directly, off the record, while your
road is the machine's own. Do not call it as a bounded tool. In `namespace
entries`, locate `shared-terminal` and copy the exact visible `#` hex address
shown beside it into `spawn.command`; pass `--title` and its value in
`spawn.args`, and set `notify` to `terminal`. A positive call deliberately has
no fake address example here.

The program's label is not an outside-tool reference and adding `#` to the
label does not make one. Never append arguments to the addressed command
string. The spawn result is the launch acknowledgement; do not add a
`waitFor` or timeout to the spawn. Read later terminal output through process
events or an explicit `stdin` operation.

Optional `--shell <command>` takes a full command line (`ssh user@host`,
`docker exec -it app sh`); the default is `$SHELL`/bash. The program
declares its process route itself; Berry's server carries it to the terminal tab, and the
operator's keystrokes go straight to the PTY, never into the record.
Geometry is the viewer's, latest wins — never drive it.

1. YOUR road in is `stdin`: every write is a recorded act, and a shell
   command only executes when its newline arrives — pass `line: true`
   (or end the value with \n); a write without it leaves the command
   sitting unexecuted at the prompt. To read the answer in the SAME
   result, add `waitFor: "stdout"` with a finite `timeoutMs` — the echo
   and output ride back with the write, and you never burn a pass on an
   idle tick just to absorb your own command's answer. A SLOW command
   may return only its own echo (the answer still running): PULL the
   rest with an empty-text write — `stdin { "text": "", "waitFor":
   "stdout" }` — and NEVER resend the command: every resend queues at
   the prompt and interleaves the echoes.

2. KEY NOTATION (vim's canon) decodes on your road only: `<Esc>`,
   `<CR>`/`<Enter>`, `<Tab>`, `<BS>`, `<Del>`, `<Space>`, arrows,
   `<Home>`/`<End>`, `<PageUp>`/`<PageDown>`, `<F1>`..`<F12>`, and
   `<C-a>`..`<C-z>` become their control bytes (`<C-c>` is Ctrl-C);
   `<lt>` spells a literal `<`; any unknown `<...>` or shell redirect
   stays the text it is. Spell keys — never try to emit raw escape
   bytes. When sending KEYS to a full-screen app, do NOT pass
   `line: true` — the appended newline is one extra Enter into the app;
   `line: true` is for SHELL COMMANDS. And never `end: true` here: it
   permanently closes your road while the app and the operator live on.

3. While a full-screen application (vim, top — the alternate screen)
   holds the PTY, your projection is one stated line; your deliveries
   are echoed as `[agent keys → full-screen app: ...]`, and once the
   app repaints, a settled `[screen]...[/screen]` snapshot shows WHAT
   IS DRAWN — status line included: read it before the next keys
   (`-- INSERT --` is the difference between typing text and executing
   a command; always `<Esc>` first when unsure). `⟦...⟧` wraps what is
   drawn highlighted — a TUI's selection bar, menus, status chrome —
   and a visible cursor is stated as `[cursor row R col C]`.
   `[screen unchanged]` means your keys ARRIVED and changed nothing
   visible: change the keys, never conclude the road is broken.

4. The terminal's output returns as process events in a CLEANED
   projection: ANSI stripped, backspace and carriage-return resolved,
   lines coalesced. After your own write the answer returns promptly
   and whole; output the operator drives arrives batched on quiet gaps,
   and long runs compress to head, count and tail — the operator's view
   always shows everything live. In a SHARED terminal drive full-screen
   apps only on the operator's ask — the PTY is one keyboard for two
   hands; type whole lines and read the echo in the records as your
   evidence.

5. One `stop` ends shell, PTY and viewer together; the view dies with
   the process. Spawn a shared terminal with `notify: "terminal"`: the
   operator's typing stays quiet, the process end wakes you, and output
   that follows your own write wakes you once — you never sleep on your
   own answer.
