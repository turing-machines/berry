import {test} from 'node:test'
import assert from 'node:assert/strict'
import {GatewayClient, type ChatSubmission, type Observation} from '@berry/cloud-client/gateway'
import {CloudGeneration} from '../adapters/models/cloud.ts'
import {descriptor, enrollmentId, profile, receipt} from './fixtures/cloud-model.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Message} from '../machine/ports/port.ts'

const input: GenerationInput = {instructions: 'Preserve the complete input.', input: 'Show the result.', tools: [], turns: []}
const streamDescriptor = {...descriptor, interaction: 'stream' as const, input_modalities: ['text', 'image'],
  port: {input: false, output: true, limits: {messages: 16384, bytes: 2097152, pending: 1}}}
const message = {id: 'msg-1', type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text: 'Caf\u00e9 \ud83c\udf53', annotations: []}]}
const answer = {id: 'gen-controlled', model: profile.model, status: 'completed', output: [message],
  usage: {input_tokens: 12, output_tokens: 4, total_tokens: 16, input_tokens_details: {cached_tokens: 5}}}
function stream(output: unknown = answer, deltas: Record<string, unknown>[] = [{type: 'response.output_text.delta', item_id: message.id, output_index: 0, content_index: 0, delta: 'Caf\u00e9 \ud83c\udf53'}]) {
  return Buffer.from([{type: 'response.created', response: {id: answer.id}}, ...deltas, {type: 'response.completed', response: output}]
    .map((event, sequence_number) => `data: ${JSON.stringify({...event, sequence_number})}\n\n`).join(''))
}
function fixture() {
  let accepted: ChatSubmission, bytes: Buffer = stream(), truncated = false, delivered = 0
  const methods: string[] = [], messages = new Map<string, unknown>(), attempts: string[] = []
  const model = new CloudGeneration(streamDescriptor, {...profile, profile: 'berry-cloud-responses-stream-v1'},
    new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async (url, init) => {
      methods.push(init!.method!)
      if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); throw new Error('Lost acknowledgement')}
      const after = Number(new URL(String(url)).searchParams.get('after')), page = receipt(accepted)
      const observations: Observation[] = [
        {sequence: 1, kind: 'transport', providerId: null, detail: {status: 200, format: 'sse'}, bodyBase64: ''},
        ...[bytes.subarray(0, Math.floor(bytes.length / 2)), bytes.subarray(Math.floor(bytes.length / 2))].map((chunk, i) =>
          ({sequence: i + 2, kind: 'chunk' as const, providerId: null, detail: {}, bodyBase64: chunk.toString('base64')})),
        {sequence: 4, kind: 'result', providerId: answer.id, detail: {replayComplete: !truncated, success: !truncated}, bodyBase64: ''},
      ]
      const items = observations.slice(after, after + 1); delivered = items.at(-1)?.sequence ?? after
      return Response.json({...page, after: delivered, hasMore: delivered < observations.length, observations: items})
    }), {identity: 'controlled-stream-account'}, true)
  const call = {id: 'stream/machine/call/1', signal: AbortSignal.timeout(10000), port: {
    async emit(value: {id?: string}) {
      assert.ok(delivered < 4, 'Text is published before terminal journal delivery')
      const id = value.id!; attempts.push(id)
      if (messages.has(id)) assert.deepEqual(messages.get(id), value)
      else messages.set(id, value)
      return messages.size
    }, async emitBatch() {return []}, async receive(): Promise<Message> {throw new Error('Output only')},
  }}
  return {model, call, methods, messages, attempts, set bytes(value: Buffer) {bytes = value}, set truncated(value: boolean) {truncated = value}}
}

test('Cloud publishes retained text before completion and replays stable event identities without another POST', async () => {
  const f = fixture(), prepared = f.model.prepare(input, streamDescriptor.defaults)
  const first = await f.model.execute(prepared, f.call), result = first.content as GenerationResult
  assert.equal(result.text, 'Caf\u00e9 \ud83c\udf53'); assert.equal(result.status, 'completed'); assert.deepEqual(result.continuation, answer.output)
  assert.equal(f.messages.size, 1); assert.deepEqual(f.attempts, [f.call.id + '/responses/1'])
  assert.deepEqual(await f.model.recover(prepared, f.call), first)
  assert.equal(f.messages.size, 1); assert.equal(f.attempts.length, 2)
  assert.equal(f.methods.filter(method => method === 'POST').length, 1)
})

test('Cloud counts the complete image and more than 32 tools, including images returned by tools', () => {
  const f = fixture(), image = {parts: [{mediaType: 'image/png', raw: Buffer.alloc(40000, 1).toString('base64')}]}
  const tools = Array.from({length: 64}, (_, i) => ({name: `tool_${i}`, description: 'A controlled tool', input: {type: 'object' as const}}))
  const prepared = f.model.prepare({...input, input: image, tools}, streamDescriptor.defaults) as {input: string}
  const wire = JSON.parse(prepared.input)
  assert.equal(wire.stream, true); assert.equal(wire.tools.length, 64)
  assert.equal(wire.input[1].content[0].image_url, 'data:image/png;base64,' + image.parts[0]!.raw)
  assert.ok(Buffer.byteLength(prepared.input) > 24576)
  assert.throws(() => f.model.prepare({...input, input: {parts: [{mediaType: 'image/png', url: 'https://example.com/mutable.png'}]}}, streamDescriptor.defaults), /immutable inline/)
  assert.throws(() => f.model.prepare({...input, input: 'x'.repeat(786433)}, streamDescriptor.defaults), /768 KiB/)
})

test('Cloud function arguments stay observations until a completed terminal response; truncated streams cannot execute', async () => {
  const f = fixture(), tools = [{name: 'record', description: 'Record an integer', input: {type: 'object' as const, properties: {value: {type: 'integer' as const}}}}]
  const proposal = {id: 'fc-1', type: 'function_call', call_id: 'call-1', name: 'record', arguments: '{"value":7}', status: 'completed'}
  const delta = {type: 'response.function_call_arguments.delta', item_id: proposal.id, output_index: 0}
  f.bytes = stream({...answer, output: [proposal]}, [{...delta, delta: '{"value":'}, {...delta, delta: '7}'}])
  const prepared = f.model.prepare({...input, tools}, streamDescriptor.defaults)
  const result = (await f.model.execute(prepared, f.call)).content as GenerationResult
  assert.equal(result.status, 'tool_calls'); assert.deepEqual(result.calls[0]!.args, {value: 7}); assert.equal(f.messages.size, 0)
  const next = JSON.parse((f.model.prepare({...input, tools, turns: [{response: result, results: [{id: 'call-1', outcome: {status: 'completed', content: {parts: [{mediaType: 'image/png', raw: 'AQ==' }]}}}]}]}, streamDescriptor.defaults) as {input: string}).input)
  assert.equal(next.input.at(-1).type, 'function_call_output'); assert.equal(next.input.at(-1).output[0].type, 'input_image')
  f.truncated = true
  assert.equal(await f.model.recover(prepared, f.call), undefined)
  assert.equal(f.methods.filter(method => method === 'POST').length, 1)
})
