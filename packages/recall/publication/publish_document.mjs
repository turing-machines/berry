import {replaceDocument} from './document.mjs'

/**
 * Copy an explicitly selected original text document into the chosen corpus, replacing only that declared document's passages. This exports text to every principal with corpus read access. Supply a stable document ID and an explicit source revision. At most 65536 UTF-8 bytes; chunks preserve original text and byte offsets. Unchanged text in the same space retains its vector; changed text becomes unindexed. No model, external source read or automatic retry. Source labels are declarations, not attested provenance.
 * @param {{document: string, revision: string, text: string, origin?: string}} input
 */
export async function publish_document(input, ctx) {
  if (!input.document.trim() || input.document.length > 128 || !input.revision.trim() || input.revision.length > 1024
    || ![input.document, input.revision, input.text].every(value => value.isWellFormed())
    || !input.text.trim() || new TextEncoder().encode(input.text).byteLength > 65536) throw new Error('Supply a complete bounded Unicode document and revision')
  const passages = []
  let text = '', bytes = 0, startByte = 0
  function flush() {
    if (!text.trim()) throw new Error('A whitespace-only segment cannot be published')
    passages.push({id: input.document + ':' + startByte, text, ...(input.origin === undefined ? {} : {origin: input.origin}),
      provenance: {document: input.document, revision: input.revision, startByte, endByte: startByte + bytes}})
    startByte += bytes
    text = ''
    bytes = 0
  }
  for (const character of input.text) {
    const count = new TextEncoder().encode(character).byteLength
    if (bytes + count > 2048) flush()
    text += character
    bytes += count
  }
  flush()
  return replaceDocument(ctx, input.document, passages)
}
