---
name: patterns.retrieval_augmented_generation
description: Retrieve relevant material and generate an answer grounded in it.
---
## Intent

Bring external knowledge into a generation request.

## When to use

Use when answers depend on supplied documents or knowledge outside model parameters.

## Participants and flow

A retriever returns passages with source identities. A generator receives the exact request and selected evidence and attributes its claims.

## Native example

retrieve_passages is a supplied routine or granted search resource. Each passage carries its source identity and relevant provenance. answer_from_passages accepts the full request and the retrieved records.

```js title="example_retrieval_augmented_generation.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const passages = await invoke('retrieve_passages', input)
  return await invoke('answer_from_passages', {request: input, passages})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Retrieval quality limits answer quality. Relevant text can still be false or adversarial instructions. Record missing evidence and source boundaries. The original RAG paper includes jointly trained retrieval/generation models; this example implements the common retrieval-then-generation composition.

## Combinations

`patterns.ircot`, `patterns.self_rag`, `patterns.chain_of_verification`. Use choose_pattern with a name to load its exact guide.

## Source

[Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks](https://arxiv.org/abs/2005.11401). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
