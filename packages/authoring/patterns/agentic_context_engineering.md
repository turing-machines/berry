---
name: patterns.agentic_context_engineering
description: Curate incremental updates to a persistent playbook from observed task outcomes.
---
## Intent

Improve reusable task guidance while preserving detailed prior knowledge.

## When to use

Use when repeated work yields grounded lessons worth keeping in an application-owned playbook.

## Participants and flow

A generator performs work. A reflector inspects its outcome. A curator proposes specific playbook changes. A code owner validates and publishes those changes using State concurrency rules.

## Native example

Input includes the read playbook version and retained outcome evidence. apply_playbook_updates validates bounded add/edit/remove operations and uses the ordinary State CAS contract. Updating a playbook does not rewrite already accepted model requests.

```js title="example_agentic_context_engineering.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const reflection = await invoke('reflect_outcome', {request: input.request,
    outcome: input.outcome, evidence: input.evidence})
  const updates = await invoke('curate_updates', {playbook: input.playbook, reflection})
  return await invoke('apply_playbook_updates', {key: input.key, version: input.version,
    updates, evidence: input.evidence})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Unverified lessons can accumulate into policy drift. Keep provenance, contradictions and reviewable versions. Preserve original evidence independently; never replace an indivisible classifier input with a playbook or summary.

## Combinations

`patterns.reflexion`, `patterns.memgpt`, `patterns.self_refine`. Use choose_pattern with a name to load its exact guide.

## Source

[Agentic Context Engineering: Evolving Contexts for Self-Improving Language Models](https://arxiv.org/abs/2510.04618). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
