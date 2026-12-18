---
updated: "2026-12-17"
title: Build and run AI agents
description: How routines, sessions and tools fit together in Berry.
---

Berry is an open-source runtime for AI agents written in Markdown, JavaScript, TypeScript or Python. Define the agent as [routines](/routines), choose the tools it may use and start a [session](/sessions). The same agent can run locally or on your own server. Berry Cloud is unavailable (TBA). [Hosting](/hosting)

| To | Use |
| --- | --- |
| Generate a result or choose among declared alternatives | [Model routines](/routines#frontmatter-fields) |
| Implement branches, loops or a data transformation | [Code routines](/routines#write-agent-logic-in-code) |
| Reuse a library or install an agent on a runtime | [Packages](/packages) |
| Read a file, start a process or use an external service | [Host tools](/external-tools) |
| Start work in parallel or give a branch its own address | [Calls](/calls) and [threads](/threads) |
| Send input, follow output or reconnect from another client | [SDK](/sdk) |

Explore [agent design patterns](/reference/patterns), [use MCP tools with Agent Skills](/packages#use-agent-skills-and-mcp-together) or [resume a session after a crash](/recovery).

## Runtime primitives

A [routine](/routines) defines what to run. A [session](/sessions) is one run of the agent. Its primary [thread](/threads) starts with a root [call](/calls). Calling the same routine twice creates two calls, each with its own ID and outcome. Each call can send and receive messages through [ports](/ports) while it runs.

For example, a review agent can ask two reviewers to check the same draft concurrently. Give each reviewer a child call. If a client needs to address one reviewer directly, start that reviewer in a child thread and publish it. The parent can send progress through its output port and return the combined review when both calls finish.

| What the agent needs | Where it belongs |
| --- | --- |
| A shared draft that two reviewers can update safely | [Versioned session state](/tools#session-state) |
| The exact same input for both reviewers | [Immutable content references](/tools#retained-values) |
| An earlier tool result or a page of a large response | [Call context](/tools#call-context) |
| A record of accepted work and its outcomes | [Session history](/sessions#find-sessions-and-read-history) |
| A pause until input, a child result or a timer | [Waits and continuations](/recovery#choose-how-a-routine-waits) |
| Limits on what a child can do and how long it may run | [Delegated access and budgets](/calls#limit-a-child-call) |

Use the [native tool reference](/tools) for operations provided by the runtime. The [host](/external-tools) supplies external resources such as files, processes and network access. A routine can inspect its own permitted operations with `operation_list`.

## Start here

1. [Install Berry and open Shell](/quickstart). Connect your model provider and work in the terminal workbench with Berry Code, or run from source.
2. [Build an agent](/routines). Give a model a structured task, call a helper or wait for a human reply.
3. [Integrate with your application](/sdk). Start a session from TypeScript or Python, save the receipt and follow events. For a browser interface, use the [web chat project](/quickstart#try-the-web-chat).
4. [Recover a session](/recovery) and [operate its host](/hosting). Choose a durable store, grant access and inspect uncertain external actions before retrying.
5. [Evaluate a change](/evaluations). Grade a known input before spending a live-model budget.

Use Berry when the work must wait, resume or leave a readable history across clients. A routine runs with the capabilities its host supplies. Check the [language worker limits](/routines#write-agent-logic-in-code) before moving existing application code. [Use cases](/use-cases)

For the design behind sessions, threads and calls, read [Why agents need a runtime](/why-a-runtime).
