---
name: index_semantic
description: Derive missing document vectors in the explicit corpus through ordinary Control and Usage. Supply the exact selected model's space, dimensions and normalization. Unchanged indexed text incurs no inference. Each accepted passage update preserves bounded progress. A conflicting edit, lost inference or lost update acknowledgement stops without retry. To change space, explicitly reset the corpus space before invoking this composition. No automatic work on restart.
language: javascript
tools:
  - index.inspect
  - index.page
  - index.update
  - vectors-embedding
input:
  type: object
  properties:
    space:
      type: string
    dimensions:
      type: integer
      minimum: 1
      maximum: 4096
    normalization:
      type: string
      enum: [none, l2]
  required: [space, dimensions, normalization]
  additionalProperties: false
---
export default async function (input, tools) {
  let corpus = await tools['index.inspect']({});
  if (!corpus.passages) throw new Error('Supply original passages before indexing. No embedding was requested.');
  if (corpus.space && (corpus.space.space !== input.space || corpus.space.dimensions !== input.dimensions || corpus.space.normalization !== input.normalization))
    throw new Error('The requested space differs from the selected corpus. Reset space explicitly before deriving new vectors. No embedding was requested.');
  if (corpus.passages * input.dimensions > corpus.limits.vectorValues)
    throw new Error('The complete corpus exceeds the vector allowance in this space. No embedding was requested.');
  if (!corpus.space) corpus = await tools['index.update']({version: corpus.version, space: input});
  // A fixed ordinal remains meaningful after our own vector-only updates. Every
  // page uses the exact returned version; a competing writer stops the call.
  let after = 0;
  do {
    const page = await tools['index.page']({version: corpus.version, after});
    for (const item of page.items) {
      if (item.indexed) continue;
      const result = await tools['vectors-embedding']({space: input.space, purpose: 'document', texts: [item.passage.text]});
      if (!result || result.space !== input.space || result.purpose !== 'document' || !Array.isArray(result.vectors) || result.vectors.length !== 1
          || !Array.isArray(result.vectors[0]) || result.vectors[0].length !== input.dimensions)
        throw new Error('The embedding outcome differs from the requested document operation. No update or retry was requested. Earlier accepted updates remain.');
      corpus = await tools['index.update']({version: corpus.version, upsert: [{passage: item.passage, vector: result.vectors[0]}]});
    }
    after = page.next;
  } while (after !== null);
  return corpus;
}
