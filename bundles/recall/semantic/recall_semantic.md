---
name: recall_semantic
description: Embed this exact query through vectors-embedding and search the explicitly populated index corpus in its original space. Model and index operations pass through ordinary Control grants and Usage. A corpus change, model refusal, loss or incompatible result stops this invocation; there is no retry, mode fallback or space substitution. A completed result verifies passage retention and ranking only, not relevance or factual truth. Configure index and vectors separately and grant their named operations.
language: javascript
tools:
  - index.inspect
  - index.search
  - vectors-embedding
input:
  type: object
  properties:
    query:
      type: string
      description: Original nonblank well-formed text, at most 8192 UTF-8 bytes in the finite retrieval profile. Invalid input is refused before embedding.
    limit:
      type: integer
      minimum: 1
      maximum: 16
  required: [query]
  additionalProperties: false
---
export default async function (input, tools) {
  if (!input.query.trim()) throw new Error('Supply a nonempty retrieval query. No embedding was requested.');
  // URI encoding rejects lone surrogates and represents each UTF-8 byte either
  // directly as ASCII or as one percent escape; the original query stays intact.
  let encoded;
  try { encoded = encodeURIComponent(input.query); }
  catch { throw new Error('Supply well-formed Unicode. No embedding was requested.'); }
  const corpus = await tools['index.inspect']({});
  if (encoded.replace(/%[0-9A-F]{2}/g, 'x').length > corpus.limits.passageBytes) throw new Error('The query exceeds the retrieval resource UTF-8 byte bound. No embedding was requested.');
  if (!corpus.space || !corpus.passages || corpus.missing) throw new Error('The selected corpus is not completely indexed. Populate and index it explicitly, or choose lexical recall. No embedding was requested.');
  const result = await tools['vectors-embedding']({space: corpus.space.space, purpose: 'query', texts: [input.query]});
  if (!result || result.space !== corpus.space.space || result.purpose !== 'query' || !Array.isArray(result.vectors) || result.vectors.length !== 1
      || !Array.isArray(result.vectors[0]) || result.vectors[0].length !== corpus.space.dimensions) {
    throw new Error('The original embedding result does not match the requested query operation. Inspect its retained outcome; no search or retry was requested.');
  }
  return tools['index.search']({...input, version: corpus.version, mode: 'semantic', space: corpus.space.space, vector: result.vectors[0]});
}
