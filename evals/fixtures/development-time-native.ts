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
import {WebSocketServer} from 'ws'
import {randomBytes} from 'node:crypto'
import {nativeAppServerTurn} from './development-time-app-server.ts'

// Actual Codex -> official Collector, with a controlled loopback provider.
// No external inference, credentials, tools or production profiles are used.
const directory = resolve(process.argv[2] ?? join(tmpdir(), 'berry-development-time-native'))
const mode = process.argv[3] ?? 'refusal'
const surface = process.argv[4] ?? 'exec'
assert.ok(['exec', 'app-server'].includes(surface), 'Unknown native surface')
assert.ok(['refusal', 'stream', 'truncated', 'websocket', 'websocket-truncated'].includes(mode), 'Unknown native timing mode')
const websocket = mode.startsWith('websocket'), successful = ['stream', 'websocket'].includes(mode)
await mkdir(directory, {recursive: true})
const temporary = await mkdtemp(join(tmpdir(), 'berry-native-timing-'))
const requests: {method: string; path: string}[] = []
const websocketMessages: {type: string; generate?: boolean; keys: string[]}[] = []
type ProviderWindow = {started: number; headers?: number; firstDelta?: number; secondDelta?: number; finished?: number}
const providerWindows: ProviderWindow[] = []
let modelSubmissions = 0
async function streamOutput(send: (value: object) => void, provider: ProviderWindow) {
  let sequence_number = 0
  const emit = (value: object) => send({...value, sequence_number: sequence_number++})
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
  if (successful) {
    emit({type: 'response.output_text.done', item_id: message.id, output_index: 0, content_index: 0, text: 'Timing witness.', logprobs: []})
    emit({type: 'response.content_part.done', item_id: message.id, output_index: 0, content_index: 0, part: message.content[0]})
    emit({type: 'response.output_item.done', output_index: 0, item: message})
    emit({type: 'response.completed', response: {...result, status: 'completed', output: [message], usage: {
      input_tokens: 10, output_tokens: 3, total_tokens: 13, input_tokens_details: {cached_tokens: 0}, output_tokens_details: {reasoning_tokens: 0}}}})
  }
  provider.finished = Date.now()
}
const server = createServer(async (request, response) => {
  requests.push({method: request.method ?? '', path: request.url?.split('?')[0] ?? ''})
  request.resume()
  const modelRequest = request.method === 'POST' && request.url?.split('?')[0] === '/v1/responses'
  const streaming = mode !== 'refusal' && modelRequest
  if (modelRequest) modelSubmissions++
  const provider: ProviderWindow = {started: Date.now()}
  if (streaming) providerWindows.push(provider)
  await delay(150)
  if (streaming) {
    response.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache'})
    response.flushHeaders(); provider.headers = Date.now()
    await streamOutput(value => {response.write('data: ' + JSON.stringify(value) + '\n\n')}, provider)
    response.end(); return
  }
  response.writeHead(400, {'content-type': 'application/json'})
  response.end(JSON.stringify({error: {message: 'Controlled local timing refusal', type: 'invalid_request_error'}}))
})
const sockets = new WebSocketServer({noServer: true})
server.on('upgrade', (request, socket, head) => {
  requests.push({method: 'UPGRADE', path: request.url?.split('?')[0] ?? ''})
  if (!websocket) {socket.destroy(); return}
  sockets.handleUpgrade(request, socket, head, connection => {
    connection.on('message', async bytes => {
      const value = JSON.parse(bytes.toString())
      requests.push({method: 'WS:' + value.type, path: '/v1/responses'})
      websocketMessages.push({type: value.type, ...(typeof value.generate === 'boolean' ? {generate: value.generate} : {}), keys: Object.keys(value)})
      assert.equal(value.type, 'response.create')
      if (value.generate === false) {
        connection.send(JSON.stringify({type: 'response.completed', sequence_number: 0, response: {
          id: 'resp_warmup', object: 'response', created_at: Math.floor(Date.now() / 1000), model: 'timing-witness',
          status: 'completed', output: [], usage: {input_tokens: 0, output_tokens: 0, total_tokens: 0}}}))
        return
      }
      modelSubmissions++
      const provider: ProviderWindow = {started: Date.now()}; providerWindows.push(provider)
      await delay(150); provider.headers = Date.now()
      await streamOutput(value => connection.send(JSON.stringify(value)), provider)
      connection.close()
    })
  })
})
await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
const address = server.address()
assert.ok(address && typeof address === 'object')
try {
  const options = ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--json', '--skip-git-repo-check',
    '-C', temporary, '--sandbox', 'read-only', '--model', 'timing-witness',
    '-c', 'model_provider="berry-timing-witness"',
    '-c', 'model_providers.berry-timing-witness={name="Local timing witness",base_url="http://127.0.0.1:' + address.port
      + '/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0,supports_websockets=' + websocket + '}',
    '-c', 'otel.log_user_prompt=false',
    '-c', 'otel.exporter={otlp-http={endpoint="http://127.0.0.1:4318/v1/logs",protocol="json"}}',
    '-c', 'otel.trace_exporter={otlp-http={endpoint="http://127.0.0.1:4318/v1/traces",protocol="json"}}',
    'Local timing witness.']
  const execute = async () => {
  const child = spawn('codex', options, {stdio: ['ignore', 'pipe', 'pipe']})
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => {stdout = (stdout + chunk.toString()).slice(-65536)})
  child.stderr.on('data', chunk => {stderr = (stderr + chunk.toString()).slice(-65536)})
  const deadline = setTimeout(() => child.kill('SIGTERM'), 30000)
  const result = await new Promise<{code: number | null; signal: string | null}>((done, reject) => {
    child.once('error', reject); child.once('close', (code, signal) => done({code, signal}))
  }).finally(() => clearTimeout(deadline))
  return {...result, stdout, stderr, sessionId: undefined as string | undefined, turnStatus: undefined as string | undefined, finalText: undefined as string | undefined}
  }
  const nativeResult = surface === 'exec' ? await execute() : await nativeAppServerTurn(options.slice(options.indexOf('-c'), -1), temporary)
  const {stdout, stderr, ...result} = nativeResult
  await writeFile(join(directory, 'native-console.json'), JSON.stringify({stdout, stderr, requests, websocketMessages, modelSubmissions, ...result}) + '\n', {mode: 0o600})
  const rows = stdout.split('\n').flatMap(line => {try {return [JSON.parse(line)]} catch {return []}})
  const sessionId = nativeResult.sessionId ?? rows.find(row => row.type === 'thread.started')?.thread_id
  assert.ok(sessionId, 'Actual Codex must publish its thread ID; inspect native-console.json')
  const expectedSubmissions = mode === 'websocket-truncated' ? 2 : 1
  assert.equal(modelSubmissions, expectedSubmissions)
  if (websocket) assert.ok(requests.some(item => item.method === 'WS:response.create'), 'The witness must actually use WebSocket, not HTTP fallback')
  if (mode === 'websocket-truncated') assert.equal(requests.filter(item => item.method === 'POST' && item.path === '/v1/responses').length, 1)
  if (surface === 'app-server') {
    assert.equal(result.code, 0, 'The owned app-server must shut down normally')
    assert.equal(nativeResult.turnStatus, successful ? 'completed' : 'failed')
    if (successful) assert.equal(nativeResult.finalText, 'Timing witness.')
  } else if (successful) {
    assert.equal(result.code, 0, 'The controlled stream must complete successfully')
    assert.ok(rows.some(row => row.type === 'item.completed' && row.item?.text === 'Timing witness.'))
    assert.ok(rows.some(row => row.type === 'turn.completed'))
  } else assert.notEqual(result.code, 0, 'Refused or truncated provider responses must fail')
  assert.equal(result.signal, null)
  const source = join(timingDirectory(), 'otel')
  const measuredTransport = (native: Awaited<ReturnType<typeof otelTiming>>) => {
    const items = native.segments.filter(item => item.category === 'model-transport')
    const intervals = union(providerWindows.length ? providerWindows.flatMap(provider => items.map(item =>
      ({start: Math.max(provider.started, item.start), end: Math.min(provider.finished!, item.end)}))) : items)
    return intervals.reduce((total, item) => total + item.end - item.start, 0)
  }
  const expectedMinimum = (mode === 'refusal' ? 100 : successful ? 800 : 650) * expectedSubmissions
  let native = await otelTiming(source, sessionId, 0, Date.now())
  const until = Date.now() + 10000
  // Logs and traces have independent asynchronous Collector batches. A warmup
  // request's zero-duration event does not prove sampling evidence is present.
  while (measuredTransport(native) < expectedMinimum && Date.now() < until) {
    await delay(100); native = await otelTiming(source, sessionId, 0, Date.now())
  }
  await writeFile(join(directory, 'native-timing.json'), JSON.stringify({sessionId, requests, result, mode, providerWindows, ...native}, null, 2) + '\n')
  assert.ok(native.segments.some(item => item.category === 'model-transport' && item.end - item.start >= 100),
    'Actual native transport duration must include the controlled 150 ms provider delay')
  const nativeTransportSegments = native.segments.filter(item => item.category === 'model-transport').length
  let streamingCoverage: {providerMs: number; measuredMs: number; unmeasuredMs: number} | undefined
  if (mode !== 'refusal') {
    const measuredMs = measuredTransport(native)
    const providerMs = union(providerWindows.map(item => ({start: item.started, end: item.finished!})))
      .reduce((total, item) => total + item.end - item.start, 0)
    streamingCoverage = {providerMs, measuredMs, unmeasuredMs: providerMs - measuredMs}
    await writeFile(join(directory, 'streaming-coverage.json'), JSON.stringify(streamingCoverage, null, 2) + '\n')
    assert.ok(measuredMs >= expectedMinimum,
      'Native transport timing must cover the emitted waits; an unmeasured EOF tail stays unknown')
    assert.ok(measuredMs <= providerMs, 'Overlapping transport measurements cannot inflate provider wall time')
  }
  const secret = 'private-timing-sentinel', now = Date.now(), syntheticSpanId = randomBytes(8).toString('hex'), syntheticTraceId = randomBytes(16).toString('hex')
  const attribute = (key: string, value: string) => ({key, value: {stringValue: value}})
  const response = await fetch('http://127.0.0.1:4318/v1/traces', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({resourceSpans: [{resource: {attributes: [attribute('conversation.id', sessionId), attribute('private', secret)]},
      scopeSpans: [{spans: [{traceId: syntheticTraceId, spanId: syntheticSpanId, name: 'codex.api_request',
        startTimeUnixNano: String(BigInt(now - 100) * 1000000n), endTimeUnixNano: String(BigInt(now) * 1000000n),
        attributes: [attribute('private', secret)], status: {message: secret},
        events: [{name: secret, attributes: [attribute('private', secret)]}],
        links: [{traceId: syntheticTraceId, spanId: randomBytes(8).toString('hex'), attributes: [attribute('private', secret)]}]}]}]}]})})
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
  const receipt = {passed: true, mode, surface, sessionId, requests, websocketMessages, modelSubmissions, providerWindows, streamingCoverage, paidRequests: 0, nativeTransportSegments, syntheticTimingSpans: 1,
    capture: {operations: 500, elapsedMs, perOperationMs: elapsedMs / 500}, nativeConsoleRetained: true, collectorPrivacy: true}
  await writeFile(join(directory, 'verified.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify(receipt))
  // Retain only metadata; the temporary native workspace has no accepted work.
  await readFile(join(directory, 'verified.json'))
} finally {
  for (const connection of sockets.clients) connection.terminate()
  await new Promise<void>(done => sockets.close(() => done()))
  await new Promise<void>(done => server.close(() => done()))
  await rm(temporary, {recursive: true, force: true})
}
