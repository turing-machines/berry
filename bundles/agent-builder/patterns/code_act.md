---
name: patterns.code_act
title: CodeAct
description: Use executable code as an action and refine it from execution observations.
---
## Intent

Express several related operations with programming-language data and control flow.

## When to use

Use when the machine explicitly supplies an interpreter suitable for the task and its authority.

## Participants and flow

A generator submits code to an execution Tool, reads actual output or errors, then proposes another action or a final answer.

## Native example

run_code must be a granted Tool or supplied routine with an explicit interpreter, IO and execution contract. Merely declaring language: javascript creates a retained code routine; it does not create a Tool that executes newly generated source.

```markdown
---
name: example_code_act
description: Perform a goal through observed code execution.
model:
  select:
    operation: generation
    interaction: request
  max_output_tokens: 2048
input:
  type: object
tools:
  - run_code
---
Use the supplied goal and the actual contract of run_code.
Submit code actions only within its declared capabilities.
Inspect the returned output and errors before choosing the next action.
Preserve successful effects. Answer from the observed results.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Code can combine many effects in one request, so partial failure and replay need explicit handling. Do not use eval, host imports or hidden credentials in portable native code to manufacture an interpreter capability.

## Combinations

`patterns.react`, `patterns.pal`, `patterns.recursive_language_models`. Use choose_pattern with a name to load its exact guide.

## Source

[Executable Code Actions Elicit Better LLM Agents](https://arxiv.org/abs/2402.01030). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
