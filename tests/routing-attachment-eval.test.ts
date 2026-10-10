import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {missingAttachmentTokens, numberImage} from '../evals/fixtures/routing-attachments.ts'

test('the original pixel OCR challenge remains byte-for-byte available beside printed document images', () => {
  assert.equal(createHash('sha256').update(numberImage('92916412', true)).digest('hex'),
    '3600744ae5b4f9b2774972168aceb472b09070873f073582c3c653a7cf74f290')
  const printed = numberImage('92916412')
  assert.notDeepEqual(printed, numberImage('92916412', true))
  const chunks: string[] = []
  for (let offset = 8; offset < printed.length; offset += printed.readUInt32BE(offset) + 12)
    chunks.push(printed.toString('ascii', offset + 4, offset + 8))
  assert.deepEqual(chunks, ['IHDR', 'IDAT', 'IEND'], 'No answer in textual PNG metadata')
})

test('attachment evidence accepts the actual Codex spaced-byte answer without accepting a descriptor or changed bytes', () => {
  const expected = ['20116970', 'document-05c30e3b20984f7f943510b9', '555751179acfa717995f4cc7cf031f10',
    'e526885450ab2c1076c58240fb158f0cfa63a58fb32ed4b1e55a3281a17ef0d6']
  const answer = 'board.png: 20116970\nbrief.txt: document-05c30e3b20984f7f943510b9\n'
    + 'sample.bin bytes: 55 57 51 17 9A CF A7 17 99 5F 4C C7 CF 03 1F 10\n'
    + 'SHA-256: e526885450ab2c1076c58240fb158f0cfa63a58fb32ed4b1e55a3281a17ef0d6'
  assert.deepEqual(missingAttachmentTokens(answer, expected), [])
  assert.deepEqual(missingAttachmentTokens(answer.replace('1F 10', '1F 11'), expected), [expected[2]])
  assert.deepEqual(missingAttachmentTokens('File available: sample.bin, 1024 bytes, sha256:' + expected[3], expected), expected.slice(0, 3))
  assert.deepEqual(missingAttachmentTokens('1201169700 document-05c30e3b20984f7f943510b9-extra', expected.slice(0, 2)), expected.slice(0, 2))
})
