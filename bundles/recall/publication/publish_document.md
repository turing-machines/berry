---
name: publish_document
description: Copy an explicitly selected original text document into the chosen corpus, replacing only that declared document's passages. This exports text to every principal with corpus read access. Supply a stable document ID and an explicit source revision. At most 65536 UTF-8 bytes; chunks preserve original text and byte offsets. Unchanged text in the same space retains its vector; changed text becomes unindexed. No model, external source read or automatic retry. Source labels are declarations, not attested provenance.
language: javascript
tools: [index.inspect, index.page, index.update]
input:
  type: object
  properties:
    document: {type: string, description: 'Stable caller-owned document identity, at most 128 characters.'}
    revision: {type: string, description: Exact source version or an explicit caller revision for a note.}
    text: {type: string, description: Complete original source text. Empty text is refused; use forget_document to remove membership.}
    origin: {type: string}
    metadata: {type: object, additionalProperties: true, description: Publisher-declared bounded context and original source locator. Never a permission grant.}
  required: [document, revision, text]
  additionalProperties: false
---
export default async function (input, tools) {
  const size = text => encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, 'x').length;
  if (!input.document.trim() || input.document.length > 128 || !input.revision.trim() || input.revision.length > 1024
      || !input.text.trim() || size(input.text) > 65536) throw new Error('Supply a bounded complete original document and revision. Nothing was published.');
  size(input.document); size(input.revision);
  const corpus = await tools['index.inspect']({});
  const chunkBytes = Math.min(2048, corpus.limits.passageBytes), passages = [];
  let text = '', bytes = 0, startByte = 0;
  const flush = () => {
    if (!text.trim()) throw new Error('A source segment contains only whitespace and cannot be represented by this profile. Nothing was published; select smaller source documents explicitly.');
    passages.push({id: input.document + ':' + startByte, text,
      ...(input.origin === undefined ? {} : {origin: input.origin}),
      ...(input.metadata === undefined ? {} : {metadata: input.metadata}),
      provenance: {document: input.document, revision: input.revision, startByte, endByte: startByte + bytes}});
    startByte += bytes; text = ''; bytes = 0;
  };
  for (const character of input.text) {
    const count = size(character);
    if (bytes + count > chunkBytes) flush();
    text += character; bytes += count;
  }
  flush();
  const ids = new Set(passages.map(passage => passage.id)), existing = [];
  let after = 0;
  do {
    const page = await tools['index.page']({version: corpus.version, after});
    for (const {passage} of page.items) {
      if (passage.provenance?.document === input.document) existing.push(passage);
      else if (ids.has(passage.id)) throw new Error('A passage ID belongs to another source. Nothing was published.');
    }
    after = page.next;
  } while (after !== null);
  const remove = existing.filter(passage => !ids.has(passage.id)).map(passage => passage.id);
  const upsert = passages.filter(passage => !existing.some(old => old.id === passage.id && old.text === passage.text
    && old.origin === passage.origin && JSON.stringify(old.metadata) === JSON.stringify(passage.metadata) && old.provenance.revision === passage.provenance.revision
    && old.provenance.startByte === passage.provenance.startByte && old.provenance.endByte === passage.provenance.endByte))
    .map(passage => ({passage}));
  if (upsert.length + remove.length > corpus.limits.updatePassages)
    throw new Error('This document exceeds one atomic update. Explicitly partition it into smaller source documents. Nothing was published.');
  if (!upsert.length && !remove.length) return corpus;
  return tools['index.update']({version: corpus.version, upsert, remove});
}
