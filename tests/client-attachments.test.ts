import {test} from 'node:test'
import assert from 'node:assert/strict'
import {attachmentInfo, attachmentAllowance, attachmentLimit, inlineAttachment, inlined} from '../clients/app/src/attachment.ts'
import {commentMessage} from '../clients/app/src/selection-comment.ts'
import {blockQuote, readReply, replyText} from '../clients/app/src/reply.ts'
import {workspaceFile} from '../clients/app/src/annotation.ts'

test('attachment allowance includes retained files, multiple picks and exact padded inline bytes', async () => {
  const file = {mediaType: 'video/mp4', filename: 'reference.mp4', bytes: attachmentLimit - 1, file: {$ref: 'sha256:' + 'a'.repeat(64)}}
  assert.equal(attachmentAllowance([file, {mediaType: 'text/plain', raw: 'YQ=='}]), 0)
  assert.throws(() => attachmentAllowance([file], 2), /100 MiB/)
  assert.equal(attachmentInfo(file).size, attachmentLimit - 1)
  assert.deepEqual(await inlineAttachment(new Blob(['a'], {type: 'text/plain'}), 'a.txt'), {mediaType: 'text/plain', filename: 'a.txt', raw: 'YQ=='})
})

test('a reply is the message\'s leading block quote, which every reader reads back, old messages included', () => {
  assert.equal(blockQuote('\n  first line\n\nsecond  \n'), '>   first line\n>\n> second')
  // Where the quote came from is never part of the text.
  assert.equal(replyText({quote: 'a\nb', annotation: workspaceFile('notes.md')}, ' Rename this '), '> a\n> b\n\nRename this')
  assert.equal(replyText({quote: 'only a quote'}, '  '), '> only a quote')
  assert.equal(replyText(undefined, 'Plain'), 'Plain')
  assert.deepEqual(readReply('> a\n> b\n\nRename this'), {quote: 'a\nb', text: 'Rename this'})
  assert.deepEqual(readReply('> only a quote'), {quote: 'only a quote', text: ''})
  // A message sent before replies existed, with Windows line ends, reads the same way.
  assert.deepEqual(readReply('> Older quote\r\n\r\nOlder reply'), {quote: 'Older quote', text: 'Older reply'})
  // A quote that runs into text without a blank line is the message's own Markdown, not a reply.
  assert.deepEqual(readReply('> a\ncontinued'), {text: '> a\ncontinued'})
  assert.deepEqual(readReply('Text > not a quote'), {text: 'Text > not a quote'})
  for (const reply of [{quote: 'one'}, {quote: '  indented\n\nafter a gap'}]) {
    const text = replyText(reply, 'comment'), read = readReply(text)
    assert.equal(replyText(read.quote === undefined ? undefined : {quote: read.quote}, read.text), text)
  }
})

test('a comment replies to selected text and attaches a selected area as one image', async () => {
  const never = async () => {throw new Error('Text is quoted, not attached')}
  assert.deepEqual(await commentMessage({kind: 'text', text: 'a\nb'}, ' Rename this ', never), {text: 'Rename this', attachments: [], reply: {quote: 'a\nb'}})
  assert.deepEqual(await commentMessage({kind: 'text', text: 'only a quote'}, '  ', never), {text: '', attachments: [], reply: {quote: 'only a quote'}})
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
