---
name: patterns.routing
description: Classify the request and transfer its unchanged input to a specialized routine.
---
## Intent

Choose an appropriate implementation for the current request.

## When to use

Use when distinct task categories have specialized handlers.

## Participants and flow

A classifier returns one finite label. The calling routine dispatches the original input to its declared target.

## Native example

explain_request and change_request are supplied routines accepting the same original input. Add explicit clarification or unsupported cases when the real domain needs them.

```markdown
---
name: classify_request
description: Route a request to a specialized handler.
outputSchema:
  oneOf:
    - const: explain
      description: Explain existing behavior without making changes.
    - const: change
      description: Create or revise an artifact.
---
Choose the handler appropriate to the original request and its constraints.
```

The public routine dispatches the finite result with the original input.

```js title="example_routing.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const decision = await invoke('classify_request', input)
  const branches = {explain: 'explain_request', change: 'change_request'}
  return invoke(branches[decision], input)
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Category ambiguity affects quality. The routing label does not expand the selected routine's permissions. The caller retains the request until the chosen handler returns.

## Combinations

`patterns.orchestrator_workers`, `patterns.prompt_chaining`, `patterns.self_rag`. Use choose_pattern with a name to load its exact guide.

## Source

[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
