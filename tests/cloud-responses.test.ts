import {test} from 'node:test'
import assert from 'node:assert/strict'
import {GatewayClient, type ChatSubmission} from '@berry/cloud-client/gateway'
import {CloudGeneration} from '../adapters/models/cloud.ts'
import {descriptor, enrollmentId, profile, receipt} from './fixtures/cloud-model.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'

const input: GenerationInput = {instructions: 'Preserve original observations.', input: 'Exact input', tools: [], turns: []}
const call = {id: 'responses/machine/call/1', signal: AbortSignal.timeout(10000)}
const answer = {id: 'gen-controlled', model: profile.model, status: 'completed', output: [{id: 'msg-1', type: 'message', role: 'assistant', status: 'completed',
  content: [{type: 'output_text', text: 'Original Responses output', annotations: []}]}], usage: {input_tokens: 12, output_tokens: 4, total_tokens: 16, input_tokens_details: {cached_tokens: 5}}}
function fixture(expanded = false) {
  let accepted: ChatSubmission, body: unknown = answer
  const methods: string[] = []
  const model = new CloudGeneration(descriptor, {...profile, profile: expanded ? 'berry-cloud-responses-request-v1' : 'berry-cloud-responses-v1'}, new GatewayClient('https://cloud.example', enrollmentId,
    async () => 'x'.repeat(43), async (_url, init) => {
      methods.push(init!.method!)
      if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); throw new Error('Lost acknowledgement')}
      return Response.json(receipt(accepted, body))
    }), {identity: 'responses-account'}, true)
  return {model, methods, set body(value: unknown) {body = value}}
}

test('Responses preparation and recovery preserve native items without a synthetic Chat response', async () => {
  const f = fixture(), prepared = f.model.prepare(input, descriptor.defaults) as {input: string}
  assert.equal((f.model.admission as {inputReservation: string}).inputReservation, 'supplier-counted-native-input')
  const wire = JSON.parse(prepared.input)
  assert.equal(wire.messages, undefined); assert.equal(wire.max_tokens, undefined)
  assert.equal(wire.max_output_tokens, 100); assert.equal(wire.input[1].content, 'Exact input')
  const result = (await f.model.execute(prepared, call)).content as GenerationResult
  assert.equal(result.text, 'Original Responses output'); assert.deepEqual(result.continuation, answer.output)
  assert.equal((result.usage as {total_tokens: number}).total_tokens, 16)
  assert.ok(JSON.stringify(result.metadata).includes(Buffer.from(JSON.stringify(answer)).toString('base64')))
  const next = JSON.parse((f.model.prepare({...input, turns: [{response: result, results: []}]}, descriptor.defaults) as {input: string}).input)
  assert.deepEqual(next.input.at(-1), answer.output[0])
  assert.deepEqual((await f.model.recover(prepared, call))!.content, result)
  assert.deepEqual(f.methods, ['POST', 'GET', 'GET'])
})

test('finite Responses carry full task instructions, tool catalogs and immutable images through recovery', async () => {
  const f = fixture(true), image = {parts: [{mediaType: 'image/png', raw: Buffer.alloc(40000, 1).toString('base64')}]}
  const tools = Array.from({length: 64}, (_, i) => ({name: `tool_${i}`, description: 'A controlled task tool', input: {type: 'object' as const}}))
  const prepared = f.model.prepare({...input, instructions: 'x'.repeat(30000), input: image, tools}, descriptor.defaults) as {input: string}
  const wire = JSON.parse(prepared.input)
  assert.equal(wire.stream, false); assert.equal(wire.tools.length, 64)
  assert.equal(wire.input[1].content[0].image_url, 'data:image/png;base64,' + image.parts[0]!.raw)
  const result = (await f.model.execute(prepared, call)).content as GenerationResult
  assert.equal(result.text, 'Original Responses output')
  assert.deepEqual((await f.model.recover(prepared, call))!.content, result)
  assert.deepEqual(f.methods, ['POST', 'GET', 'GET'])
  assert.throws(() => fixture().model.prepare({...input, instructions: 'x'.repeat(30000)}, descriptor.defaults), /24 KiB/)
  assert.throws(() => f.model.prepare({...input, input: 'x'.repeat(786433)}, descriptor.defaults), /768 KiB/)
})

test('Responses function proposals retain exact arguments and replay a rejected proposal only with its paired failure', async () => {
  const f = fixture(), tools = [{name: 'record', description: 'Record an integer', input: {type: 'integer' as const}}]
  const proposal = {id: 'fc-1', type: 'function_call', call_id: 'call-1', name: 'record', arguments: '{', status: 'completed'}
  f.body = {...answer, output: [proposal]}
  const prepared = f.model.prepare({...input, tools}, descriptor.defaults) as {input: string}
  const native = JSON.parse(prepared.input)
  assert.equal(native.tools[0].type, 'function'); assert.equal(native.tools[0].name, 'record'); assert.equal(native.tools[0].function, undefined)
  const result = (await f.model.execute(prepared, call)).content as GenerationResult
  assert.equal(result.status, 'tool_calls'); assert.match(result.calls[0]!.error!, /valid JSON/)
  assert.deepEqual(result.continuation, [proposal])
  assert.throws(() => f.model.prepare({...input, tools, turns: [{response: result, results: []}]}, descriptor.defaults), /recorded rejection/)
  const replay = JSON.parse((f.model.prepare({...input, tools, turns: [{response: result, results: [{id: 'call-1', outcome: {status: 'failed', content: 'Invalid JSON'}}]}]}, descriptor.defaults) as {input: string}).input)
  assert.deepEqual({...replay.input.at(-1), output: JSON.parse(replay.input.at(-1).output)}, {type: 'function_call_output', call_id: 'call-1', output: {status: 'failed', content: 'Invalid JSON'}})
  assert.match(replay.input.at(-2).arguments, /invalid_json_arguments/)
  assert.equal((result.continuation as typeof proposal[])[0]!.arguments, '{')
})

test('Responses incomplete proposals cannot execute; unsupported output and mismatched identity remain unresolved', async () => {
  const f = fixture(), prepared = f.model.prepare(input, descriptor.defaults)
  await f.model.execute(prepared, call)
  f.body = {...answer, status: 'incomplete', incomplete_details: {reason: 'max_output_tokens'}, output: [{type: 'function_call', call_id: 'unfinished', name: 'record', arguments: '{', status: 'in_progress'}]}
  const partial = (await f.model.recover(prepared, call))!.content as GenerationResult
  assert.equal(partial.status, 'incomplete'); assert.deepEqual(partial.calls, [])
  for (const body of [{...answer, id: 'another-response'}, {...answer, output: [{type: 'reasoning', summary: []}]}, {...answer, model: 'another-model'}]) {
    f.body = body; assert.equal(await f.model.recover(prepared, call), undefined)
  }
  assert.equal(f.methods.filter(method => method === 'POST').length, 1)
})
