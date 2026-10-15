import {test} from 'node:test'
import assert from 'node:assert/strict'
import {GatewayClient, type ChatSubmission, type Observation} from '@berry/cloud-client/gateway'
import {CloudGeneration} from '../components/openrouter/cloud-generation.ts'
import {plainDialect} from '../adapters/models/dialect.ts'
import {descriptor, enrollmentId, profile, receipt} from './fixtures/cloud-model.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Message} from '../machine/ports/port.ts'

const input: GenerationInput = {instructions: 'Preserve the complete input.', input: 'Show the result.', tools: [], turns: []}
const streamDescriptor = {...descriptor, interaction: 'stream' as const, input_modalities: ['text', 'image'],
  port: {input: false, output: true, limits: {messages: 16384, bytes: 2097152, pending: 1}}}
const frame = (delta: unknown, reason: string | null = null, usage?: unknown) => `data: ${JSON.stringify({id: 'gen-controlled', model: profile.model,
  choices: [{index: 0, delta, finish_reason: reason}], ...(usage ? {usage} : {})})}\n\n`
const usage = {prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, prompt_tokens_details: {cached_tokens: 5}}
function stream(frames = [frame({role: 'assistant', content: 'Caf\u00e9 \ud83c\udf53'}), frame({}, 'stop', usage)]) {
  return Buffer.from(frames.join('') + 'data: [DONE]\n\n')
}
function fixture() {
  let accepted: ChatSubmission, bytes: Buffer = stream(), truncated = false, delivered = 0
  const methods: string[] = [], messages = new Map<string, unknown>(), attempts: string[] = []
  const model = new CloudGeneration(streamDescriptor, {...profile, profile: 'berry-cloud-chat-stream-v1'},
    new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async (url, init) => {
      methods.push(init!.method!)
      if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); throw new Error('Lost acknowledgement')}
      const after = Number(new URL(String(url)).searchParams.get('after')), page = receipt(accepted)
      const observations: Observation[] = [
        {sequence: 1, kind: 'transport', providerId: null, detail: {status: 200, format: 'sse'}, bodyBase64: ''},
        ...[bytes.subarray(0, Math.floor(bytes.length / 2)), bytes.subarray(Math.floor(bytes.length / 2))].map((chunk, i) =>
          ({sequence: i + 2, kind: 'chunk' as const, providerId: null, detail: {}, bodyBase64: chunk.toString('base64')})),
        {sequence: 4, kind: 'result', providerId: 'gen-controlled', detail: {replayComplete: !truncated, success: !truncated}, bodyBase64: ''},
      ]
      const items = observations.slice(after, after + 1); delivered = items.at(-1)?.sequence ?? after
      return Response.json({...page, after: delivered, hasMore: delivered < observations.length, observations: items})
    }), {identity: 'controlled-stream-account'}, plainDialect)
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
  assert.equal(result.text, 'Caf\u00e9 \ud83c\udf53'); assert.equal(result.status, 'completed')
  assert.deepEqual(result.continuation, {role: 'assistant', content: 'Caf\u00e9 \ud83c\udf53'})
  assert.equal(f.messages.size, 1); assert.deepEqual(f.attempts, [f.call.id + '/chat/0'])
  assert.deepEqual(await f.model.recover(prepared, f.call), first)
  assert.equal(f.messages.size, 1); assert.equal(f.attempts.length, 2)
  assert.equal(f.methods.filter(method => method === 'POST').length, 1)
})

test('Cloud function arguments stay observations until a completed terminal response; truncated streams cannot execute', async () => {
  const f = fixture(), tools = [{name: 'record', description: 'Record an integer', input: {type: 'object' as const, properties: {value: {type: 'integer' as const}}}}]
  f.bytes = stream([frame({role: 'assistant', tool_calls: [{index: 0, type: 'function', id: 'call-1', function: {name: 'record', arguments: '{"value":'}}]}),
    frame({tool_calls: [{index: 0, function: {arguments: '7}'}}]}, 'tool_calls', usage)])
  const prepared = f.model.prepare({...input, tools}, streamDescriptor.defaults)
  const result = (await f.model.execute(prepared, f.call)).content as GenerationResult
  assert.equal(result.status, 'tool_calls'); assert.deepEqual(result.calls[0]!.args, {value: 7}); assert.equal(f.messages.size, 0)
  const next = JSON.parse((f.model.prepare({...input, tools, turns: [{response: result, results: [{id: 'call-1', outcome: {status: 'completed', content: {parts: [{mediaType: 'image/png', raw: 'AQ==' }]}}}]}]}, streamDescriptor.defaults) as {input: string}).input)
  assert.equal(next.messages.at(-1).role, 'tool'); assert.match(next.messages.at(-1).content, /Media omitted from model context/)
  f.truncated = true
  assert.equal(await f.model.recover(prepared, f.call), undefined)
  assert.equal(f.methods.filter(method => method === 'POST').length, 1)
})
