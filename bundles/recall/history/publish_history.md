---
name: publish_history
description: Explicitly export one bounded page of original conversation text to a chosen installed Recall corpus. This copies text to that corpus's readers. Use history with execution, or native source/agent/session; copy the returned cursor until null. Stable passage IDs make repeated original pages idempotent and retain unchanged vectors. Partial coverage and skipped non-text records remain explicit. No embedding, automatic retry, background scan or navigation. A changed source/corpus stops this invocation; inspect accepted receipts after uncertainty.
language: javascript
catalog: true
input:
  type: object
  properties:
    corpus: {type: string, description: "Exact retrieval component prefix from the granted catalog, such as retained-index."}
    history: {type: object, additionalProperties: true, description: Exact source accepted by read_history.}
    cursor: {type: object, additionalProperties: true}
    after: {type: integer, minimum: 0}
  required: [corpus, history]
  additionalProperties: false
tools: [read_history]
---
export default async function(input, tools, invocation) {
  const operations = {};
  for (const operation of ['inspect', 'page', 'update']) {
    const selected = invocation.catalog().find(tool => tool.binding === input.corpus + '.' + operation);
    if (!selected) throw new Error('The selected corpus operation is unavailable or not granted: ' + operation);
    operations[operation] = tools[selected.name];
  }
  const before = await operations.inspect({});
  const page = await tools.read_history({history: input.history, ...(input.cursor ? {cursor: input.cursor} : {}), ...(input.after === undefined ? {} : {after: input.after})});
  const passages = page.items.map(item => ({id: 'history:' + item.document + ':' + item.field + ':' + item.source.startByte,
    text: item.text, provenance: {document: 'history:' + item.document + ':' + item.field, revision: item.source.digest,
      startByte: item.source.startByte, endByte: item.source.endByte}, metadata: {kind: 'conversation', source: item.source, role: item.role,
      ...(item.title ? {title: item.title} : {}),
      ...(item.at === undefined ? {} : {at: item.at}), ...(item.harness ? {harness: item.harness, location: item.location, cwd: item.cwd} : {})}}));
  const previous = [], final = new Map(page.items.filter(item => item.complete).map(item => ['history:' + item.document + ':' + item.field, item.source.endByte]));
  let after = 0;
  do {
    const stored = await operations.page({version: before.version, after, limit: 64});
    previous.push(...stored.items.map(item => item.passage)); after = stored.next;
  } while (after !== null);
  for (const passage of passages) {
    const old = previous.find(item => item.id === passage.id);
    if (old && (old.metadata?.kind !== 'conversation' || old.provenance?.document !== passage.provenance.document)) throw new Error('A history passage ID belongs to another publisher. Nothing was published.');
  }
  const remove = previous.filter(item => item.metadata?.kind === 'conversation' && final.has(item.provenance?.document)
    && item.provenance.startByte >= final.get(item.provenance.document) && !passages.some(value => value.id === item.id)).map(item => item.id);
  const upsert = passages.map(passage => ({passage}));
  if (upsert.length + remove.length > before.limits.updatePassages) throw new Error('This original page exceeds one atomic corpus update. Nothing was published.');
  const corpus = upsert.length || remove.length ? await operations.update({version: before.version, upsert, remove}) : before;
  return {history: input.history, corpus: {component: input.corpus, ...corpus}, published: passages.length,
    cursor: page.cursor, checkpoint: page.checkpoint, coverage: page.coverage, skipped: page.skipped};
}
