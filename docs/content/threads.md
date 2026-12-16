---
title: Threads
description: Let an agent work on more than one thing in the same session.
---

A **thread** is an independently addressable flow of work inside a session. Each session starts with a primary thread. Its child threads can run concurrently, exchange messages and return their own results. Use a child thread when a branch needs its own address. Parallel tool calls also work within a single thread. [Parallel calls](/calls#start-two-calls-and-collect-their-results)

Use `thread_spawn` with `input` to start a child thread at the beginning of the
calling routine. Set `routine` to the name of an available tool to give the child a different root.

The result contains `thread` and `call`. Keep both IDs. Use `thread_send` to send a message through the child’s [input port](/ports). With `thread_read`, choose `mode: "status"` for an immediate observation, `"output"` for the next message or `"wait"` for completion. An output message can arrive before the child finishes.

Use `thread_interrupt` with the thread ID and the specific current call ID to interrupt that call. Use `thread_close` to end the owned branch. For a separate lifetime and session history, use [`session_start`](/tools#sessions). [Thread operations](/tools#threads)

## Publish a branch

A composition can publish a child with `thread_publish`. Use `expose: output`
to show its activity, or `expose: duplex` to also accept input. Read one page
with `berry history entries SESSION --published --json`. The `thread.published`
entry supplies the exact thread ID. Open the thread with
`berry session open SESSION --thread THREAD`, or send one message with
`berry session input write SESSION --thread THREAD --input "Use the updated input"`.
A generation routine incorporates input queued on its own port before
the next model exchange, including when a clarification arrives during its
candidate final answer.
