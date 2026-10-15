import {ControlledGeneration} from './fixtures/model-resource.ts'
import {describedProviders} from './fixtures/model-providers.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {payloadBytes} from '../components/openrouter/stream.ts'
import { createServer, type ServerResponse } from 'node:http'
import { stringify } from 'yaml'
import { models, describeModels } from '../composition/models.ts'
import { OpenRouterGeneration } from '../components/openrouter/generation.ts'
import { parseRoutine } from '../native/parse.ts'
import { composeRoutines } from '../composition/native.ts'
import { readGeneration } from '../machine/models/generation.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor, type ModelDescriptor} from '../machine/models/descriptor.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Schema } from '../machine/control/tool-definition.ts'
import type { Json } from '../machine/memory/value.ts'
import type { PortDefinition } from '../machine/ports/port.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, flush, RetryClock } from './helpers.ts'
import {SystemClock} from '../adapters/clock/system.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const selection = { select: { operation: 'generation' as const, interaction: 'stream' as const } }
const needs = { operation: 'generation' as const, tools: true, structured_output: true }
const outputPort = { input: false, output: true, limits: { messages: 32, bytes: 8192, pending: 1 } }
const chunk = (delta: Json, finish: string | null = null, extra: Record<string, Json> = {}) => ({
  id: 'generation-1', model: 'served-model', provider: 'served-provider', created: 1, object: 'chat.completion.chunk',
  choices: [{ index: 0, delta, finish_reason: finish }], ...extra,
})
type Request = { body: Record<string, any>; response: ServerResponse }

async function fixture(t: TestContext, tools: readonly Binding[] = [], catalogSource = source, output?: Schema, port?: PortDefinition, fastClock = false) {
  const pending: Request[] = []
  const receivers: ((request: Request) => void)[] = []
  const requests: Request[] = []
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = []
    for await (const part of request) parts.push(part as Buffer)
    const accepted = { body: JSON.parse(Buffer.concat(parts).toString()), response }
    requests.push(accepted)
    const receive = receivers.shift()
    if (receive) receive(accepted)
    else pending.push(accepted)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await server.close() })
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const send: typeof fetch = (url, init) => fetch(new URL(new URL(String(url)).pathname, origin), init)
  const connections = ['openrouter-haiku', 'openrouter-haiku-stream']
  const data = describeModels(catalogSource, connections)
  let time = 0
  const clock = {now: () => time += 1000, wait: async (ms: number, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    // Retry waits (at most about 20 seconds) pass immediately; stream silence allowances stay real.
    if (ms >= 25000) await new SystemClock().wait(ms, signal)
  }}
  const catalog = fastClock ? new ModelCatalog(data.models.map(descriptor => (new ControlledGeneration(descriptor as GenerationDescriptor, new OpenRouterGeneration(descriptor as GenerationDescriptor, 'fixture-key', send, clock, {identity: 'controlled-model'}), {identity: 'controlled-model'}))), data.preference)
    : models(catalogSource, { openrouter: 'fixture-key' }, send, connections)
  const selected = catalog.resolve(selection, needs)
  const definition = parseRoutine(`---\nname: stream-test\ndescription: Test streaming generation\n${stringify({ model: selection })}${tools.length ? `tools: [${tools.map(t => t.id).join(', ')}]\n` : ''}${output ? stringify({ output }) : ''}${port ? stringify({ port }) : ''}---\nAnswer using the supplied tools when needed.\n`)
  const routines = composeRoutines([definition], catalog, tools, [...catalog.bindings, ...tools].map(b => b.id).concat('stream-test')).routines
  const bindings = [...catalog.bindings, ...tools, ...routines.map(r => r.binding)]
  const c = await setup(bindings, undefined, fastClock ? new RetryClock() : undefined)
  t.after(async () => await c.control.close())
  const id = await c.control.start('stream-test', 'Hello', routines[0]!.permissions, {...limits, deadline: 1000000})
  await c.control.pump()
  for (let count = 0; !c.control.view(id).calls.length && count < 100; count++) {await c.control.pump(); await flush()}
  const callId = c.control.view(id).calls[0]!.id
  const request = () => pending.length ? Promise.resolve(pending.shift()!) : new Promise<Request>(resolve => receivers.push(resolve))
  const event = (response: ServerResponse, value: Json) => {
    if (!response.headersSent) response.writeHead(200, { 'content-type': 'text/event-stream' })
    const bytes = Buffer.from(`data: ${JSON.stringify(value)}\n\n`)
    // Exercise SDK framing across arbitrary byte boundaries, including UTF-8.
    for (let offset = 0; offset < bytes.length; offset += 7) response.write(bytes.subarray(offset, offset + 7))
  }
  const end = (response: ServerResponse) => response.end('data: [DONE]\n\n')
  return { ...c, id, callId, bindings, selected, requests, request, event, end,
    reader: () => c.control.subscribe(callId, { signal: t.signal }).getReader() }
}

test('tool-capable streaming retains decision fragments, then publishes the decision once as progress and the completed answer', {timeout: 5000}, async t => {
  const echo: Binding = {id: 'echo', version: '1', tool: {definition: {name: 'echo', description: 'Echo'},
    async execute() {return {isError: false, content: 'checked'}}}}
  const c = await fixture(t, [echo], source, undefined, outputPort), first = await c.request()
  const sourceReader = c.reader(), reader = c.control.subscribe(c.id, {signal: t.signal}).getReader()
  await sourceReader.read(); const pending = sourceReader.read()
  const initial = (await reader.read()).value!
  c.event(first.response, chunk({role: 'assistant', content: 'Checking.'}))
  assert.deepEqual((await pending).value!.records.map(record => record.content), ['Checking.'])
  assert.equal(c.control.view(c.id).calls[0]!.outcome, null)
  assert.deepEqual((await c.control.read(c.id)).records, [])
  await sourceReader.cancel(); await reader.cancel()
  const resumed = c.control.subscribe(c.id, {signal: t.signal, after: initial.cursor}).getReader()
  assert.deepEqual((await resumed.read()).value!.records, [])
  c.event(first.response, chunk({tool_calls: [{index: 0, id: 'echo-1', type: 'function', function: {name: 'echo', arguments: '{}'}}]}, 'tool_calls'))
  c.end(first.response)
  const running = c.control.run(c.id), second = await c.request()
  c.event(second.response, chunk({role: 'assistant', content: 'Done.'}, 'stop')); c.end(second.response)
  assert.deepEqual(await running, {status: 'completed', content: 'Done.'})
  const final = {type: 'response.completed', response: {id: c.control.view(c.id).calls.at(-1)!.id, content: 'Done.'}}
  const published = [['progress', 'Checking.'], ['message', final]]
  assert.deepEqual((await c.control.read(c.id)).records.map(record => [record.kind, record.content]), published)
  const tail: unknown[] = []
  for (;;) {
    const page = await resumed.read()
    if (page.done) break
    tail.push(...page.value.records.map(record => [record.kind, record.content]))
    if (page.value.outcome) assert.equal(page.value.outcome.status, 'completed')
  }
  assert.deepEqual(tail, published)
  assert.equal(readGeneration((await c.control.details(c.id)).calls[0]!.outcome!.content).text, 'Checking.')
})

test('OpenRouter SDK streams recorded text before completion, flushes short fragments and retains final accounting', { timeout: 5000 }, async t => {
  const c = await fixture(t)
  const { body, response } = await c.request()
  assert.equal(body.stream, true)
  assert.deepEqual(body.stream_options, { include_usage: true })
  assert.deepEqual(body.provider, { require_parameters: true, allow_fallbacks: true, sort: 'latency', preferred_max_latency: {p90: 10} })
  const reader = c.reader()
  await reader.read()
  const first = reader.read()
  c.event(response, chunk({ role: 'assistant', content: 'Hello 🌍' }))
  const preview = (await first).value!
  assert.equal(preview.outcome, null)
  assert.equal(preview.records[0]!.content, 'Hello 🌍')
  const buffered = reader.read()
  c.event(response, chunk({ content: ' again' }))
  assert.equal((await buffered).value!.records[0]!.content, ' again', 'The short fragment flushes while the provider remains open')
  c.event(response, chunk({ content: '' }, 'stop'))
  c.event(response, chunk({ role: 'assistant', content: '' }, 'stop', { usage: { prompt_tokens: 9, completion_tokens: 3, cost: 0.001 } }))
  c.end(response)
  const outcome = await c.control.run(c.id)
  assert.deepEqual(outcome, { status: 'completed', content: 'Hello 🌍 again' })
  const terminal = (await reader.read()).value!
  const result = readGeneration(terminal.outcome!.content)
  assert.deepEqual(result.usage, { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12, cost: 0.001 })
  assert.deepEqual(result.metadata, { id: 'generation-1', model: 'served-model', provider: 'served-provider', finish_reason: 'stop' })
  assert.equal((await reader.read()).done, true)
  assert.equal(c.requests.length, 1)
})

test('streamed tool arguments wait for complete validation; reasoning fragments survive the next SDK request', { timeout: 5000 }, async t => {
  let called = 0
  const echo: Binding = { id: 'echo', version: '1', tool: { definition: { name: 'echo', description: 'Echo the argument' },
    async execute(args) { called++; assert.equal(args, 'hello'); return { isError: false, content: 'checked' } } } }
  const c = await fixture(t, [echo])
  const first = await c.request()
  c.event(first.response, chunk({ role: 'assistant', content: null, reasoning: 'first ', reasoning_details: [
    { index: 0, type: 'reasoning.text', text: 'first ', signature: null, id: 'r', format: 'anthropic-claude-v1' },
  ], tool_calls: [{ index: 0, id: 'tool-1', type: 'function', function: { name: 'echo', arguments: '{"input":' } }] }))
  c.event(first.response, chunk({ reasoning: 'second', reasoning_details: [
    { index: 0, type: 'reasoning.text', text: 'second', signature: 'signed', id: 'r', format: 'anthropic-claude-v1' },
  ], tool_calls: [{ index: 0, function: { arguments: JSON.stringify(JSON.stringify('hello')) + '}' } }] }))
  await flush()
  assert.equal(called, 0)
  assert.equal(c.control.view(c.id).calls.length, 1)
  assert.equal((await c.control.read(c.callId)).records.length, 0, 'Reasoning and incomplete tool calls do not enter the display port')
  c.event(first.response, chunk({}, 'tool_calls'))
  c.end(first.response)
  const running = c.control.run(c.id)
  void running.catch(() => {}) // Teardown may close Control after an earlier assertion fails.
  const second = await c.request()
  assert.equal(called, 1)
  const continuation = second.body.messages.findLast((message: { role: string }) => message.role === 'assistant')
  assert.equal(continuation.reasoning, 'first second')
  assert.deepEqual(continuation.reasoning_details, [
    { index: 0, type: 'reasoning.text', text: 'first second', signature: 'signed', id: 'r', format: 'anthropic-claude-v1' },
  ])
  assert.equal(continuation.tool_calls[0].function.arguments, JSON.stringify({input: JSON.stringify('hello')}))
  assert.equal('parsed' in continuation, false)
  assert.equal('parsed_arguments' in continuation.tool_calls[0].function, false)
  c.event(second.response, chunk({ role: 'assistant', content: 'Done' }, 'stop'))
  c.end(second.response)
  assert.deepEqual(await running, { status: 'completed', content: 'Done' })
  assert.equal(c.requests.length, 2)
})

test('cancelling generation closes the SDK connection and preserves partial output without resuming work', { timeout: 5000 }, async t => {
  const c = await fixture(t, [], source, undefined, outputPort)
  const { response } = await c.request()
  const closed = new Promise<void>(resolve => response.on('close', resolve))
  const reader = c.reader()
  await reader.read()
  const first = reader.read()
  c.event(response, chunk({ role: 'assistant', content: 'Partial' }))
  await first
  await c.control.cancel(c.id)
  assert.equal((await reader.read()).value!.outcome!.status, 'cancelled')
  assert.equal((await reader.read()).done, true)
  await closed
  await flush()
  assert.equal((await c.control.read(c.callId)).records.length, 1)
  assert.equal((await c.control.read(c.id)).records[0]!.content, 'Partial')
  assert.equal(c.requests.length, 1)
  const reopened = await setup(c.bindings, new MemoryStore((await Array.fromAsync(c.store.read()))))
  try { assert.equal((await reopened.control.run(c.id)).status, 'cancelled') } finally { await reopened.control.close() }
})

test('host loss during streaming restores context and retries inference without erasing visible output', { timeout: 5000 }, async t => {
  const c = await fixture(t, [], source, undefined, outputPort)
  const { response, body } = await c.request()
  const reader = c.reader()
  await reader.read()
  const first = reader.read()
  c.event(response, chunk({ role: 'assistant', content: 'Partial' }))
  await first
  const records = await Array.fromAsync(c.store.read())
  await c.control.close()
  const second = await setup(c.bindings, new MemoryStore(records))
  t.after(async () => await second.control.close())
  const running = second.control.run(c.id)
  const next = await c.request()
  assert.deepEqual(next.body, body)
  c.event(next.response, chunk({role: 'assistant', content: 'Done'}, 'stop'))
  c.end(next.response)
  assert.deepEqual(await running, {status: 'completed', content: 'Done'})
  assert.equal((await second.control.read(c.callId)).records[0]!.content, 'Partial')
  assert.equal((await second.control.read(c.id)).records[0]!.content, 'Partial')
  assert.equal(c.requests.length, 2)
  assert.equal(second.control.unresolvedCalls.length, 0)
  assert.equal(second.control.view(c.id).calls[0]!.recoveries, 1)
})

test('a transport interruption before publication retries only inference, retaining prior effects and diagnostics', { timeout: 8000 }, async t => {
  let effects = 0
  const echo: Binding = { id: 'echo', version: '1', tool: { definition: { name: 'echo', description: 'Count effects' },
    async execute() { effects++; return { isError: false, content: 'recorded effect' } } } }
  const c = await fixture(t, [echo], source, undefined, undefined, true)
  const first = await c.request()
  c.event(first.response, chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'accepted', type: 'function', function: { name: 'echo', arguments: '{}' } }] }, 'tool_calls'))
  c.end(first.response)
  const running = c.control.run(c.id)
  const interrupted = await c.request()
  const call = c.control.view(c.id).calls.at(-1)!
  const reader = c.control.subscribe(call.id, { signal: t.signal }).getReader()
  await reader.read()
  c.clock.time += 1000
  const progress = reader.read()
  c.event(interrupted.response, chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'partial', type: 'function', function: { name: 'echo', arguments: '{"unfinished":' } }] }))
  assert.equal((await progress).value!.records[0]!.kind, 'progress')
  interrupted.response.destroy()
  const next = await c.request()
  // The accepted tool exchange remains in context; partial proposals never enter it.
  assert.deepEqual(next.body, interrupted.body)
  assert.equal(effects, 1)
  c.event(next.response, chunk({ role: 'assistant', content: 'Done' }, 'stop'))
  c.end(next.response)
  assert.equal((await running).status, 'completed')
  const failure = (await c.control.details(c.id)).calls.find(entry => entry.id === call.id)!.attempts![0]!.outcome
  assert.equal(failure.status, 'failed')
  assert.match(JSON.stringify(failure.content), /UND_ERR_SOCKET/)
  assert.match(JSON.stringify(failure.content), /pending_tool_calls=1/)
  assert.match(JSON.stringify(failure.content), /published_chars=0/)
  assert.equal((await c.control.read(call.id)).records[0]!.kind, 'progress')
  assert.equal(c.requests.length, 3)
  assert.equal(effects, 1)
  await reader.cancel()
})

test('API errors inside HTTP 200 streams use the same recorded retry path as HTTP failures', { timeout: 8000 }, async t => {
  for (const code of [503, 429, 'server_error']) await t.test(String(code), async t => {
    const c = await fixture(t, [], source, undefined, undefined, true)
    const first = await c.request()
    first.response.writeHead(200, {'content-type': 'text/event-stream', 'retry-after': '2'})
    c.event(first.response, {error: {code, message: 'secret-provider-detail fixture-key'}})
    c.end(first.response)
    const running = c.control.run(c.id)
    const next = await Promise.race([c.request(), running.then(outcome => {
      throw new Error(`Expected recorded retry, received ${JSON.stringify(outcome)}`)
    })])
    assert.deepEqual(next.body, first.body, 'Retry must preserve the accepted request')
    const calls = (await c.control.details(c.id)).calls
    assert.equal(calls.length, 1)
    const failed = calls[0]!.attempts![0]!.outcome
    assert.equal(failed.status, 'failed')
    const error = (failed.content as {error: {status: number | null; retry_after_ms: number; retryable: boolean}}).error
    assert.equal(error.status, typeof code === 'number' ? code : null)
    assert.equal(error.retry_after_ms, 2000)
    assert.equal(error.retryable, true)
    assert.equal(calls[0]!.retry!.delay_ms, 2000)
    c.event(next.response, chunk({role: 'assistant', content: 'Recovered'}, 'stop'))
    c.end(next.response)
    assert.deepEqual(await running, {status: 'completed', content: 'Recovered'})
    assert.equal(c.requests.length, 2, 'The SDK must not add hidden retries')
    assert.equal(c.control.unresolvedCalls.length, 0)
    assert.equal(JSON.stringify(c.history.commits).includes('secret-provider-detail'), false)
    assert.equal(JSON.stringify(failed).includes('fixture-key'), false)
  })
})

test('permanent API errors inside HTTP 200 streams fail explicitly without retry', { timeout: 5000 }, async t => {
  for (const code of [400]) await t.test(String(code), async t => {
    const c = await fixture(t)
    const {response} = await c.request()
    c.event(response, {error: {code, message: 'private request'}})
    c.end(response)
    const outcome = await c.control.run(c.id)
    assert.equal(outcome.status, 'failed')
    assert.equal((outcome.content as {error: {retryable: boolean}}).error.retryable, false)
    assert.equal(c.requests.length, 1)
    assert.equal(c.control.unresolvedCalls.length, 0)
  })
})

test('a stream API failure retries inference without replaying accepted Tools or incomplete proposals', { timeout: 8000 }, async t => {
  let effects = 0
  const effect: Binding = {id: 'effect', version: '1', tool: {definition: {name: 'effect', description: 'Count effects'},
    async execute() { effects++; return {isError: false, content: 'accepted'} }}}
  const c = await fixture(t, [effect], source, undefined, undefined, true)
  const first = await c.request()
  c.event(first.response, chunk({role: 'assistant', tool_calls: [{index: 0, id: 'first', type: 'function',
    function: {name: 'effect', arguments: '{}'}}]}, 'tool_calls'))
  c.end(first.response)
  const running = c.control.run(c.id)
  const interrupted = await c.request()
  c.event(interrupted.response, chunk({role: 'assistant', reasoning: 'private reasoning',
    tool_calls: [{index: 0, id: 'incomplete', type: 'function', function: {name: 'effect', arguments: '{'}}]}))
  c.event(interrupted.response, {...chunk({}, 'error'), error: {code: 'server_error', message: 'private failure'}})
  c.end(interrupted.response)
  const next = await c.request()
  assert.deepEqual(next.body, interrupted.body)
  assert.equal(effects, 1)
  c.event(next.response, chunk({role: 'assistant', content: 'Done'}, 'stop'))
  c.end(next.response)
  assert.deepEqual(await running, {status: 'completed', content: 'Done'})
  assert.equal(effects, 1)
  assert.equal(c.control.unresolvedCalls.length, 0)
  assert.deepEqual(c.control.view(c.id).calls.map(call => call.outcome?.status), ['completed', 'completed', 'completed'])
  assert.equal(c.control.view(c.id).calls[2]!.attempts!.length, 1)
})

test('HTTP and SSE failures share one retry allowance, including rate limits', { timeout: 8000 }, async t => {
  for (const status of [429, 503]) await t.test(String(status), async t => {
    const c = await fixture(t, [], source, undefined, undefined, true)
    const running = c.control.run(c.id)
    const count = status === 429 ? 6 : 4
    for (let attempt = 0; attempt < count; attempt++) {
      const {response} = await c.request()
      if (attempt % 2 === 0) {
        response.writeHead(status, {'content-type': 'application/json', 'retry-after': '0'})
        response.end(JSON.stringify({error: {code: status, message: 'private failure'}}))
      } else {
        response.writeHead(200, {'content-type': 'text/event-stream', 'retry-after': '0'})
        c.event(response, {error: {code: status, message: 'private failure'}})
        c.end(response)
      }
    }
    assert.equal((await running).status, 'failed')
    assert.equal(c.requests.length, count)
    assert.equal(c.control.view(c.id).calls.length, 1)
    assert.equal(c.control.view(c.id).calls[0]!.attempts!.length, count - 1)
    assert.equal(c.control.unresolvedCalls.length, 0)
    for (const request of c.requests) assert.deepEqual(request.body, c.requests[0]!.body)
  })
})

// A live build stopped for good when OpenRouter reported 502 after 86 visible
// characters: the shown text was treated as a final answer. It is not one.
test('stream interruption after visible text retries the same request and keeps the shown text', { timeout: 8000 }, async t => {
  for (const mode of ['reset', 'api-error']) await t.test(mode, async t => {
    const c = await fixture(t, [], source, undefined, undefined, true)
    const running = c.control.run(c.id)
    const first = await c.request()
    const reader = c.reader()
    await reader.read()
    c.clock.time += 1000
    const progress = reader.read()
    c.event(first.response, chunk({ role: 'assistant', content: 'Visible' }))
    await progress
    await flush()
    if (mode === 'reset') first.response.destroy()
    else {c.event(first.response, {error: {code: 502, message: 'secret-provider-detail'}}); c.end(first.response)}
    const next = await c.request()
    assert.deepEqual(next.body, first.body, 'The retry preserves the accepted request')
    c.event(next.response, chunk({ role: 'assistant', content: 'Visible answer' }, 'stop'))
    c.end(next.response)
    assert.deepEqual(await running, {status: 'completed', content: 'Visible answer'})
    const failed = (await c.control.details(c.id)).calls[0]!.attempts![0]!.outcome
    assert.equal(failed.status, 'failed')
    assert.match(JSON.stringify(failed.content), mode === 'reset' ? /UND_ERR_SOCKET/ : /reported API code 502/)
    assert.match(JSON.stringify(failed.content), /published_chars=7/)
    assert.equal((await c.control.read(c.callId)).records[0]!.content, 'Visible')
    assert.equal(c.requests.length, 2)
    assert.equal(JSON.stringify(c.history.commits).includes('secret-provider-detail'), false)
    await reader.cancel()
  })
})

test('stream interruption after a refusal or a terminal marker is never retried', { timeout: 8000 }, async t => {
  for (const mode of ['refusal', 'terminal']) await t.test(mode, async t => {
    const c = await fixture(t, [], source, undefined, undefined, true)
    const { response } = await c.request()
    const reader = c.reader()
    await reader.read()
    c.clock.time += 1000
    const progress = reader.read()
    c.event(response, chunk({ role: 'assistant', reasoning: 'private', ...(mode === 'refusal' ? { refusal: 'Refused' } : {}) },
      mode === 'terminal' ? 'stop' : null))
    await progress
    // All writes in this frame finish before the server connection is destroyed.
    await flush()
    response.destroy()
    const outcome = await c.control.run(c.id)
    assert.equal(outcome.status, 'unknown')
    assert.match(JSON.stringify(outcome), /UND_ERR_SOCKET/)
    assert.equal(c.requests.length, 1)
    assert.equal(JSON.stringify(outcome).includes('private'), false)
    await reader.cancel()
  })
})

test('pre-publication transport retries stop at the common model retry budget', { timeout: 8000 }, async t => {
  const c = await fixture(t, [], source, undefined, undefined, true)
  const running = c.control.run(c.id)
  for (let attempt = 0; attempt < 4; attempt++) {
    const { response } = await c.request()
    const call = c.control.view(c.id).calls.at(-1)!
    const reader = c.control.subscribe(call.id, { signal: t.signal }).getReader()
    await reader.read()
    c.clock.time += 1000
    const progress = reader.read()
    c.event(response, chunk({ role: 'assistant', reasoning: 'private unfinished reasoning' }))
    await progress
    response.destroy()
    await reader.cancel()
  }
  assert.equal((await running).status, 'failed')
  assert.equal(c.requests.length, 4)
  assert.equal(c.control.view(c.id).calls.length, 1)
  assert.equal(c.control.view(c.id).calls[0]!.attempts!.length, 3)
  assert.ok(c.control.view(c.id).calls.every(call => call.outcome?.status === 'failed'))
})

test('EOF and content after terminal evidence cannot become a successful generation', { timeout: 5000 }, async t => {
  for (const mode of ['eof', 'after-stop', 'invalid-choice']) {
    await t.test(mode, async t => {
      const c = await fixture(t)
      const { response } = await c.request()
      c.event(response, chunk({ role: 'assistant', content: 'Partial' }))
      if (mode === 'after-stop') {
        c.event(response, chunk({}, 'stop'))
        c.event(response, chunk({ content: 'late' }))
      }
      if (mode === 'invalid-choice') c.event(response, { ...chunk({}), choices: [{ index: 1, delta: { content: 'other' }, finish_reason: 'stop' }] })
      c.end(response)
      const outcome = await c.control.run(c.id)
      assert.equal(outcome.status, 'unknown')
      assert.equal(c.requests.length, 1)
    })
  }
})

test('stream catalog pins port limits, separates interaction requirements and rejects unsupported combinations', () => {
  const data = structuredClone(describeModels(source)) as { models: ModelDescriptor[]; preference: string[] }
  const descriptor = data.models.find(d => d.connection === 'openrouter-haiku-stream') as GenerationDescriptor
  const catalog = models(source, { openrouter: 'fixture-key' }, async () => { throw new Error('No IO during selection') })
  assert.deepEqual(catalog.bindings.find(b => b.id === descriptor.connection)!.port, descriptor.port)
  assert.equal(catalog.resolve(selection, needs).descriptor.interaction, 'stream')
  assert.equal(catalog.resolve({ provider: descriptor.provider, id: descriptor.id }, needs).descriptor.interaction, 'request')
  for (const changed of [ { ...descriptor, port: undefined }, { ...descriptor, port: { ...descriptor.port, input: true } },
    { ...descriptor, interaction: 'duplex' }, { ...descriptor, interaction: 'request' } ]) {
    assert.throws(() => models(describedProviders({ ...data, models: data.models.map(d => d.connection === descriptor.connection ? changed as ModelDescriptor : d) }), {}, fetch))
  }
})

test('a buffered publication failure aborts the provider instead of losing an asynchronous error', { timeout: 5000 }, async t => {
  const data = structuredClone(describeModels(source)) as { models: ModelDescriptor[]; preference: string[] }
  data.models = data.models.map(d => d.operation === 'generation' && d.port
    ? { ...d, port: { ...d.port, limits: { ...d.port.limits, messages: 1 } } } : d)
  const c = await fixture(t, [], describedProviders(data))
  const { response } = await c.request()
  const closed = new Promise<void>(resolve => response.on('close', resolve))
  const reader = c.reader()
  await reader.read()
  const first = reader.read()
  c.event(response, chunk({ role: 'assistant', content: 'First' }))
  await first
  c.event(response, chunk({ content: ' buffered' }))
  assert.equal((await c.control.run(c.id)).status, 'unknown')
  await closed
  assert.equal((await c.control.read(c.callId)).records.length, 1)
  assert.equal(c.requests.length, 1)
})

test('stream completion distinguishes schema validation, truncation and refusal from successful text', { timeout: 5000 }, async t => {
  for (const scenario of [
    { text: '{"result":7}', finish: 'stop', status: 'completed', content: 7 },
    { text: '{"result":"wrong"}', finish: 'stop', status: 'failed' },
    { text: '{"result":', finish: 'length', status: 'failed' },
    { text: '', finish: 'content_filter', status: 'failed' },
  ]) await t.test(scenario.finish + scenario.text, async t => {
    const c = await fixture(t, [], source, { type: 'integer' })
    const running = c.control.run(c.id)
    const attempts = scenario.status === 'failed' && scenario.finish !== 'content_filter' ? 3 : 1
    for (let attempt = 0; attempt < attempts; attempt++) {
      const {body, response} = await c.request()
      if (attempt) assert.match(JSON.stringify(body.messages), /guidance/)
      c.event(response, chunk({ role: 'assistant', content: scenario.text }, scenario.finish))
      c.end(response)
    }
    const outcome = await running
    assert.equal(outcome.status, scenario.status)
    if ('content' in scenario) assert.equal(outcome.content, scenario.content)
    if (scenario.finish !== 'stop') {
      const recorded = readGeneration((await c.control.details(c.id)).calls[0]!.outcome!.content)
      assert.equal((recorded.metadata as { finish_reason: string }).finish_reason, scenario.finish)
      if (scenario.finish === 'length') assert.equal(recorded.status, 'incomplete')
      if (scenario.finish === 'content_filter') assert.equal(recorded.status, 'refused')
    }
  })
})

test('output exhaustion gives bounded feedback without executing a truncated write or increasing the configured allowance', {timeout: 5000}, async t => {
  let writes = 0
  const write: Binding = {id: "computer.write_text", version: '1', tool: {
    definition: {name: "computer.write_text", description: 'Write a file.', input: {type: 'object'}},
    async execute() {writes++; return {isError: false, content: {}}},
  }}
  const c = await fixture(t, [write], source, undefined, outputPort)
  const {body, response} = await c.request()
  c.event(response, chunk({role: 'assistant', content: 'Writing the stylesheet.', tool_calls: [{index: 0, id: 'partial-write', type: 'function',
    function: {name: "computer.write_text", arguments: '{"path":"style.css","content":"body {'}}]}, 'length'))
  c.end(response)
  const running = c.control.run(c.id)
  for (let attempt = 0; attempt < 2; attempt++) {
    const retry = await c.request()
    assert.equal(retry.body.max_tokens, body.max_tokens)
    assert.match(JSON.stringify(retry.body.messages), /No tool calls from the incomplete response were executed/)
    c.event(retry.response, chunk({role: 'assistant', reasoning: 'private unfinished reasoning'}, 'length'))
    c.end(retry.response)
  }
  const outcome = await running
  // Exhausted corrections end the position with its position and exact input beside the reason: a reader may continue it deliberately.
  assert.deepEqual(outcome, {status: 'failed', content: {reason: `Model reached its output token limit (${body.max_tokens}). No tool calls from the incomplete response were executed.`,
    position: 'stream-test', input: 'Hello'}})
  assert.equal(writes, 0)
  assert.equal(c.requests.length, 3, 'Two corrective attempts share the original execution allowance')
  assert.deepEqual(readGeneration((await c.control.details(c.id)).calls[0]!.outcome!.content).incomplete_details, {reason: 'max_output_tokens'})
  assert.deepEqual((await c.control.read(c.id)).records, [])
  assert.equal(readGeneration((await c.control.details(c.id)).calls[0]!.outcome!.content).text, 'Writing the stylesheet.')
})

// A live build's 21,000-token response was refused as exceeding the stream's
// byte allowance at 83,921 characters of output: the count included transport
// framing, which a route sending one token per frame multiplied a hundredfold.
// The allowance bounds the model's output, in either reasoning representation.
test('the stream byte allowance counts model output, not transport framing', () => {
  const frame = (delta: Json) => ({id: 'gen-1', provider: 'Fireworks', model: 'deepseek/deepseek-v4.1-flash', object: 'chat.completion.chunk',
    created: 1791034391, choices: [{index: 0, delta, finish_reason: null, logprobs: null}], usage: null}) as Record<string, Json>
  assert.equal(payloadBytes(frame({role: 'assistant'})), 0)
  assert.equal(payloadBytes(frame({content: 'héllo'})), 6)
  assert.equal(payloadBytes(frame({reasoning: 'think', reasoning_details: [{type: 'reasoning.text', text: 'think', index: 0}]})), 10)
  assert.equal(payloadBytes(frame({tool_calls: [{index: 0, function: {arguments: '{"n":1}'}}], refusal: 'no'})), 9)
  assert.ok(Buffer.byteLength(JSON.stringify(frame({content: 'a'}))) > 100, 'The framing a single token travels in')
})
