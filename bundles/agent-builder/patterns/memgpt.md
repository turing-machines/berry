---
name: patterns.memgpt
title: Hierarchical Memory (MemGPT)
description: Manage a working context and external memory through explicit reads and updates.
---
## Intent

Keep useful information accessible across work that exceeds one context window.

## When to use

Use when a task requires explicit retention and later retrieval of facts beyond the current model context.

## Participants and flow

A policy decides which records are useful. Granted memory operations read or update external records. Native context preparation still owns admission and retention of each accepted model request.

## Native example

read_memory and write_memory are supplied routines over granted State operations, with explicit namespace/key and version semantics. Their existence does not grant direct mutation of native context or History.

```markdown
---
name: example_memgpt
description: Use explicit memory operations during a task.
model:
  select:
    operation: generation
    interaction: request
  max_output_tokens: 2048
input:
  type: object
tools:
  - read_memory
  - write_memory
---
Use the request and current observations to decide which memory records to read.
Keep stored facts linked to their source and distinguish observations from hypotheses.
Update memory only through write_memory's declared version contract.
A conflict requires a fresh read and decision; do not overwrite blindly.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

External memory is not the full original transcript. Retain source records separately and do not treat a recalled summary as complete review evidence. The MemGPT memory hierarchy is an application strategy; machine context capacity and recovery retain their existing owners.

## Combinations

`patterns.reflexion`, `patterns.agentic_context_engineering`, `patterns.recursive_language_models`. Use choose_pattern with a name to load its exact guide.

## Source

[MemGPT: Towards LLMs as Operating Systems](https://arxiv.org/abs/2310.08560). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
