---
name: search_history
description: Search one explicitly populated Recall corpus and return original passages with their exact history locators. Lexical search calls no model. Semantic mode requires an explicitly selected embedding binding and a completely indexed corpus in its original space. Absence from this corpus is not absence from all conversations. Scores are ranking signals; read supporting originals before asserting details. No implicit mode fallback, indexing or retry.
language: javascript
catalog: true
input:
  type: object
  properties:
    corpus: {type: string, description: Exact granted retrieval component prefix.}
    query: {type: string}
    mode: {type: string, enum: [lexical, semantic]}
    embedding: {type: string, description: "Exact granted embedding binding, required only for semantic search."}
    limit: {type: integer, minimum: 1, maximum: 16}
  required: [corpus, query]
  additionalProperties: false
---
export default async function(input, tools, invocation) {
  const operation = name => {
    const selected = invocation.catalog().find(tool => tool.binding === name);
    if (!selected) throw new Error('The selected operation is unavailable or not granted: ' + name);
    return tools[selected.name];
  };
  if (!input.query.trim() || encodeURIComponent(input.query).replace(/%[0-9A-F]{2}/g, 'x').length > 8192) throw new Error('Supply a bounded nonempty query.');
  const search = operation(input.corpus + '.search');
  const corpus = await operation(input.corpus + '.inspect')({}), mode = input.mode ?? 'lexical';
  const query = {query: input.query, version: corpus.version, mode, ...(input.limit ? {limit: input.limit} : {})};
  if (mode === 'semantic') {
    if (!input.embedding || !corpus.space || !corpus.passages || corpus.missing) throw new Error('Semantic search requires a selected embedding binding and a completely indexed corpus. No inference was requested.');
    const embedded = await operation(input.embedding)({space: corpus.space.space, purpose: 'query', texts: [input.query]});
    if (embedded.space !== corpus.space.space || embedded.purpose !== 'query' || embedded.vectors?.length !== 1) throw new Error('The original query embedding does not match this corpus.');
    query.space = corpus.space.space; query.vector = embedded.vectors[0];
  } else if (input.embedding) throw new Error('Lexical search does not accept an embedding binding.');
  return search(query);
}
