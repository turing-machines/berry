---
title: Ports
description: Exchange messages with a running routine.
---

A **port** carries messages in one direction. A running routine reads its next input with `io_read` and publishes output with `io_write`. Publishing a message leaves the routine running. Returning a result completes its call.

The sender and receiver can be different clients or routines. A caller can read a child’s output while it is running and wait separately for its final result. Closing the input tells the reader that no more messages will arrive.

## Exchange messages

| Operation | JavaScript | Python |
| --- | --- | --- |
| Read the next input | `await ctx.io.read()` | `ctx.read()` |
| Publish output | `await ctx.io.write(value)` | `ctx.write(value)` |
| Receive one child message | `await child.read()` | `child.read()` |
| Get the final child outcome | `await child.wait()` | `child.wait()` |

A read returns `{done: false, value}` for a message, including a JSON `null` value. After the input closes and the queue drains, a read returns `{done: true}`. Use `berry session input close SESSION_ID` only when all senders have finished. Detaching a viewer leaves input open.

Clients can write while the receiver is busy. An interactive Markdown routine observes new input on its own port during an active turn. This works for a terminal, an SDK client or a parent sending to a child call. A code routine controls when it reads its queue.

## Follow a session from a client

`berry session events SESSION_ID --include-input` streams accepted input and output. When an event has a `position`, save it after processing the event. Use `--after POSITION` to continue from there, or `--tail 10` to start with recent messages. `--tail 0` follows new events only. Choose one of `--after` and `--tail`.

[Connect a routine to its ports](/routines#wait-for-input-before-calling-a-model) · [Send input and read output with the SDK](/sdk#reconnect-and-send-input).
