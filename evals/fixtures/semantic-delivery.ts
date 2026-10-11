import assert from 'node:assert/strict'
import type {Json} from '../../machine/memory/value.ts'
import {readContent} from '../../machine/ports/content.ts'

// Semantic text is authored by the caller; attachment bytes are transport data.
// Compare each against its own retained source, not against the last utterance.
export function assertSemanticDelivery(actual: Json | undefined, message: unknown, original: Json): asserts message is string {
  assert.equal(typeof message, 'string', 'The caller must formulate a self-contained message')
  assert.ok((message as string).trim())
  const originals = Array.isArray(original) ? original : [original]
  const parts = originals.flatMap(value => readContent(value)?.parts ?? [])
  if (parts.some(part => !('text' in part))) {
    const content = readContent(actual)
    assert.ok(content, 'Attachments require the ordinary Content envelope')
    assert.deepEqual(content.parts[0], {text: message})
    assert.deepEqual(content.parts.slice(1), parts, 'All original attachment parts and surrounding text stay exact')
  } else assert.equal(actual, message, 'Deliver the accepted semantic message, not the latest user fragment')
}
