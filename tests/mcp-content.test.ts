import {test} from 'node:test'
import assert from 'node:assert/strict'
import {httpMCP} from './fixtures/mcp.ts'
import {readContent} from '../machine/ports/content.ts'
import {fileBytes, readFile} from '../machine/files.ts'
import {modelContent} from '../adapters/models/format.ts'
import {mcpOutcome} from '../adapters/mcp/content.ts'

test('MCP media crosses the model and scoped protocol boundaries without base64 prose and retains the original result', async t => {
  const f = await httpMCP(t)
  const image = Buffer.from('controlled-image').toString('base64'), audio = Buffer.from('controlled-audio').toString('base64')
  const original = {content: [
    {type: 'text', text: 'Original response'}, {type: 'image', mimeType: 'image/png', data: image},
    {type: 'audio', mimeType: 'audio/wav', data: audio},
    {type: 'resource', resource: {uri: 'fixture:embedded', mimeType: 'text/plain', text: 'Embedded text'}},
    {type: 'resource_link', uri: 'https://must-not-be-fetched.invalid/file', name: 'External reference'},
  ], structuredContent: {value: 'original'}, _meta: {appPrivate: 'private-result-data'}}
  f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result: original}))
    return true
  })
  const result = await f.call('generate'), content = readContent(result.content)!
  assert.equal(result.isError, false)
  const provider = modelContent(result.content)
  assert.ok(provider)
  const prose = provider.parts.filter(part => 'text' in part).map(part => part.text).join('\n')
  assert.ok(provider.parts.some(part => 'raw' in part && part.raw === image && part.mediaType === 'image/png'))
  assert.ok(provider.parts.some(part => 'raw' in part && part.raw === audio && part.mediaType === 'audio/wav'))
  for (const privateText of [image, audio, 'private-result-data']) assert.equal(prose.includes(privateText), false)
  const retained = content.parts.find(part => 'file' in part)!
  assert.ok('file' in retained)
  const manifest = readFile(await f.machine.value(retained.file.$ref)), chunks: Uint8Array[] = []
  for await (const chunk of fileBytes({get: ref => f.machine.value(ref)}, manifest)) chunks.push(chunk)
  assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), original)
  const scoped = mcpOutcome({status: 'completed', content: result.content})
  assert.ok(scoped.content.some(block => block.type === 'image' && block.data === image))
  assert.ok(scoped.content.some(block => block.type === 'audio' && block.data === audio))
  assert.equal(scoped.content.filter(block => block.type === 'text').some(block => block.text.includes(image)), false)
  assert.equal(f.observed.effects, 1)
})

test('invalid media after an effect retains its exact bytes and refuses the result without replay', async t => {
  const f = await httpMCP(t)
  const original = {content: [{type: 'image', mimeType: 'image/png', data: 'not canonical base64!'}]}
  f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result: original})); return true
  })
  const result = await f.call('generate'), content = readContent(result.content)!
  assert.equal(result.isError, true)
  assert.equal(content.parts.some(part => 'raw' in part), false)
  const retained = content.parts.find(part => 'file' in part)!
  assert.ok('file' in retained)
  const chunks: Uint8Array[] = []
  for await (const chunk of fileBytes({get: ref => f.machine.value(ref)}, readFile(await f.machine.value(retained.file.$ref)))) chunks.push(chunk)
  assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), original)
  assert.equal(f.observed.effects, 1)
})
