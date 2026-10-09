import {test} from 'node:test'
import assert from 'node:assert/strict'
import {attachmentInfo, attachmentAllowance, attachmentLimit, inlineAttachment} from '../clients/app/src/attachment.ts'

test('file cards distinguish extensions while preserving original names and exact padded sizes', () => {
  for (const [extension, icon] of [['PDF', 'document-text-outline'], ['xlsx', 'grid-outline'], ['pptx', 'easel-outline'], ['zip', 'file-tray-full-outline'], ['ts', 'code-slash-outline']]) {
    const filename = 'a'.repeat(64) + '.' + extension
    const part = {filename, mediaType: 'application/octet-stream', raw: 'YQ=='}
    const info = attachmentInfo(part)
    assert.equal(info.icon, icon)
    assert.equal(info.name, filename)
    assert.equal(info.size, 1)
    assert.equal(info.details, `${extension!.toUpperCase()} · 1 B`)
    assert.equal(part.mediaType, 'application/octet-stream', 'Display hints cannot change the preview contract')
  }
  assert.equal(attachmentInfo({filename: 'image.pdf', mediaType: 'image/png', raw: 'YWJj'}).icon, 'image-outline')
  const remote = attachmentInfo({mediaType: 'application/pdf', url: 'https://example.test/file.pdf'})
  assert.equal(remote.name, 'PDF attachment'); assert.equal(remote.size, undefined); assert.equal(remote.details, 'PDF')
  assert.equal(attachmentInfo({filename: 'file.constructor', mediaType: 'application/octet-stream', raw: ''}).icon, 'document-outline')
})

test('attachment allowance includes retained files, multiple picks and exact padded inline bytes', async () => {
  const file = {mediaType: 'video/mp4', filename: 'reference.mp4', bytes: attachmentLimit - 1, file: {$ref: 'sha256:' + 'a'.repeat(64)}}
  assert.equal(attachmentAllowance([file, {mediaType: 'text/plain', raw: 'YQ=='}]), 0)
  assert.throws(() => attachmentAllowance([file], 2), /100 MiB/)
  assert.equal(attachmentInfo(file).size, attachmentLimit - 1)
  assert.deepEqual(await inlineAttachment(new Blob(['a'], {type: 'text/plain'}), 'a.txt'), {mediaType: 'text/plain', filename: 'a.txt', raw: 'YQ=='})
})
