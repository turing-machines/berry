import {test} from 'node:test'
import assert from 'node:assert/strict'
import {attachmentBytes, attachmentInfo, inlineAttachment} from '../clients/app/src/attachment.ts'
import {draftContent, draftOf} from '../clients/app/src/conversation.ts'
import {inlined} from '../machine/ports/content.ts'
import {withProvenance} from '../machine/ports/annotation.ts'
import {workspaceFile} from '../clients/app/src/annotation.ts'

test('attachments of any size count retained files and exact padded inline bytes', async () => {
  // A retained file of any size is a reference; the message never carries its bytes.
  const file = {mediaType: 'video/mp4', filename: 'reference.mp4', bytes: 5 * 1024 * 1024 * 1024, file: {$ref: 'sha256:' + 'a'.repeat(64)}}
  assert.equal(attachmentBytes(file), 5 * 1024 * 1024 * 1024)
  assert.equal(attachmentBytes({mediaType: 'text/plain', raw: 'YQ=='}), 1)
  assert.equal(attachmentInfo(file).details, 'MP4 · 5120 MB')
  assert.deepEqual(await inlineAttachment(new Blob(['a'], {type: 'text/plain'}), 'a.txt'), {mediaType: 'text/plain', filename: 'a.txt', raw: 'YQ=='})
  // A small part travels in the message; a large one or a video is retained first.
  assert.equal(inlined(16, 'image/png'), true)
  assert.equal(inlined(16, 'image/png', 3 * 1024 * 1024), false)
  assert.equal(inlined(0, 'video/mp4'), false)
})

test('a draft is sent as its staged parts, then the typed text, and a message reads back as that draft', () => {
  const quote = withProvenance({text: 'a\nb'}, [workspaceFile({machineId: 'm', generation: 1}, 'workspace:main', 'notes.md')])
  const image = {mediaType: 'image/png', raw: 'iVBORw==', filename: 'selection.png'}
  assert.equal(draftContent({text: ' Plain ', parts: []}), 'Plain')
  assert.deepEqual(draftContent({text: ' Rename this ', parts: [quote, image]}), {parts: [quote, image, {text: 'Rename this'}]})
  // A quote alone is a message; it is never read back as typed text.
  assert.deepEqual(draftContent({text: '  ', parts: [quote]}), {parts: [quote]})
  assert.deepEqual(draftOf({parts: [quote]}), {text: '', parts: [quote]})
  assert.deepEqual(draftOf({parts: [quote, image, {text: 'Rename this'}]}), {text: 'Rename this', parts: [quote, image]})
  assert.deepEqual(draftOf('Plain'), {text: 'Plain', parts: []})
  // Text staged without a known source, followed by nothing typed, reads back as typed text.
  assert.deepEqual(draftOf({parts: [image, {text: 'Pasted'}]}), {text: 'Pasted', parts: [image]})
})
