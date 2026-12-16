---
name: patterns.self_rag
description: Decide when to retrieve and evaluate relevance and support while generating.
---
## Intent

Make retrieval selective and evaluate whether evidence supports an answer.

## When to use

Use when retrieval is useful only for some requests or some parts of an answer.

## Participants and flow

A retrieval decision chooses whether evidence is needed. Relevance assessment checks passages. Generation and support assessment determine the result or request more evidence.

## Native example

This is the first policy decision. retrieve_and_assess and answer_and_check are supplied routines; both preserve source records and return support assessments. A surrounding policy handles insufficient evidence.

```markdown
---
name: decide_retrieval
description: Decide whether this request needs retrieval.
outputSchema:
  oneOf:
    - const: retrieve
      description: External evidence is necessary to answer this request.
    - const: direct
      description: The supplied evidence is sufficient for this request.
---
Select whether external retrieval is needed. Preserve the original task criteria.
```

The public routine dispatches the finite result with the original input.

```js title="example_self_rag.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const decision = await invoke('decide_retrieval', input)
  const branches = {retrieve: 'retrieve_and_assess', direct: 'answer_and_check'}
  return invoke(branches[decision], input)
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

The original Self-RAG trains reflection tokens in one model. Separate Berry routines can express these decisions but do not reproduce those learned weights. A model's support judgment still needs evaluation against real sources.

## Combinations

`patterns.retrieval_augmented_generation`, `patterns.ircot`, `patterns.critic`. Use choose_pattern with a name to load its exact guide.

## Source

[Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection](https://arxiv.org/abs/2310.11511). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
