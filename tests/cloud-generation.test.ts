import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resource, receipt, answer, descriptor, profile, enrollmentId} from './fixtures/cloud-model.ts'
import {CloudGeneration} from '../components/openrouter/cloud-generation.ts'
import {plainDialect} from '../adapters/models/dialect.ts'
import {GatewayClient} from '@berry/cloud-client/gateway'
import type {ChatSubmission} from '@berry/cloud-client/gateway'
import {modelBindingVersion} from '../machine/models/resource.ts'
import type {GenerationResult, GenerationInput} from '../machine/models/generation.ts'

const input: GenerationInput = {instructions: 'Preserve the complete request.', input: 'Exact user input', tools: [], turns: []}
const call = (id = 'machine/call/1/0') => ({id, signal: AbortSignal.timeout(10000)})

test('Cloud generation retains authored reasoning and large responses only under the published profile', () => {
  const published = {...profile, profile: 'berry-cloud-chat-stream-v1' as const, outputTokens: 131072, reasoningEfforts: ['low', 'medium'] as const}
  const model = new CloudGeneration({...descriptor, interaction: 'stream', max_output_tokens: published.outputTokens,
    port: {input: false, output: true, limits: {messages: 1024, bytes: 2097152, pending: 1}},
    settings: {type: 'object', properties: {max_output_tokens: {type: 'integer', minimum: 1, maximum: published.outputTokens},
      effort: {enum: published.reasoningEfforts}}, required: ['max_output_tokens'], additionalProperties: false}}, published,
    new GatewayClient('https://cloud.example', enrollmentId, async () => {throw new Error('Preparation cannot request credentials')}),
    {identity: 'controlled-cloud-account'}, plainDialect)
  const prepared = model.prepare(input, {max_output_tokens: 65536, effort: 'low'}) as {input: string}
  const body = JSON.parse(prepared.input)
  assert.equal(body.max_tokens, 65536); assert.deepEqual(body.reasoning, {effort: 'low'}); assert.equal(body.stream, true)
  assert.throws(() => model.prepare(input, {max_output_tokens: 65536, effort: 'high'}))
})
function fixture() {
  let accepted: ChatSubmission | undefined, body: unknown = answer, state: Parameters<typeof receipt>[2] = 'complete', key = 'x'.repeat(43), absent = false
  const requests: {method: string; key: string | null}[] = []
  const send: typeof fetch = async (_url, init) => {
    requests.push({method: init!.method!, key: new Headers(init!.headers).get('authorization')})
    if (init!.method === 'POST') {accepted = JSON.parse(String(init!.body)); throw new Error('Lost acknowledgement containing a private key must not escape')}
    return absent ? new Response(null, {status: 404}) : Response.json(receipt(accepted!, body, state))
  }
  const model = resource(send, {credential: async () => key})
  return {model, send, requests, get accepted() {return accepted!}, set body(value: unknown) {body = value},
    set state(value: Parameters<typeof receipt>[2]) {state = value}, set key(value: string) {key = value}, set absent(value: boolean) {absent = value}}
}

test('Cloud preparation is pure, explicit, bounded and rejects unsupported media and options', () => {
  const model = resource(async () => {throw new Error('Preparation cannot perform IO')})
  const prepared = model.prepare({...input, output: {type: 'string'}}, descriptor.defaults) as {input: string}
  const body = JSON.parse(prepared.input)
  assert.equal(body.stream, false); assert.equal(body.max_tokens, 100)
  assert.match(body.messages[0].content, /Final response format/)
  assert.equal(body.messages[1].content, input.input)
  assert.equal(body.response_format, undefined, 'Full final schema remains local; this profile advertises no vendor grammar')
  assert.throws(() => model.prepare(input, {...descriptor.defaults, reasoning: 'high'}), /Unknown|Unexpected|allowed|additional/i)
  assert.throws(() => model.prepare({...input, input: {parts: [{mediaType: 'image/png', raw: 'eA=='}]}}, descriptor.defaults), /text input only/)
  assert.throws(() => model.prepare({...input, input: 'x'.repeat(786432)}, descriptor.defaults), /768 KiB/)
})

test('lost submission acknowledgement reads the original output; key rotation preserves GET-only recovery', async () => {
  const f = fixture(), prepared = f.model.prepare(input, descriptor.defaults)
  const result = await f.model.execute(prepared, call()), content = result.content as GenerationResult
  assert.equal(result.isError, false); assert.equal(content.text, answer.choices[0]!.message.content)
  assert.deepEqual(content.usage, {...answer.usage, total_tokens: 16})
  assert.equal(f.accepted.periodId, 'current'); assert.equal(f.accepted.input, (prepared as {input: string}).input)
  assert.deepEqual(f.requests.map(r => r.method), ['POST', 'GET'])
  assert.match(JSON.stringify(content.metadata), /"reserved":"24576"/)
  assert.ok(JSON.stringify(content.metadata).includes(Buffer.from(JSON.stringify(answer)).toString('base64')))
  f.key = 'y'.repeat(43)
  const rotated = resource(f.send, {credential: async () => 'y'.repeat(43)})
  assert.equal(modelBindingVersion(rotated), modelBindingVersion(f.model))
  assert.deepEqual(await rotated.recover(prepared, call()), result)
  assert.deepEqual(f.requests.map(r => r.method), ['POST', 'GET', 'GET'])
  assert.equal(f.requests.at(-1)!.key, 'Bearer ' + 'y'.repeat(43))
})

test('absent, incomplete, malformed and mismatched output cannot become proposals or a replacement paid request', async () => {
  const f = fixture(), prepared = f.model.prepare(input, descriptor.defaults)
  await f.model.execute(prepared, call())
  f.absent = true
  assert.equal(await f.model.recover(prepared, call()), undefined)
  f.absent = false
  for (const state of ['incomplete', 'pending'] as const) {f.state = state; assert.equal(await f.model.recover(prepared, call()), undefined)}
  f.state = 'complete'
  for (const body of [null, {...answer, id: 'different-generation'}, {...answer, choices: []}, {...answer, choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: null, tool_calls: []}}]}]) {
    f.body = body; assert.equal(await f.model.recover(prepared, call()), undefined)
  }
  const originalError = {error: {message: 'Original supplier rejection'}}
  f.body = originalError; f.state = 'error'
  const failed = await f.model.recover(prepared, call())
  assert.equal(failed!.isError, true); assert.ok(JSON.stringify(failed).includes(Buffer.from(JSON.stringify(originalError)).toString('base64')))
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1)
})

test('complete malformed arguments produce recorded refusal and length-limited proposals never execute', async () => {
  const f = fixture(), tools = [{name: 'record', description: 'Record an integer', input: {type: 'integer' as const}}]
  const prepared = f.model.prepare({...input, tools}, descriptor.defaults)
  const proposal = {role: 'assistant', content: null, tool_calls: [{id: 'proposal-1', type: 'function', function: {name: 'record', arguments: '{'}}]}
  f.body = {...answer, choices: [{finish_reason: 'tool_calls', message: proposal}]}
  const result = (await f.model.execute(prepared, call())).content as GenerationResult
  assert.match(result.calls[0]!.error!, /valid JSON/); assert.equal(result.calls[0]!.args, undefined)
  const next = f.model.prepare({...input, tools, turns: [{response: result, results: [{id: 'proposal-1', outcome: {status: 'failed', content: 'Expected valid JSON'}}]}]}, descriptor.defaults) as {input: string}
  assert.match(next.input, /invalid_json_arguments/)
  assert.equal((result.continuation as typeof proposal).tool_calls[0]!.function.arguments, '{')
  f.body = {...answer, choices: [{finish_reason: 'length', message: proposal}]}
  const partial = (await f.model.recover(prepared, call()))!.content as GenerationResult
  assert.equal(partial.status, 'incomplete'); assert.deepEqual(partial.calls, [])
  f.body = {...answer, choices: [{finish_reason: 'stop', message: {role: 'assistant', content: '{"result":"wrong type"}'}}]}
  const structured = f.model.prepare({...input, output: {type: 'integer'}}, descriptor.defaults)
  // The changed request cannot read the earlier operation's receipt.
  assert.equal(await f.model.recover(structured, call()), undefined)
  const invalid = (await f.model.execute(structured, call('machine/call/2/0'))).content as GenerationResult
  assert.match(invalid.error!, /requested schema/)
  assert.deepEqual(invalid.calls, [])
})

test('HTTP refusal and absent observation retain their distinct diagnostics without a replacement submission', async () => {
  const methods: string[] = []
  const model = resource(async (_url, init) => {
    methods.push(init!.method!)
    return new Response('Private server diagnostics are not machine feedback', {status: init!.method === 'POST' ? 403 : 404})
  })
  await assert.rejects(model.execute(model.prepare(input, descriptor.defaults), call()), error => error instanceof Error
    && error.message.includes('observation is absent') && error.message.includes('HTTP 403') && !error.message.includes('Private'))
  assert.deepEqual(methods, ['POST', 'GET'])
})

test('a submission Cloud refused and never admitted ends as that refusal, without another submission', async () => {
  const methods: string[] = [], message = 'Not enough credits for this use; buy credits or wait for the plan to renew. Nothing was reserved'
  const model = resource(async (_url, init) => {
    methods.push(init!.method!)
    return init!.method === 'POST' ? Response.json({error: {code: 'capacity', message}}, {status: 429}) : new Response('{}', {status: 404})
  })
  const result = await model.execute(model.prepare(input, descriptor.defaults), call())
  assert.deepEqual(result, {isError: true, content: {error: {type: 'cloud_refusal', code: 'capacity', message}}})
  assert.deepEqual(methods, ['POST', 'GET'])
  // A refusal does not establish absence: an operation Cloud holds is still read as the outcome.
  const held = resource(async (_url, init) => init!.method === 'POST' ? Response.json({error: {code: 'capacity', message}}, {status: 429})
    : new Response('{}', {status: 503}))
  await assert.rejects(held.execute(held.prepare(input, descriptor.defaults), call()), /observation is unavailable/)
})
