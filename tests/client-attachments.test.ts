import {test} from 'node:test'
import assert from 'node:assert/strict'
import {attachmentInfo, attachmentAllowance, attachmentLimit, inlineAttachment, inlined} from '../clients/app/src/attachment.ts'
import {commentMessage, quote} from '../clients/app/src/selection-comment.ts'

test('attachment allowance includes retained files, multiple picks and exact padded inline bytes', async () => {
  const file = {mediaType: 'video/mp4', filename: 'reference.mp4', bytes: attachmentLimit - 1, file: {$ref: 'sha256:' + 'a'.repeat(64)}}
  assert.equal(attachmentAllowance([file, {mediaType: 'text/plain', raw: 'YQ=='}]), 0)
  assert.throws(() => attachmentAllowance([file], 2), /100 MiB/)
  assert.equal(attachmentInfo(file).size, attachmentLimit - 1)
  assert.deepEqual(await inlineAttachment(new Blob(['a'], {type: 'text/plain'}), 'a.txt'), {mediaType: 'text/plain', filename: 'a.txt', raw: 'YQ=='})
})

test('a comment quotes selected text line by line and attaches a selected area as one image', async () => {
  assert.equal(quote('\n  first line\n\nsecond  \n'), '>   first line\n>\n> second')
  const never = async () => {throw new Error('Text is quoted, not attached')}
  assert.deepEqual(await commentMessage({kind: 'text', text: 'a\nb'}, ' Rename this ', never), {text: '> a\n> b\n\nRename this', attachments: []})
  assert.deepEqual(await commentMessage({kind: 'text', text: 'only a quote'}, '  ', never), {text: '> only a quote', attachments: []})
  const image = new Blob([new Uint8Array(16)], {type: 'image/png'}), named: string[] = []
  const part = {mediaType: 'image/png', filename: 'selection.png', bytes: 16, file: {$ref: 'sha256:' + 'b'.repeat(64)}}
  assert.deepEqual(await commentMessage({kind: 'image', image}, 'Too dark', async (file, filename) => {named.push(filename); assert.equal(file, image); return part}),
    {text: 'Too dark', attachments: [part]})
  assert.deepEqual(named, ['selection.png'])
  // A small image travels in the message; a large one or a video is retained first.
  assert.equal(inlined(image), true)
  assert.equal(inlined(image, 3 * 1024 * 1024), false)
  assert.equal(inlined(new Blob([], {type: 'video/mp4'})), false)
})
