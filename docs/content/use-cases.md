---
updated: "2026-12-17"
title: Use cases
description: Choose an execution pattern for the work your agent needs to do.
---

| When you need to | How to build it |
| --- | --- |
| Answer from supplied material | Pass the question and its evidence to a generation routine. For a fixed set of outcomes, use `kind: classification` and declare the choices in `outputSchema`. [Models](/routines#frontmatter-fields) |
| Apply deterministic rules around a model | Use a code routine for validation, iteration or routing and call the model where judgment is needed. [Routines](/routines) |
| Process files or run a program | Grant the file or Computer tool on the selected host. Keep persistent outputs in the workspace. [External tools](/external-tools) · [Sandboxes](/sandboxes) |
| Run independent checks | Offer the checks as tools and request them together. Give a branch a child thread when it needs its own address for messages. [Parallel calls](/routines#let-the-routine-choose-when-to-call) · [Threads](/threads) |
| Share one editable value between branches | Read the key and version with `state_read`. Use `state_cas` to detect a concurrent edit and get the current entry. [Session state](/tools#session-state) |
| Pause for a person or an external service | Read from an input port. An authorized client can send the next message and follow the result. [Ports](/ports) |
| Continue work across restarts or clients | Start a persistent session and keep its ID. Reconnect to the same run through the CLI or SDK. [Sessions](/sessions) · [SDK](/sdk) |
| Integrate with an application | Connect the application through the SDK. Expose a session interface or publish assets when users need an interactive view. [SDK](/sdk) |

The host supplies each model, external connection and execution environment. Declare the operations the agent needs and grant them on the runtime where the session will run. [Models and tools](/models#give-the-agent-a-tool)

## Clodex coding agent

[Clodex](https://github.com/turing-machines/berry/tree/main/agents/clodex) runs a coding session with a separate read-only reviewer. Follow the main routine in `session.mjs`, the coding instructions in `clodex.md` and the reviewer in `review.md`. The [Clodex engineering article](https://strawberry.ai/engineering/clodex/) describes the original implementation and the 1,000-session stress test.

For other ways to coordinate agents, compare the [agent design patterns](/reference/patterns).
