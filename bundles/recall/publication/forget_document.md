---
name: forget_document
description: Remove all current passages with this declared document identity from the selected corpus in one compared update. Original History and Content remain retained. This does not delete the external source or revoke another copy. No inference, retry or removal outside this corpus.
language: javascript
tools: [index.inspect, index.page, index.update]
input:
  type: object
  properties:
    document: {type: string}
  required: [document]
  additionalProperties: false
---
export default async function (input, tools) {
  if (!input.document.trim() || input.document.length > 128) throw new Error('Supply a bounded exact document identity.');
  const corpus = await tools['index.inspect']({}), remove = [];
  let after = 0;
  do {
    const page = await tools['index.page']({version: corpus.version, after});
    for (const {passage} of page.items) if (passage.provenance?.document === input.document) remove.push(passage.id);
    after = page.next;
  } while (after !== null);
  if (remove.length > corpus.limits.updatePassages) throw new Error('This source exceeds one atomic removal. Inspect and explicitly remove bounded passage sets. Nothing was removed.');
  return remove.length ? tools['index.update']({version: corpus.version, remove}) : corpus;
}
