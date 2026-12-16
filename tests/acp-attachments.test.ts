import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readPrompt} from '../adapters/acp/prompt.ts'

test('native ACP preserves typed multipart order, exact bytes and original Unicode', () => {
  const parts = [{type: 'text', text: 'Original 🍓'},
    {type: 'image', mimeType: 'image/png', data: 'AP8='},
    {type: 'audio', mimeType: 'audio/wav', data: 'gA=='},
    {type: 'resource', resource: {uri: 'urn:example:document', mimeType: 'text/plain', text: '\uFEFFα\r\nβ'}},
    {type: 'resource', resource: {uri: 'urn:example:binary', mimeType: 'application/octet-stream', blob: 'AAE='}},
    {type: 'resource_link', name: 'Selected', uri: 'https://example.invalid/selected'}]
  assert.deepEqual(readPrompt(parts), parts)
})

test('invalid MIME, incomplete bytes and local or credentialed links refuse the whole native prompt', () => {
  for (const part of [
    {type: 'image', mimeType: 'audio/wav', data: 'AP8='},
    {type: 'audio', mimeType: 'audio/wav', data: 'AB=='},
    {type: 'resource', resource: {uri: 'urn:binary', blob: 'bad'}},
    {type: 'resource_link', name: 'Host file', uri: 'file:///etc/example'},
    {type: 'resource_link', name: 'Credentials', uri: 'https://user:password@example.invalid/'},
  ]) assert.throws(() => readPrompt([{type: 'text', text: 'An earlier valid part'}, part]))
})
