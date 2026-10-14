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

// Actual Codex -> official Collector, with a controlled loopback HTTP failure.
// No external inference, credentials, tools or production profiles are used.
const directory = resolve(process.argv[2] ?? 'artifacts/development-time-native')
await mkdir(directory, {recursive: true})
const temporary = await mkdtemp(join(tmpdir(), 'berry-native-timing-'))
const requests: {method: string; path: string}[] = []
const server = createServer(async (request, response) => {
  requests.push({method: request.method ?? '', path: request.url?.split('?')[0] ?? ''})
  request.resume()
  await delay(150)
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
  assert.notEqual(result.code, 0, 'The controlled provider refused the request')
  assert.equal(result.signal, null)
  const source = join(timingDirectory(), 'otel')
  let native = await otelTiming(source, sessionId, 0, Date.now())
  const until = Date.now() + 10000
  while (!native.segments.some(item => item.category === 'model-transport') && Date.now() < until) {
    await delay(100); native = await otelTiming(source, sessionId, 0, Date.now())
  }
  await writeFile(join(directory, 'native-timing.json'), JSON.stringify({sessionId, requests, result, ...native}, null, 2) + '\n')
  assert.ok(native.segments.some(item => item.category === 'model-transport' && item.end - item.start >= 100),
    'Actual native transport duration must include the controlled 150 ms provider delay')
  const nativeTransportSegments = native.segments.filter(item => item.category === 'model-transport').length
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
  const receipt = {passed: true, sessionId, requests, paidRequests: 0, nativeTransportSegments, syntheticTimingSpans: 1,
    capture: {operations: 500, elapsedMs, perOperationMs: elapsedMs / 500}, nativeConsoleRetained: true, collectorPrivacy: true}
  await writeFile(join(directory, 'verified.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify(receipt))
  // Retain only metadata; the temporary native workspace has no accepted work.
  await readFile(join(directory, 'verified.json'))
} finally {await new Promise<void>(done => server.close(() => done())); await rm(temporary, {recursive: true, force: true})}
