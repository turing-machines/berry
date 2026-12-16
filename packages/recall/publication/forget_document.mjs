import {replaceDocument} from './document.mjs'

/**
 * Remove all current passages with this declared document identity from the selected corpus in one compared update. Original History and Content remain retained. This does not delete the external source or revoke another copy. No inference, retry or removal outside this corpus.
 * @param {{document: string}} argument
 */
export async function forget_document(argument, ctx) {
  const {document} = argument
  if (!document.trim() || document.length > 128) throw new Error('Supply a bounded exact document identity')
  return replaceDocument(ctx, document, [])
}
