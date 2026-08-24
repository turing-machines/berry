# computer work

This record is a closed-call system. Activate it with `call`, `base: "head"`,
and the complete computer task in `input`. Loading it is only reading inert
instructions. Do not call `computer.md` again from inside this frame.

The attached computer is an outside device reached only through the
`computer` tool. Its workspace is mutable host state, not Merkle memory. A
tool result is the observation that enters memory; a file does not become a
memory block merely because it exists.

1. Inspect before changing. Use a relative `cwd` inside the workspace and
   establish the actual files and state before relying on them. Never guess a
   host path and never escape the workspace.
2. Use `computer` for one bounded operation. Give either `command`, or a
   visible `program` label/address plus `args`, never both. Chain shell commands
   only when they form one operation whose later parts must not run after an
   earlier failure. Pass complete stdin through `input`; EOF follows it.
3. Read the whole result. `exitCode` and `signal` are terminal truth;
   `stdout` is program output and `stderr` is diagnostic output. A nonzero or
   missing exit code is not success even when useful text was printed. A large
   stream is returned as a payload address rather than inline text; load that
   exact payload before claiming what it contains.
4. A process that must outlive one call starts with `spawn`, not with shell
   backgrounding. Keep its returned `process` name. Its stdout, stderr and exit
   arrive later as ordinary user-shaped messages in this same feed, carrying
   `process`, `sequence`, and `event`. Use `stdin` for later writes, with
   `end: true` only on the last write; use `stop` to ensure termination; use
   `processes` when the live name is no longer visible. Never use `&`, `nohup`,
   or another orphaning mechanism as a substitute for a session.
5. Keep artifacts as files and keep learned facts in memory. Read a file with
   the computer when its contents are needed in the language trajectory; store
   only durable conclusions or requested artifacts. Never print secrets or
   host environment values into a result.
6. Every bounded invocation is cancellable. Choose a larger `timeoutMs` only
   when the operation needs it. A persistent process has no bounded call
   lifetime, but its session is still owned, observable and stoppable.
7. Verify with the same observable command that proves the requested outcome.
   A words-only turn returns from this frame, so return only after the work and
   its verification have terminal results.
