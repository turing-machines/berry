import {test} from 'node:test'
import assert from 'node:assert/strict'
import {GatewayClient, type ChatSubmission, type GenerationProfile} from '@berry/cloud-client/gateway'
import {CloudGeneration} from '../adapters/models/cloud.ts'
import {descriptor, profile, receipt, enrollmentId} from './fixtures/cloud-model.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import {validateValue, type ToolDefinition} from '../machine/control/tool-definition.ts'

const request: GenerationInput = {instructions: 'Preserve original observations.', input: 'An ordinary question', turns: [], tools: []}
const selected: GenerationProfile = {...profile, profile: 'berry-cloud-chat-stream-v1', reservation: 'estimated-tokens-v1'}
const described = {...descriptor, interaction: 'stream' as const, input_modalities: ['text', 'image'],
  port: {input: false, output: true, limits: {messages: 16384, bytes: 2097152, pending: 1}}}
const frame = (delta: unknown, reason: string | null = null) => `data: ${JSON.stringify({id: 'gen-controlled', model: profile.model,
  choices: [{index: 0, delta, finish_reason: reason}]})}\n\n`

test('Cloud Chat prepares the complete tool catalog and immutable image parts without vendor credentials or IO', () => {
  const client = new GatewayClient('https://cloud.example', enrollmentId, async () => {throw new Error('Preparation cannot read credentials')})
  const model = new CloudGeneration(described, selected, client, {identity: 'fixture-account'}, true)
  const tools = Array.from({length: 64}, (_, index) => ({name: 'tool_' + index, description: 'An explicitly granted tool.', input: {type: 'object' as const}}))
  const prepared = model.prepare({...request, instructions: 'x'.repeat(30000), tools,
    input: {parts: [{text: 'Describe the attached image.'}, {mediaType: 'image/png', raw: 'eA=='}]}}, descriptor.defaults) as {input: string}
  const body = JSON.parse(prepared.input)
  assert.equal(body.stream, true); assert.equal(body.tools.length, 64)
  assert.deepEqual(body.messages[1].content[1], {type: 'image_url', image_url: {url: 'data:image/png;base64,eA==', detail: 'auto'}})
  assert.match(JSON.stringify(model.admission), /server-estimated/)
  assert.throws(() => model.prepare({...request, input: {parts: [{mediaType: 'image/png', url: 'https://external.example/image.png'}]}}, descriptor.defaults), /immutable/)
})

test('Cloud Chat streams text, retains native function continuation and recovers through GET without another dispatch', async () => {
  let accepted: ChatSubmission | undefined, complete = true
  const methods: string[] = [], emitted: {id: string; content?: unknown}[] = []
  const reasoning = {type: 'reasoning.encrypted', format: 'xai-responses-v1', id: 'original', index: 0, data: 'opaque-ciphertext'}
  const source = frame({role: 'assistant', content: 'Retained 🌍', reasoning_details: [reasoning]})
    + frame({tool_calls: [{index: 0, type: 'function', id: 'tool-call', function: {name: 'record', arguments: '{"value":'}}]})
    + frame({tool_calls: [{index: 0, function: {arguments: '7}'}}]}, 'tool_calls') + 'data: [DONE]\n\n'
  const client = new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async (_url, init) => {
    methods.push(init!.method!)
    if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); throw new Error('Lost HTTP acknowledgement')}
    const base = receipt(accepted!)
    return Response.json({...base, phase: 'settled', lines: [{...base.lines[0], charged: '10'}], observations: [
      {...base.observations[0], detail: {status: 200, format: 'sse'}},
      {...base.observations[1], bodyBase64: Buffer.from(complete ? source : source.slice(0, -14)).toString('base64')},
      {...base.observations[2], detail: {replayComplete: complete, success: complete}},
    ]})
  })
  const model = new CloudGeneration(described, selected, client, {identity: 'fixture-account'}, true)
  const tools = [{name: 'record', description: 'Record a value.', input: {type: 'object' as const, properties: {value: {type: 'integer' as const}}, required: ['value']}}]
  const prepared = model.prepare({...request, tools}, descriptor.defaults)
  const call = {id: 'cloud-chat-call', signal: AbortSignal.timeout(10000), port: {
    emit: async (message: {id: string; content?: unknown}) => emitted.push(message),
    emitBatch: async (messages: readonly {id: string; content?: unknown}[]) => messages.map(message => emitted.push(message)),
    receive: async () => {throw new Error('This output-only fixture must not receive input')},
  }}
  const result = await model.execute(prepared, call), content = result.content as GenerationResult
  assert.equal(content.status, 'tool_calls'); assert.equal(content.text, 'Retained 🌍')
  assert.equal(content.calls[0]!.name, 'record'); assert.deepEqual(content.calls[0]!.args, {value: 7})
  assert.equal(emitted.map(item => item.content).join(''), 'Retained 🌍')
  assert.ok(emitted.every(item => item.id.includes('/chat/')))
  const count = emitted.length
  assert.deepEqual(await model.recover(prepared, call), result)
  assert.deepEqual(emitted.slice(count), emitted.slice(0, count), 'Replay preserves the original publication identities')
  const continuation = JSON.parse((model.prepare({...request, tools, turns: [{response: content,
    results: [{id: 'tool-call', outcome: {status: 'completed', content: 'Recorded.'}}]}]}, descriptor.defaults) as {input: string}).input)
  assert.equal(continuation.messages[2].tool_calls[0].function.arguments, '{"value":7}')
  assert.equal(continuation.messages[3].role, 'tool')
  assert.deepEqual(continuation.messages[2].reasoning_details, [reasoning], 'The next request preserves the exact opaque provider continuation')
  assert.throws(() => model.prepare({...request, tools, turns: [{response: content,
    results: [{id: 'tool-call', outcome: {status: 'completed', content: 'Recorded.'}}]}]}, descriptor.defaults, true), /reasoning|context/i,
    'Editing retained context cannot silently replay signed or encrypted reasoning')
  complete = false
  assert.equal(await model.recover(prepared, call), undefined)
  assert.equal(methods.filter(method => method === 'POST').length, 1)
})

test('length-limited Chat function proposals remain incomplete and never execute', async () => {
  let accepted: ChatSubmission | undefined
  const source = frame({role: 'assistant', tool_calls: [{index: 0, type: 'function', id: 'unfinished', function: {name: 'record', arguments: '{'}}]}, 'length') + 'data: [DONE]\n\n'
  const client = new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async (_url, init) => {
    if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); return Response.json(receipt(accepted!, undefined, 'pending'))}
    const base = receipt(accepted!)
    return Response.json({...base, observations: [{...base.observations[0], detail: {status: 200, format: 'sse'}},
      {...base.observations[1], bodyBase64: Buffer.from(source).toString('base64')}, base.observations[2]]})
  })
  const model = new CloudGeneration(described, selected, client, {identity: 'fixture-account'}, true)
  const prepared = model.prepare(request, descriptor.defaults)
  const result = (await model.execute(prepared, {id: 'unfinished-call', signal: AbortSignal.timeout(10000), port: {
    emit: async () => 1, emitBatch: async () => [],
    receive: async () => {throw new Error('This output-only fixture must not receive input')},
  }})).content as GenerationResult
  assert.equal(result.status, 'incomplete'); assert.deepEqual(result.calls, [])
  assert.ok(JSON.stringify(result.metadata).includes(Buffer.from(source).toString('base64')))
})

test('Chat retains root schema alternatives through a reversible envelope and preserves original native continuation', async () => {
  let accepted: ChatSubmission | undefined, encoded: unknown = {input: {path: 'note.txt', replacement: 'Retained.'}}
  const tool: ToolDefinition = {name: "computer_edit_text", description: 'Apply one explicitly selected edit.', input: {type: 'object', properties: {path: {type: 'string'}, replacement: {type: 'string'}, remove: {const: true}},
    required: ['path'], oneOf: [{type: 'object', required: ['replacement']}, {type: 'object', required: ['remove']}], additionalProperties: false}}
  const client = new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async (_url, init) => {
    if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); return Response.json(receipt(accepted!, undefined, 'pending'))}
    return Response.json(receipt(accepted!, {id: 'gen-controlled', model: profile.model, choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: null,
      tool_calls: [{id: 'edit-1', type: 'function', function: {name: "computer_edit_text", arguments: JSON.stringify(encoded)}}]}}], usage: {prompt_tokens: 1, completion_tokens: 1}}))
  })
  const model = new CloudGeneration(descriptor, {...selected, profile: 'berry-cloud-chat-request-v1'}, client, {identity: 'fixture'}, true)
  const prepared = model.prepare({...request, tools: [tool]}, descriptor.defaults) as {input: string; tools: ToolDefinition[]; toolCodec: string}
  const parameters = JSON.parse(prepared.input).tools[0].function.parameters
  assert.equal(prepared.toolCodec, 'object-root-v1'); assert.equal(parameters.oneOf, undefined)
  assert.deepEqual(parameters.properties.input, tool.input); assert.deepEqual(prepared.tools, [tool])
  const call = {id: 'root-schema-call', signal: AbortSignal.timeout(10000)}
  const result = (await model.execute(prepared, call)).content as GenerationResult
  assert.deepEqual(result.calls[0]!.args, {path: 'note.txt', replacement: 'Retained.'})
  validateValue(result.calls[0]!.args, tool.input!)
  assert.ok(JSON.stringify(result.continuation).includes('\\"input\\"'))
  encoded = {path: 'note.txt', replacement: 'Missing envelope'}
  const invalid = (await model.recover(prepared, call))!.content as GenerationResult
  assert.match(invalid.calls[0]!.error!, /under input/); assert.equal(invalid.calls[0]!.args, undefined)
})
