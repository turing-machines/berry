---
name: patterns.plan_and_solve
description: Prepare a plan before solving a multi-step reasoning task.
---
## Intent

Reduce omitted steps by separating planning from solving.

## When to use

Use when a stable plan can guide the complete solution. The original prompting method can run inside one model call; this example exposes its stages as separate routines.

## Participants and flow

The planner produces a plan. The code routine calls `solve_plan` with the plan and the original request.

## Native example

solve_plan is a supplied routine accepting request and plan. The planner returns text because it declares no output schema.

```markdown
---
name: make_solution_plan
description: Plan a solution before handing it to a solver.
config:
  max_output_tokens: 2048
---
Produce an ordered plan for the supplied task. Cover the original constraints.
Return the plan; the next routine will solve the task.
```

The code routine preserves the caller's original request and passes the resulting object to the named successor.

```js title="example_plan_and_solve.mjs"
async function prepare(request, ctx) {
  const result = await (await ctx.call('make_solution_plan', request)).wait()
  if (result.status !== 'completed') throw new Error(JSON.stringify(result))
  return {request, plan: result.value}
}

export async function main(input, ctx) {
  const value = await prepare(input, ctx)
  const result = await (await ctx.call('solve_plan', value)).wait()
  if (result.status !== 'completed') throw result
  return result.value
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A plan is a proposal, not evidence of completion. This transfer does not revisit the plan after observations. Use a replanning composition if changing conditions matter.

## Combinations

`patterns.least_to_most`, `patterns.plan_and_act`, `patterns.prompt_chaining`. Use choose_pattern with a name to load its exact guide.

## Source

[Plan-and-Solve Prompting](https://arxiv.org/abs/2305.04091). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
