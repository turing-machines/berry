---
name: patterns.multiagent_debate
title: Multiagent Debate
description: Let independent solvers inspect peer arguments and revise their answers over bounded rounds.
---
## Intent

Expose disagreements and alternative arguments before choosing an answer.

## When to use

Use when diverse proposals and mutual critique can reveal errors that one pass misses.

## Participants and flow

Initial solvers work independently. In each round, participants receive the same frozen previous-round answers and produce revisions. A final judge or explicit vote selects the result.

## Native example

Input positions have stable unique IDs. revise_position returns the same participant ID and its new answer. A caller bounds rounds and defines a final decision policy; different participants may use the same or different models.

```markdown
---
name: example_multiagent_debate
description: Run one simultaneous debate round from a frozen snapshot.
language: javascript
input:
  type: object
tools:
  - revise_position
---
export default async function(input, tools) {
  const previous = input.positions
  const positions = await Promise.all(previous.map(position =>
    tools.revise_position({request: input.request, participant: position.id,
      own: position, peers: previous.filter(peer => peer.id !== position.id)})))
  return {...input, positions, rounds: input.rounds + 1}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Consensus can be social convergence on a false claim. Do not make later participants see only a convenient subset of peers or silently replace their original goals. Retain disagreements and independent evidence.

## Combinations

`patterns.self_consistency`, `patterns.mixture_of_agents`, `patterns.evaluator_optimizer`. Use choose_pattern with a name to load its exact guide.

## Source

[Improving Factuality and Reasoning through Multiagent Debate](https://arxiv.org/abs/2305.14325). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
