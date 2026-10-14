import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import {beginTiming, timingDirectory} from '../timing.ts'
import {otelTiming} from '../analysis/otel-time.ts'
import {union} from '../analysis/development-time.ts'
import type {ResponseOutputMessage, ResponseTextDeltaEvent} from 'openai/resources/responses/responses'

// Actual Codex -> official Collector, with a controlled loopback provider.
// No external inference, credentials, tools or production profiles are used.
const directory = resolve(process.argv[2] ?? 'artifacts/development-time-native')
const mode = process.argv[3] ?? 'refusal'
assert.ok(['refusal', 'stream', 'truncated'].includes(mode), 'Expected refusal, stream or truncated')
await mkdir(directory, {recursive: true})
const temporary = await mkdtemp(join(tmpdir(), 'berry-native-timing-'))
const requests: {method: string; path: string}[] = []
const provider: {started?: number; headers?: number; firstDelta?: number; secondDelta?: number; finished?: number} = {}
const server = createServer(async (request, response) => {
  requests.push({method: request.method ?? '', path: request.url?.split('?')[0] ?? ''})
  request.resume()
  const streaming = mode !== 'refusal' && request.method === 'POST' && request.url?.split('?')[0] === '/v1/responses'
  if (streaming) provider.started = Date.now()
  await delay(150)
  if (streaming) {
    response.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache'})
    response.flushHeaders(); provider.headers = Date.now()
    let sequence_number = 0
    const emit = (value: object) => response.write('data: ' + JSON.stringify({...value, sequence_number: sequence_number++}) + '\n\n')
    const message: ResponseOutputMessage = {id: 'msg_timing', type: 'message', role: 'assistant', status: 'completed',
      phase: 'final_answer', content: [{type: 'output_text', text: 'Timing witness.', annotations: [], logprobs: []}]}
    const result = {id: 'resp_timing', object: 'response', created_at: Math.floor(Date.now() / 1000), model: 'timing-witness',
      status: 'in_progress', output: [], usage: null}
    emit({type: 'response.created', response: result})
    emit({type: 'response.output_item.added', output_index: 0, item: {...message, status: 'in_progress', content: []}})
    emit({type: 'response.content_part.added', item_id: message.id, output_index: 0, content_index: 0,
      part: {type: 'output_text', text: '', annotations: [], logprobs: []}})
    await delay(250); provider.firstDelta = Date.now()
    const delta: Omit<ResponseTextDeltaEvent, 'sequence_number'> = {type: 'response.output_text.delta', item_id: message.id,
      output_index: 0, content_index: 0, delta: 'Timing', logprobs: []}
    emit(delta)
    await delay(350); provider.secondDelta = Date.now()
    emit({...delta, delta: ' witness.'})
    await delay(200)
    if (mode === 'stream') {
      emit({type: 'response.output_text.done', item_id: message.id, output_index: 0, content_index: 0, text: 'Timing witness.', logprobs: []})
      emit({type: 'response.content_part.done', item_id: message.id, output_index: 0, content_index: 0, part: message.content[0]})
      emit({type: 'response.output_item.done', output_index: 0, item: message})
      emit({type: 'response.completed', response: {...result, status: 'completed', output: [message], usage: {
        input_tokens: 10, output_tokens: 3, total_tokens: 13, input_tokens_details: {cached_tokens: 0}, output_tokens_details: {reasoning_tokens: 0}}}})
    }
    provider.finished = Date.now(); response.end(); return
  }
  response.writeHead(400, {'content-type': 'application/json'})
  response.end(JSON.stringify({error: {message: 'Controlled local timing refusal', type: 'invalid_request_error'}}))
})
await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
const address = server.address()
assert.ok(address && typeof address === 'object')
try {
  const options = ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--json', '--skip-git-repo-check',
    '-C', temporary, '--sandbox', 'read-only', '--model', 'timing-witness',
    '-c', 'model_provider="berry-timing-witness"',
    '-c', 'model_providers.berry-timing-witness={name="Local timing witness",base_url="http://127.0.0.1:' + address.port
      + '/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}',
    '-c', 'otel.log_user_prompt=false',
    '-c', 'otel.exporter={otlp-http={endpoint="http://127.0.0.1:4318/v1/logs",protocol="json"}}',
    '-c', 'otel.trace_exporter={otlp-http={endpoint="http://127.0.0.1:4318/v1/traces",protocol="json"}}',
    'Local timing witness.']
  const child = spawn('codex', options, {stdio: ['ignore', 'pipe', 'pipe']})
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => {stdout = (stdout + chunk.toString()).slice(-65536)})
  child.stderr.on('data', chunk => {stderr = (stderr + chunk.toString()).slice(-65536)})
  const deadline = setTimeout(() => child.kill('SIGTERM'), 30000)
  const result = await new Promise<{code: number | null; signal: string | null}>((done, reject) => {
    child.once('error', reject); child.once('close', (code, signal) => done({code, signal}))
  }).finally(() => clearTimeout(deadline))
  await writeFile(join(directory, 'native-console.json'), JSON.stringify({stdout, stderr, ...result}) + '\n', {mode: 0o600})
  const rows = stdout.split('\n').flatMap(line => {try {return [JSON.parse(line)]} catch {return []}})
  const sessionId = rows.find(row => row.type === 'thread.started')?.thread_id
  assert.ok(sessionId, 'Actual Codex must publish its thread ID; inspect native-console.json')
  assert.equal(requests.filter(item => item.method === 'POST' && item.path === '/v1/responses').length, 1)
  if (mode === 'stream') {
    assert.equal(result.code, 0, 'The controlled stream must complete successfully')
    assert.ok(rows.some(row => row.type === 'item.completed' && row.item?.text === 'Timing witness.'))
    assert.ok(rows.some(row => row.type === 'turn.completed'))
  } else assert.notEqual(result.code, 0, 'Refused or truncated provider responses must fail')
  assert.equal(result.signal, null)
  const source = join(timingDirectory(), 'otel')
  let native = await otelTiming(source, sessionId, 0, Date.now())
  const until = Date.now() + 10000
  while (!native.segments.some(item => item.category === 'model-transport') && Date.now() < until) {
    await delay(100); native = await otelTiming(source, sessionId, 0, Date.now())
  }
  await writeFile(join(directory, 'native-timing.json'), JSON.stringify({sessionId, requests, result, mode, provider, ...native}, null, 2) + '\n')
  assert.ok(native.segments.some(item => item.category === 'model-transport' && item.end - item.start >= 100),
    'Actual native transport duration must include the controlled 150 ms provider delay')
  const nativeTransportSegments = native.segments.filter(item => item.category === 'model-transport').length
  let streamingCoverage: {providerMs: number; measuredMs: number; unmeasuredMs: number} | undefined
  if (mode !== 'refusal') {
    const intervals = union(native.segments.filter(item => item.category === 'model-transport').map(item =>
      ({start: Math.max(provider.started!, item.start), end: Math.min(provider.finished!, item.end)})))
    const measuredMs = intervals.reduce((total, item) => total + item.end - item.start, 0)
    const providerMs = provider.finished! - provider.started!
    streamingCoverage = {providerMs, measuredMs, unmeasuredMs: providerMs - measuredMs}
    await writeFile(join(directory, 'streaming-coverage.json'), JSON.stringify(streamingCoverage, null, 2) + '\n')
    assert.ok(measuredMs >= (mode === 'stream' ? 800 : 650),
      'Native transport timing must cover the emitted waits; an unmeasured EOF tail stays unknown')
    assert.ok(measuredMs <= providerMs, 'Overlapping transport measurements cannot inflate provider wall time')
  }
  const secret = 'private-timing-sentinel', now = Date.now(), syntheticSpanId = '1122334455667788'
  const attribute = (key: string, value: string) => ({key, value: {stringValue: value}})
  const response = await fetch('http://127.0.0.1:4318/v1/traces', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({resourceSpans: [{resource: {attributes: [attribute('conversation.id', sessionId), attribute('private', secret)]},
      scopeSpans: [{spans: [{traceId: '11223344556677881122334455667788', spanId: syntheticSpanId, name: 'codex.api_request',
        startTimeUnixNano: String(BigInt(now - 100) * 1000000n), endTimeUnixNano: String(BigInt(now) * 1000000n),
        attributes: [attribute('private', secret)], status: {message: secret},
        events: [{name: secret, attributes: [attribute('private', secret)]}],
        links: [{traceId: '11223344556677881122334455667788', spanId: '8877665544332211', attributes: [attribute('private', secret)]}]}]}]}]})})
  assert.equal(response.status, 200); await response.body?.cancel()
  const privacyDeadline = Date.now() + 5000
  while (!native.segments.some(item => item.id.endsWith(syntheticSpanId)) && Date.now() < privacyDeadline) {
    await delay(100); native = await otelTiming(source, sessionId, 0, Date.now())
  }
  assert.ok(native.segments.some(item => item.id.endsWith(syntheticSpanId)), 'The Collector must preserve timing while removing content')
  for (const name of await readdir(source)) if (name.endsWith('.jsonl')) assert.ok(!(await readFile(join(source, name), 'utf8')).includes(secret))
  const journals = join(temporary, 'overhead'), started = performance.now()
  for (let index = 0; index < 500; index++) beginTiming('check', 'overhead', {BERRY_DEVELOPMENT_TIME_ROOT: journals}).finish('pass')
  const elapsedMs = performance.now() - started
  const receipt = {passed: true, mode, sessionId, requests, provider, streamingCoverage, paidRequests: 0, nativeTransportSegments, syntheticTimingSpans: 1,
    capture: {operations: 500, elapsedMs, perOperationMs: elapsedMs / 500}, nativeConsoleRetained: true, collectorPrivacy: true}
  await writeFile(join(directory, 'verified.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify(receipt))
  // Retain only metadata; the temporary native workspace has no accepted work.
  await readFile(join(directory, 'verified.json'))
} finally {await new Promise<void>(done => server.close(() => done())); await rm(temporary, {recursive: true, force: true})}
