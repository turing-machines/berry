---
name: patterns.code_act
description: Use executable code as an action and refine it from execution observations.
---
## Intent

Express several related operations with programming-language data and control flow.

## When to use

Use when the runtime explicitly supplies an interpreter suitable for the task and its authority.

## Participants and flow

A generator submits code to an execution Tool, reads actual output or errors, then proposes another action or a final answer.

## Native example

This example assumes a host with a preconfigured Computer and a Python interpreter. Grant `computer_exec` only in an environment appropriate for the generated code. On an ordinary local host it runs with the operator’s OS permissions.

```markdown
---
name: example_code_act
description: Perform a goal through observed code execution.
tools:
  - computer_exec
---
Use the supplied goal to write a short Python calculation.
Pass python3 as command and pass -c and the program as separate args.
Keep the calculation in memory. Inspect exitCode, stdout and stderr
before choosing the next action.
Preserve successful effects. Answer from the observed results.
```

## Tradeoffs and verification

Code can combine many effects in one request, so partial failure and replay need explicit handling. A completed tool call can still report a nonzero exit code. Check the recorded result before repeating any action.

## Combinations

`patterns.react`, `patterns.pal`, `patterns.recursive_language_models`. Use choose_pattern with a name to load its exact guide.

## Source

[Executable Code Actions Elicit Better LLM Agents](https://arxiv.org/abs/2402.01030). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
