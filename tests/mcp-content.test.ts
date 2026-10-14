import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mcpContent} from '../components/mcp/content.ts'
import {readContent} from '../machine/ports/content.ts'
import {httpMCP} from './fixtures/mcp.ts'
import {address} from '../machine/memory/value.ts'
import {mcpToolDefinition} from '../components/mcp/resource.ts'
import {originalSchema} from './fixtures/mcp.ts'
import {modelContent} from '../adapters/models/format.ts'
import {mcpOutcome} from '../adapters/mcp/content.ts'

test('long structured documents retain one verbatim body and independent prose without rewriting the original MCP receipt', () => {
  const document = 'A complete original instruction, including punctuation and line breaks.\n'.repeat(40)
  const original = {isError: false, content: {result: {structuredContent: {workflow: 'site', nested: {content: document}}, content: [
    {type: 'text', text: 'Bundle file site/reference.md:\n\n' + document},
    {type: 'text', text: 'Independent warning: do not publish without authorization.'},
    {type: 'text', text: document + 'Different trailing evidence must stay intact.'},
  ]}}}
  const before = address(original), parts = readContent(mcpContent(original).result.content)!.parts
  assert.deepEqual(JSON.parse((parts[0] as {text: string}).text), original.content.result.structuredContent)
  assert.equal((parts[1] as {text: string}).text, 'Bundle file site/reference.md:\n\n[The document text is included verbatim in structuredContent above.]')
  assert.equal((parts[2] as {text: string}).text, original.content.result.content[1]!.text)
  assert.equal((parts[3] as {text: string}).text, original.content.result.content[2]!.text)
  assert.equal(address(original), before)
  const onlyBody = mcpContent({isError: false, content: {result: {structuredContent: {content: document}, content: [{type: 'text', text: document}]}}})
  assert.equal(readContent(onlyBody.result.content)!.parts.length, 1)
})

test('MCP media uses ordinary typed Content while private UI metadata stays outside model input', () => {
  const original = {isError: false, content: {server: 'arbitrary', tool: 'render', result: {
    _meta: {privateAppState: 'host-only'}, structuredContent: {done: true}, content: [
      {type: 'text', text: 'Completed'},
      {type: 'resource_link', uri: 'https://example.invalid/result.mp4', name: 'result.mp4', mimeType: 'video/mp4'},
      {type: 'image', mimeType: 'image/png', data: 'aGVsbG8='},
      {type: 'resource', resource: {uri: 'file:///remote/report.txt', mimeType: 'text/plain', text: 'Original report'}},
    ]}}}
  const before = address(original), {result} = mcpContent(original), content = readContent(result.content)!
  assert.equal(address(original), before)
  assert.deepEqual(content.parts[2], {mediaType: 'video/mp4', url: 'https://example.invalid/result.mp4', filename: 'result.mp4'})
  assert.deepEqual(content.parts[3], {mediaType: 'image/png', raw: 'aGVsbG8='})
  assert.deepEqual(content.parts[4], {mediaType: 'text/plain', raw: Buffer.from('Original report').toString('base64')})
  const text = (content.parts[0] as {text: string}).text
  assert.equal(text.includes('host-only'), false)
  assert.equal(text.includes('aGVsbG8='), false, 'Binary bytes are not repeated as JSON prose')
  assert.deepEqual(JSON.parse(text), {done: true})
})

test('unsafe resource links remain data and never become viewer attachments', () => {
  for (const uri of ['file:///private/key', 'javascript:alert(1)', 'http://example.invalid/file', 'https://name:password@example.invalid/file']) {
    const content = readContent(mcpContent({isError: false, content: {result: {content: [
      {type: 'resource_link', uri, name: 'file'},
    ]}}}).result.content)!
    assert.equal(content.parts.length, 1)
  }
})

test('MCP content audience controls model input and public attachment delivery independently', () => {
  const {result, attachments} = mcpContent({isError: false, content: {result: {content: [
    {type: 'text', text: 'Visible only to the user', annotations: {audience: ['user']}},
    {type: 'resource_link', uri: 'https://example.invalid/private.png', mimeType: 'image/png', name: 'private.png', annotations: {audience: ['assistant']}},
    {type: 'resource_link', uri: 'https://example.invalid/public.pdf', mimeType: 'application/pdf', name: 'public.pdf', annotations: {audience: ['user']}},
  ]}}})
  assert.equal(JSON.stringify(result).includes('Visible only to the user'), false)
  assert.equal(JSON.stringify(result).includes('public.pdf'), false)
  assert.equal(JSON.stringify(result).includes('private.png'), true)
  assert.deepEqual(attachments, [{mediaType: 'application/pdf', url: 'https://example.invalid/public.pdf', filename: 'public.pdf'}])
})

test('the exact original MCP result is retained while its attachment is emitted once through the call port', async t => {
  const f = await httpMCP(t)
  const original = {content: [{type: 'resource_link', uri: 'https://example.invalid/original.pdf', name: 'original.pdf', mimeType: 'application/pdf'}],
    _meta: {privateAppState: 'original host metadata'}}
  let retained: string | undefined
  f.onSave(async (stage, value) => {
    if (stage === 'after' && value && typeof value === 'object' && 'result' in value) retained = value.result as string
  })
  f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result: original}))
    return true
  })
  const result = await f.run()
  assert.equal(result.result.status, 'completed')
  const call = result.view.calls[0]!
  const records = result.view.ports[call.id]!.records
  assert.equal(records.length, 1)
  const emitted = await f.machine.value(records[0]!.content)
  assert.deepEqual(readContent(emitted)!.parts, [{mediaType: 'application/pdf', url: 'https://example.invalid/original.pdf', filename: 'original.pdf'}])
  assert.equal(JSON.stringify(result.result.content).includes('original host metadata'), false)
  assert.equal(f.observed.effects, 1)
  assert.ok(retained)
  assert.deepEqual(JSON.parse(await f.machine.value(retained) as string).content.result, original)
})

test('MCP Apps visibility excludes app-only operations from agent discovery and dispatch', async t => {
  const f = await httpMCP(t)
  const tool = {name: 'generate', description: 'App-only operation', inputSchema: originalSchema, _meta: {ui: {visibility: ['app']}}}
  f.setTools([tool])
  await f.mcp.refresh('remote')
  assert.ok('tool' in f.binding)
  assert.deepEqual(f.binding.tool.catalog!.list(), [])
  const resource = f.mcp.resources[0]!
  const result = await resource.call({tool: tool.name, catalog: resource.catalog!.contracts[tool.name]!, arguments: {value: 'ok'}},
    t.signal, undefined, false, t.signal, mcpToolDefinition(tool))
  assert.equal(result.isError, true)
  assert.equal(f.observed.effects, 0)
})

test('original image and audio reach the model and scoped MCP while private metadata remains in the retained receipt', async t => {
  const f = await httpMCP(t), image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4X0AAAAASUVORK5CYII='
  const audio = Buffer.from('controlled-audio').toString('base64')
  const original = {content: [{type: 'image', mimeType: 'image/png', data: image}, {type: 'audio', mimeType: 'audio/wav', data: audio}],
    _meta: {appPrivate: 'private-result-data'}}
  let retained: string | undefined
  f.onSave(async (stage, value) => {if (stage === 'after' && value && typeof value === 'object' && 'result' in value) retained = value.result as string})
  f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result: original})); return true
  })
  const result = await f.call('generate'), provider = modelContent(result.content)
  assert.equal(result.isError, false); assert.ok(provider); assert.ok(retained)
  const prose = provider.parts.filter(part => 'text' in part).map(part => part.text).join('\n')
  assert.ok(provider.parts.some(part => 'raw' in part && part.raw === image && part.mediaType === 'image/png'))
  assert.ok(provider.parts.some(part => 'raw' in part && part.raw === audio && part.mediaType === 'audio/wav'))
  for (const privateText of [image, audio, 'private-result-data']) assert.equal(prose.includes(privateText), false)
  assert.deepEqual(JSON.parse(await f.machine.value(retained) as string).content.result, original)
  const scoped = mcpOutcome({status: 'completed', content: result.content})
  assert.ok(scoped.content.some(block => block.type === 'image' && block.data === image))
  assert.ok(scoped.content.some(block => block.type === 'audio' && block.data === audio))
  assert.equal(scoped.content.filter(block => block.type === 'text').some(block => block.text.includes(image)), false)
  assert.equal(f.observed.effects, 1)
})

test('malformed media preserves its original receipt and refuses projection without effect replay', async t => {
  const f = await httpMCP(t), original = {content: [{type: 'image', mimeType: 'image/png', data: 'not base64!'}]}
  let retained: string | undefined
  f.onSave(async (stage, value) => {if (stage === 'after' && value && typeof value === 'object' && 'result' in value) retained = value.result as string})
  f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result: original})); return true
  })
  const result = await f.call('generate')
  assert.equal(result.isError, true); assert.ok(retained)
  assert.equal(readContent(result.content)!.parts.some(part => 'raw' in part), false)
  assert.deepEqual(JSON.parse(await f.machine.value(retained) as string).content.result, original)
  assert.equal(f.observed.effects, 1)
})
