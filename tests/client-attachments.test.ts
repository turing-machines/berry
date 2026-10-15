import {test} from 'node:test'
import assert from 'node:assert/strict'
import {attachmentInfo, attachmentAllowance, attachmentLimit, inlineAttachment} from '../clients/app/src/attachment.ts'

test('attachment allowance includes retained files, multiple picks and exact padded inline bytes', async () => {
  const file = {mediaType: 'video/mp4', filename: 'reference.mp4', bytes: attachmentLimit - 1, file: {$ref: 'sha256:' + 'a'.repeat(64)}}
  assert.equal(attachmentAllowance([file, {mediaType: 'text/plain', raw: 'YQ=='}]), 0)
  assert.throws(() => attachmentAllowance([file], 2), /100 MiB/)
  assert.equal(attachmentInfo(file).size, attachmentLimit - 1)
  assert.deepEqual(await inlineAttachment(new Blob(['a'], {type: 'text/plain'}), 'a.txt'), {mediaType: 'text/plain', filename: 'a.txt', raw: 'YQ=='})
})
