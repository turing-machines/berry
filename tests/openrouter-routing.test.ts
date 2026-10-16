import {ControlledGeneration} from './fixtures/model-resource.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, type ServerResponse} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {models, describeModels} from '../composition/models.ts'
import {OpenRouterGeneration} from '../components/openrouter/generation.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import {readGeneration} from '../machine/models/generation.ts'
import {StreamTimeout} from '../components/openrouter/timeout.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import type {Json} from '../machine/memory/value.ts'
import {setup, limits, TestClock} from './helpers.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const connection = 'openrouter-deepseek-v4.1-flash-stream'
const selection = {select: {operation: 'generation' as const, interaction: 'stream' as const}}
const needs = {operation: 'generation' as const, tools: true, structured_output: false}
const input = {instructions: 'Answer.', input: 'Hello', tools: [], turns: []}

class ManualClock extends TestClock {
  readonly pending = new Map<symbol, {at: number; finish: () => void}>()
  override now() { return this.time }
  override wait(ms: number, signal?: AbortSignal): Promise<void> {
    if (!signal) return delay(ms)
    signal?.throwIfAborted()
    if (!ms) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const id = Symbol(), cleanup = () => { this.pending.delete(id); signal?.removeEventListener('abort', abort) }
      const abort = () => {cleanup(); reject(signal!.reason)}
      this.pending.set(id, {at: this.time + ms, finish: () => {cleanup(); resolve()}})
      signal?.addEventListener('abort', abort, {once: true})
    })
  }
  advance(ms: number) {
    this.time += ms
    for (const item of [...this.pending.values()]) if (item.at <= this.time) item.finish()
  }
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) {if (check()) return; await delay(5)}
  assert.fail('The fixture did not reach the expected boundary')
}

async function fixture(t: TestContext, route = connection) {
  const requests: {body: Record<string, any>; response: ServerResponse}[] = []
  const server = createServer(async (request, response) => {
    const bytes: Buffer[] = []
    for await (const part of request) bytes.push(part as Buffer)
    assert.equal(request.headers['x-openrouter-metadata'], 'enabled')
    requests.push({body: JSON.parse(Buffer.concat(bytes).toString()), response})
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const clock = new ManualClock()
  const descriptor = describeModels(source, [route]).models[0] as GenerationDescriptor
  const adapter = new OpenRouterGeneration(descriptor, 'fixture-key', (url, init) =>
    fetch(new URL(new URL(String(url)).pathname, origin), init), clock, {identity: 'controlled-model'})
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, adapter, {identity: 'controlled-model'})], [route])
  const definition = parseRoutine('---\nname: witness\ndescription: Exercise provider routing.\nmodel:\n  select:\n    operation: generation\n    interaction: stream\n---\nComplete the request.')
  const routine = composeRoutines([definition], catalog, [], [route]).routines[0]!
  const c = await setup([...catalog.bindings, routine.binding], undefined, clock)
  t.after(async () => {await c.control.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))})
  const id = await c.control.start('witness', 'Hello', routine.permissions, {...limits, deadline: 1000000})
  const running = c.control.run(id)
  const request = async (n: number) => {await until(() => requests.length > n); return requests[n]!}
  const event = (response: ServerResponse, delta: Json, finish: string | null = null) => {
    if (!response.headersSent) response.writeHead(200, {'content-type': 'text/event-stream'})
    response.write(`data: ${JSON.stringify({id: 'response', model: descriptor.id, provider: 'upstream',
      choices: [{index: 0, delta, finish_reason: finish}]})}\n\n`)
  }
  const done = (response: ServerResponse) => {event(response, {role: 'assistant', content: 'READY'}, 'stop'); response.end('data: [DONE]\n\n')}
  return {...c, clock, id, running, request, event, done, requests}
}

test('provider routing is validated, recorded and exposed by the effective catalog without changing the selected model', async () => {
  let sent: any
  const catalog = models(source, {openrouter: 'fixture-key'}, async (_url, init) => {
    sent = JSON.parse(String(init?.body))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'READY'}}]})
  })
  const provider = {order: ['primary', 'backup/fp8'], only: ['primary', 'backup/fp8'], ignore: ['excluded'],
    allow_fallbacks: true, require_parameters: true, data_collection: 'deny', zdr: true, enforce_distillable_text: true,
    quantizations: ['fp8', 'bf16'], sort: {by: 'latency', partition: 'model'},
    preferred_max_latency: {p90: 10}, preferred_min_throughput: 40, max_price: {prompt: 1, completion: 2, request: 0.1, image: 0.01}}
  const selected = catalog.resolve({provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash', extra_body: {provider}}, needs,
    new Set(['openrouter-deepseek-v4.1-flash']))
  const prepared = selected.generation.prepare(input, selected.settings) as any
  assert.deepEqual(prepared.body.provider, provider)
  await selected.generation.execute(prepared, {id: 'routing', signal: new AbortController().signal})
  assert.deepEqual(sent.provider, provider)
  assert.equal(sent.model, selected.descriptor.id)
  assert.equal(sent.models, undefined)
  const effective = catalog.describe(new Set([selected.descriptor.connection])).models[0]!
  assert.equal(effective.settings.properties?.extra_body?.properties?.provider?.properties?.zdr?.type, 'boolean')
  for (const provider of [{require_parameters: false}, {sort: 'fastest'}, {max_price: {prompt: -1}}, {timeout: 5}]) {
    assert.throws(() => catalog.resolve({...selection, extra_body: {provider}}, needs))
  }
  for (const provider of [{only: []}, {only: ['primary', 'primary']}, {order: [' primary']}, {preferred_max_latency: {}}]) {
    const selected = catalog.resolve({...selection, extra_body: {provider}}, needs)
    assert.throws(() => selected.generation.prepare(input, selected.settings), /Invalid|Empty/)
  }
  const pinned = catalog.resolve({provider: 'openrouter', id: 'minimax/minimax-m3'}, needs)
  assert.deepEqual((pinned.generation.prepare(input, pinned.settings) as any).body.provider.only, ['together'])
  assert.throws(() => catalog.resolve({provider: 'openrouter', id: 'minimax/minimax-m3', extra_body: {provider: {only: ['other']}}}, needs))
})

test('stalled HTTP startup, heartbeats and role-only SSE frames share the first-data deadline and recorded retry path', {timeout: 10000}, async t => {
  for (const mode of ['headers', 'heartbeat']) await t.test(mode, async t => {
    const c = await fixture(t), first = await c.request(0)
    if (mode === 'heartbeat') {
      c.event(first.response, {role: 'assistant', content: ''})
      first.response.write(': OPENROUTER PROCESSING\n\n')
      await delay(30)
    }
    c.clock.advance(29999)
    await delay(10)
    assert.equal(c.control.view(c.id).calls[0]!.outcome, null)
    c.clock.advance(1)
    await until(() => !!c.control.view(c.id).calls[0]!.retry)
    const failed = (await c.control.details(c.id)).calls[0]!.attempts![0]!.outcome
    assert.equal(failed.status, 'failed')
    assert.match(JSON.stringify(failed.content), /first_data timeout after 30000ms/)
    await until(() => c.clock.pending.size > 0)
    c.clock.advance(6000)
    const second = await c.request(1)
    assert.deepEqual(second.body, first.body, 'Retry preserves the request and the permitted fallback routes')
    assert.equal(second.body.provider.allow_fallbacks, true)
    c.done(second.response)
    assert.deepEqual(await c.running, {status: 'completed', content: 'READY'})
    assert.equal(c.requests.length, 2)
    assert.equal(c.control.unresolvedCalls.length, 0)
    assert.equal(c.clock.pending.size, 0, 'Completed attempts dispose all timeout waits')
  })
})

test('reasoning renews idle time; a later stall retries without dispatching unfinished tools', {timeout: 10000}, async t => {
  const c = await fixture(t), first = await c.request(0)
  c.event(first.response, {role: 'assistant', reasoning: 'working'})
  await delay(30)
  c.clock.advance(20000)
  c.event(first.response, {reasoning: 'still working'})
  await until(() => [...c.clock.pending.values()].some(wait => wait.at === c.clock.now() + 30000))
  c.clock.advance(20000)
  assert.equal(c.control.view(c.id).calls[0]!.outcome, null, 'Forty seconds of active inference is not a first-data timeout')
  c.event(first.response, {tool_calls: [{index: 0, id: 'incomplete', type: 'function', function: {name: "computer.write_text", arguments: '{'}}]})
  await until(() => [...c.clock.pending.values()].some(wait => wait.at === c.clock.now() + 30000))
  c.clock.advance(30000)
  await until(() => !!c.control.view(c.id).calls[0]!.retry)
  assert.match(JSON.stringify(await c.control.outcome(c.control.view(c.id).calls[0]!.attempts![0]!.outcome)), /idle timeout after 30000ms/)
  await until(() => c.clock.pending.size > 0)
  c.clock.advance(6000)
  c.done((await c.request(1)).response)
  assert.deepEqual(await c.running, {status: 'completed', content: 'READY'})
  assert.equal(c.control.view(c.id).calls.length, 1)
  assert.equal(c.control.view(c.id).calls[0]!.attempts!.length, 1)
})

test('terminal evidence stays non-retryable, while shown text interrupted by a timeout stays in the transcript and is answered again in full', {timeout: 10000}, async t => {
  await t.test('terminal', async t => {
    const c = await fixture(t), first = await c.request(0)
    c.event(first.response, {role: 'assistant', content: ''}, 'stop')
    await delay(40)
    c.clock.advance(30000)
    assert.equal((await c.running).status, 'unknown')
    assert.equal(c.requests.length, 1)
  })
  await t.test('text', async t => {
    const c = await fixture(t), first = await c.request(0)
    c.event(first.response, {role: 'assistant', content: 'Partial answer'})
    await delay(40)
    c.clock.advance(30000)
    // Like an interrupted inference, a fresh attempt of the same call answers.
    await until(() => !!c.control.view(c.id).calls[0]!.retry)
    await until(() => c.clock.pending.size > 0)
    c.clock.advance(6000)
    c.done((await c.request(1)).response)
    assert.equal((await c.running).status, 'completed')
    assert.equal(c.requests.length, 2)
    const call = c.control.view(c.id).calls[0]!
    assert.equal((await c.control.details(c.id)).calls[0]!.attempts![0]!.outcome.status, 'failed', 'The interrupted attempt is recorded')
    assert.ok((await c.control.read(call.id)).records.some(item => item.content === 'Partial answer'), 'The shown partial text remains in the transcript')
  })
})

test('local processing time is excluded from provider silence and owner cancellation cannot become a retry', async () => {
  const clock = new ManualClock(), owner = new AbortController()
  const timeout = new StreamTimeout({first_data_ms: 30, idle_ms: 20}, clock, owner.signal)
  await timeout.wait(async () => 'headers')
  timeout.progress()
  clock.advance(1000)
  assert.equal(await timeout.wait(async () => 'data'), 'data')
  const pending = timeout.wait(() => new Promise(() => {}))
  owner.abort(new Error('Owner stopped'))
  await assert.rejects(pending, /Owner stopped/)
  assert.equal(clock.pending.size, 0)
})

test('router fallback evidence survives a metadata-only final SSE chunk', async () => {
  const routing = {attempt: 2, strategy: 'direct', attempts: [{provider: 'primary', status: 503}, {provider: 'backup', status: 200}]}
  const data = [{id: 'g', provider: 'backup', model: 'deepseek/deepseek-v4.1-flash', choices: [{index: 0,
    delta: {role: 'assistant', content: 'READY'}, finish_reason: 'stop'}]}, {choices: [], openrouter_metadata: routing}]
  const catalog = models(source, {openrouter: 'fixture-key'}, async () => new Response(
    data.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}}), [connection])
  const selected = catalog.resolve(selection, needs)
  const result = await selected.generation.execute(selected.generation.prepare(input, selected.settings), {
    id: 'metadata', signal: new AbortController().signal, port: {
      async emit() {return 0}, async emitBatch() {return []}, async receive() {throw new Error('Output-only fixture')},
    },
  })
  assert.equal(result.isError, false)
  assert.deepEqual((readGeneration(result.content).metadata as Record<string, Json>).routing, routing)
})

test('ordinary Luna permits compatible fallback while tool subsets resolve to the preserved pinned connection', () => {
  const catalog = models(source, {openrouter: 'fixture'}, async () => {throw new Error('No dispatch during selection')})
  for (const interaction of ['request', 'stream'] as const) {
    const selected = catalog.resolve({select: {operation: 'generation', interaction}}, needs, new Set(['openrouter-gpt-6-luna-routed', 'openrouter-gpt-6-luna-routed-stream']))
    assert.equal(selected.descriptor.connection, 'openrouter-gpt-6-luna-routed' + (interaction === 'stream' ? '-stream' : ''))
    const prepared = selected.generation.prepare(input, selected.settings) as any
    assert.equal(prepared.body.provider.allow_fallbacks, true)
    assert.equal(prepared.body.provider.only, undefined)
    assert.equal(prepared.body.provider.require_parameters, true)
    assert.equal(prepared.body.provider.sort, 'latency')
    const subset = catalog.resolve({select: {operation: 'generation', interaction, tool_choice: ['allowed_tools']}}, needs)
    assert.equal(subset.descriptor.connection, 'openrouter-gpt-6-luna' + (interaction === 'stream' ? '-stream' : ''))
    const exact = subset.generation.prepare({...input, tools: [{name: 'echo', description: 'Echo', input: {type: 'string'}}],
      toolChoice: {type: 'allowed_tools', tools: ['echo']}}, subset.settings) as any
    assert.deepEqual(exact.body.provider, {allow_fallbacks: false, only: ['openai'], require_parameters: true})
  }
})

test('Luna timeout retains safe upstream evidence and the next recorded attempt permits a different provider', {timeout: 10000}, async t => {
  const c = await fixture(t, 'openrouter-gpt-6-luna-routed-stream'), first = await c.request(0)
  first.response.writeHead(200, {'content-type': 'text/event-stream'})
  first.response.write(`data: ${JSON.stringify({id: 'gen-stalled', model: 'openai/gpt-6-luna', provider: 'OpenAI',
    openrouter_metadata: {attempt: 1, region: 'LAX', request_body: 'PRIVATE',
      endpoints: {total: 7, available: [{provider: 'OpenAI', selected: true, secret: 'PRIVATE'}]}},
    choices: [{index: 0, delta: {role: 'assistant', reasoning: 'working'}, finish_reason: null}]})}\n\n`)
  await until(() => [...c.clock.pending.values()].some(wait => wait.at === c.clock.now() + 120000))
  await delay(30)
  c.clock.advance(120000)
  await until(() => !!c.control.view(c.id).calls[0]!.retry)
  const failure = (await c.control.details(c.id)).calls[0]!.attempts![0]!.outcome.content as any
  assert.equal(failure.metadata.id, 'gen-stalled')
  assert.equal(failure.metadata.provider, 'OpenAI')
  assert.equal(failure.metadata.routing.endpoints.total, 7)
  assert.equal(JSON.stringify(failure).includes('PRIVATE'), false)
  await until(() => c.clock.pending.size > 0)
  c.clock.advance(6000)
  const second = await c.request(1)
  assert.deepEqual(second.body, first.body)
  assert.equal(second.body.provider.allow_fallbacks, true)
  second.response.writeHead(200, {'content-type': 'text/event-stream'})
  second.response.end(`data: ${JSON.stringify({id: 'gen-backup', provider: 'Azure', model: 'openai/gpt-6-luna',
    choices: [{index: 0, delta: {role: 'assistant', content: 'READY'}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`)
  assert.deepEqual(await c.running, {status: 'completed', content: 'READY'})
  const result = (await c.control.details(c.id)).calls[0]!.outcome!.content as any
  assert.equal(result.metadata.provider, 'Azure')
})

test('the Luna catalog allowance survives buffered reasoning beyond thirty seconds without restarting inference', {timeout: 10000}, async t => {
  const c = await fixture(t, 'openrouter-gpt-6-luna-routed-stream'), first = await c.request(0)
  c.event(first.response, {role: 'assistant', reasoning: 'Working on the next change'})
  await until(() => [...c.clock.pending.values()].some(wait => wait.at === c.clock.now() + 120000))
  c.clock.advance(45000)
  first.response.write(': OPENROUTER PROCESSING\n\n')
  await delay(30)
  assert.equal(c.control.view(c.id).calls[0]!.outcome, null)
  c.done(first.response)
  assert.deepEqual(await c.running, {status: 'completed', content: 'READY'})
  assert.equal(c.requests.length, 1)
  assert.equal(c.control.unresolvedCalls.length, 0)
})
