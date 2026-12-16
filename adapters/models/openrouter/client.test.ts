import {test} from 'node:test'
import assert from 'node:assert/strict'
import OpenAI from 'openai'
import {Logger, type LogRecord} from '../../../utils/log.ts'
import {endpoint, openRouterClient} from './client.ts'
import {httpRefusal} from './failure.ts'
import {isObject} from '../../../utils/object.ts'

test('only a gateway budget rejection can release a hold, and only an explicit in-flight delay permits replay', async () => {
  const inflight = {limit_source: 'openrouter_in_flight_budget', reason: 'in_flight_budget_exhausted'}
  for (const [status, metadata, retry, reason, free, replay, evidence] of [
    [402, inflight, new Date(Date.now() + 60000).toUTCString(), inflight.reason, true, true, ''],
    [402, inflight, '-1', inflight.reason, true, false, ''],
    [402, inflight, '', inflight.reason, true, false, ''],
    [402, {limit_source: 'openrouter_credits', reason: 'weight_exceeds_budget'}, '0', 'weight_exceeds_budget', true, false, ''],
    [402, {limit_source: 'openrouter_credits'}, '0', 'openrouter_credits', false, false, ''],
    [402, {limit_source: 'openrouter_key_limit'}, '0', 'openrouter_key_limit', false, false, ''],
    [403, {limit_source: 'openrouter_workspace_budget'}, '0', 'openrouter_workspace_budget', true, false, ''],
    [403, {limit_source: 'openrouter_guardrail_budget'}, '0', 'openrouter_guardrail_budget', true, false, ''],
    [402, {...inflight, provider_name: 'upstream'}, '0', inflight.reason, false, false, ''],
    [402, inflight, '0', inflight.reason, false, false, 'header'],
    [402, inflight, '0', inflight.reason, false, false, 'body'],
    [402, {limit_source: 'openrouter_credits', previous_errors: []}, '', 'openrouter_credits', false, false, 'header'],
    [402, {limit_source: 'unexpected'}, '0', 'payment_required', false, false, ''],
    [403, {error_type: 'content_policy_violation'}, '', 'generation_refused', false, false, ''],
    [400, {error_type: 'max_tokens_exceeded'}, '', 'output_length_exceeded', false, false, ''],
  ] as const) {
    const headers = new Headers()
    if (retry) headers.set('retry-after', retry)
    if (evidence === 'header') headers.set('x-generation-id', 'gen-1')
    const response = {error: {code: status, message: 'private prompt', metadata}, ...(evidence === 'body' && {usage: {cost: 1}})}
    const client = openRouterClient('key', async () => Response.json(response, {status, headers}), {timeout: 1000})
    const error = await client.post('/chat/completions', {body: {}}).catch(error => error)
    const settlements: unknown[] = []
    const result = await httpRefusal(error, 'generation', undefined, {async settle(usage, basis) {settlements.push([usage, basis])}, [Symbol.dispose]() {}})
    assert.ok(result)
    const failure = 'retryAt' in result ? result.failure : result.value
    assert.ok(isObject(failure))
    assert.equal(failure.error, reason)
    assert.equal('retryAt' in result, replay)
    if (replay && 'retryAt' in result) assert.equal(result.retryAt, Date.parse(retry))
    assert.deepEqual(settlements, [[null, free ? 'not_charged' : undefined]])
    assert.doesNotMatch(JSON.stringify(result), /private prompt/)
  }
})

test('the transport records the byte limit on the call that crosses it', async () => {
  const records: LogRecord[] = []
  const log = new Logger({level: 'warn', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
    sink: {write: record => records.push(record)}}).with({callId: 'generate'})
  const bytes = new TextEncoder().encode('{"ok":true}')
  for (const capacity of [bytes.length, bytes.length - 1]) {
    const client = openRouterClient('key', async () => new Response(new ReadableStream<Uint8Array>({start(controller) {
      controller.enqueue(bytes.subarray(0, 5))
      controller.enqueue(bytes.subarray(5))
      controller.close()
    }}), {headers: {'content-type': 'application/json'}}),
      {timeout: 1000, operation: {path: '/chat/completions', responseBytes: capacity}}, log)
    const reply = client.post('/chat/completions', {body: {}})
    if (capacity === bytes.length) assert.deepEqual(await reply, {ok: true})
    else await assert.rejects(reply)
  }
  assert.deepEqual(records.map(entry => [entry.name, entry.attributes]), [
    ['response.limit', {callId: 'generate', bytes: bytes.length, capacity: bytes.length - 1}],
  ])
})

test('OpenRouter access stays explicit across SDK defaults, independent clients and JSON or binary operations', async t => {
  const ambient = {OPENAI_API_KEY: 'ambient-key', OPENAI_ADMIN_KEY: 'ambient-admin', OPENAI_ORG_ID: 'ambient-org',
    OPENAI_PROJECT_ID: 'ambient-project', OPENAI_BASE_URL: 'https://foreign.invalid',
    OPENAI_CUSTOM_HEADERS: 'Authorization: Bearer ambient-header\nX-Private-Header: private\nContent-Type: text/plain'}
  const previous = Object.fromEntries(Object.keys(ambient).map(name => [name, process.env[name]]))
  Object.assign(process.env, ambient)
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  const requests: {url: string; key: string; method: string | undefined; body: unknown}[] = []
  const send: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers)
    assert.deepEqual([...headers.keys()].sort(), ['accept', 'authorization', 'content-type'])
    assert.equal(headers.get('content-type'), 'application/json')
    assert.equal(init?.redirect, 'error')
    requests.push({url: String(input), key: headers.get('authorization')!, method: init?.method,
      body: init?.body === undefined ? null : JSON.parse(String(init.body))})
    return init?.method === 'GET' ? new Response(new Uint8Array([0, 255, 128]), {headers: {'content-type': 'video/mp4'}})
      : Response.json({accepted: true})
  }
  const first = openRouterClient('first-key', send, {timeout: 1000})
  const second = openRouterClient('second-key', send, {timeout: 1000})
  assert.deepEqual(await first.post('/images', {body: {prompt: 'image'}}), {accepted: true})
  const binary = await second.get('/videos/original/content').asResponse()
  assert.deepEqual([...new Uint8Array(await binary.arrayBuffer())], [0, 255, 128])
  assert.deepEqual(requests, [
    {url: endpoint + '/images', key: 'Bearer first-key', method: 'POST', body: {prompt: 'image'}},
    {url: endpoint + '/videos/original/content', key: 'Bearer second-key', method: 'GET', body: null},
  ])
  assert.throws(() => openRouterClient('', send, {timeout: 1000}), /key is required/, 'Ambient keys are never a fallback')
})

test('SDK requests cannot send the selected credential outside the configured provider API', async () => {
  let requests = 0
  const client = openRouterClient('selected-key', async () => {requests++; return Response.json({})}, {timeout: 1000})
  for (const path of ['https://foreign.invalid/api/v1/chat/completions', '/../../outside',
    'https://user@openrouter.ai/api/v1/chat/completions']) {
    await assert.rejects(client.post(path, {body: {}}), error => error instanceof OpenAI.APIConnectionError
      && error.cause instanceof Error && error.cause.message === 'Unexpected OpenRouter destination')
  }
  assert.equal(requests, 0)
})

test('provider refusal and cancelled requests retain one dispatch with no SDK replay', {timeout: 5000}, async () => {
  for (const mode of ['refusal', 'network', 'cancel'] as const) {
    let requests = 0
    const started = Promise.withResolvers<void>(), stop = new AbortController()
    const client = openRouterClient('selected-key', async (_input, init) => {
      requests++
      if (mode === 'refusal') return Response.json({error: {message: 'Unavailable'}}, {status: 503, headers: {'x-should-retry': 'true'}})
      if (mode === 'network') throw new Error('Lost acknowledgement')
      const signal = init!.signal!
      signal.throwIfAborted()
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {once: true})
        started.resolve()
      })
    }, {timeout: 1000})
    const refused = assert.rejects(client.post('/images', {body: {prompt: 'image'}, signal: stop.signal}),
      error => mode === 'refusal' ? error instanceof OpenAI.APIError && error.status === 503
        : mode === 'cancel' ? error instanceof OpenAI.APIUserAbortError : error instanceof OpenAI.APIConnectionError)
    if (mode === 'cancel') {await started.promise; stop.abort()}
    await refused
    assert.equal(requests, 1, 'Neither retry headers, transport failure nor abort authorize another submission')
  }
})
