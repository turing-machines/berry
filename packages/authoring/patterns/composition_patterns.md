---
name: patterns.composition_patterns
description: Choose and combine design patterns for model routines, code, tools and memory.
---
These are design patterns for Berry agents. Choose a pattern for a concrete
problem, then combine only the responsibilities the task needs. A direct answer
or one deterministic operation can remain a single routine.

## Use a pattern

Choose the task below to read its guide. Each example identifies the routines and tools it needs. Supply those helpers as package entries or dependencies and grant the host operations on the target runtime. A model can choose among a fixed set of answers with `outputSchema`. Use code to route that result or run independent calls. [Routine examples](/routines) · [Package manifest](/packages)

## Action and planning

- `patterns.react`
- `patterns.least_to_most`
- `patterns.plan_and_solve`
- `patterns.plan_and_act`
- `patterns.rewoo`
- `patterns.llm_compiler`
- `patterns.code_act`
- `patterns.pal`

## Candidate generation and search

- `patterns.chain_of_thought`
- `patterns.self_consistency`
- `patterns.best_of_n`
- `patterns.tree_of_thoughts`
- `patterns.graph_of_thoughts`
- `patterns.lats`
- `patterns.alphaevolve`

## Verification and refinement

- `patterns.self_refine`
- `patterns.reflexion`
- `patterns.critic`
- `patterns.chain_of_verification`

## Retrieval

- `patterns.retrieval_augmented_generation`
- `patterns.ircot`
- `patterns.self_rag`

## Multiple model participants

- `patterns.multiagent_debate`
- `patterns.mixture_of_agents`

## Memory and reuse

- `patterns.memgpt`
- `patterns.voyager`
- `patterns.agentic_context_engineering`
- `patterns.recursive_language_models`

## Connecting routines

- `patterns.prompt_chaining`
- `patterns.routing`
- `patterns.parallelization`
- `patterns.orchestrator_workers`
- `patterns.evaluator_optimizer`

## Combining patterns

A planner can delegate to a ReAct executor, use Best-of-N for a candidate choice,
run CRITIC verification and retain a Reflexion lesson. Each layer should have
one explicit purpose, input/output contract and acceptance boundary. Keep
independent candidates separate and identify which exact candidate was checked.

## Verification boundaries

Verify the agent against realistic inputs and actual effects.
Controlled calls establish data flow and lifecycle; live evaluations establish
only the measured model/task combination. Research benchmarks do not establish
equivalent quality for another model, workload or Tool set.

A loaded pattern cannot bypass permissions, renew deadlines or authorize an
effect replay. Missing review evidence preserves completed work. Search over effectful
trajectories requires a genuine environment reset/branch contract. Parallel
routines still share any granted mutable files or State.
