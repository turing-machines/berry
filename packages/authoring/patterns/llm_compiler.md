---
name: patterns.llm_compiler
description: Plan a dependency graph and overlap independent tool calls.
---
## Intent

Reduce serial waiting when a task contains independent operations.

## When to use

Use when the planner can express dependencies explicitly and independent operations can run together.

## Participants and flow

Planner produces a validated acyclic graph. A code routine identifies dependency-ready nodes and requests their granted operations. Native Control still owns admission and scheduling. A joiner evaluates the collected results.

## Native example

This is one execution layer, not the whole compiler. A preceding code validator checks unique IDs, acyclicity and references. Input has nodes and results. execute_node maps the admitted node operation to explicitly declared dependencies; a caller repeats layers and joins terminal results.

```js title="example_llm_compiler.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const pending = input.nodes.filter(node => !Object.hasOwn(input.results, node.id))
  const ready = pending.filter(node => node.dependsOn.every(id => Object.hasOwn(input.results, id)))
  if (pending.length && !ready.length) throw new Error('No dependency-ready node')
  const completed = await Promise.all(ready.map(async node => [node.id,
    await invoke('execute_node', {node, results: input.results})]))
  return {...input, results: {...input.results, ...Object.fromEntries(completed)}}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Data independence does not imply effect independence. Serialize conflicting writes. Store receipts and failed outcomes before retry decisions; Promise.all rejection does not undo accepted siblings. Replanning is a separate policy and must retain completed nodes.

## Combinations

`patterns.parallelization`, `patterns.rewoo`, `patterns.plan_and_act`. Use choose_pattern with a name to load its exact guide.

## Source

[An LLM Compiler for Parallel Function Calling](https://arxiv.org/abs/2312.04511). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
