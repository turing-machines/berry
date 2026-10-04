import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import { setup, limits, TestClock, modelRequest } from './helpers.ts'
import { setTimeout } from 'node:timers/promises'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { apiError, readRetry, waitForRetry } from '../adapters/models/retry.ts'
import { modelRetry } from '../native/retry.ts'
import type { Binding } from '../machine/control/step.ts'
import { nativeClassification as classification } from './fixtures/classification.ts'

async function fixture(t: TestContext, send: typeof fetch, provider = 'openrouter', streaming = false) {
  const catalog = models(catalogSource, { [provider]: 'fixture-key' }, send,
    [provider === 'openrouter' ? `openrouter-deepseek-v4.1-flash${streaming ? '-stream' : ''}` : 'anthropic-haiku'])
  const model = streaming ? 'select: {operation: generation, interaction: stream}' : `provider: ${provider}\n  id: ${provider === 'openrouter' ? 'deepseek/deepseek-v4.1-flash' : 'claude-haiku-4-5-20251001'}`
  const definition = parseRoutine(`---\nname: retry-witness\ndescription: Retry witness\nmodel:\n  ${model}\n---\nComplete the task.`)
  const [routine] = composeRoutines([definition], catalog, [], catalog.bindings.map(binding => binding.id)).routines
  const bindings = [...catalog.bindings, routine!.binding]
  const c = await setup(bindings)
  t.after(() => c.control.close())
  const start = (calls = 20) => c.control.start('retry-witness', 'input', routine!.permissions, { ...limits, calls })
  return { ...c, bindings, start }
}

async function until(check: () => boolean) {
  for (let index = 0; index < 300; index++) { if (check()) return; await setTimeout(10) }
  throw new Error('Retry witness did not reach its boundary')
}

const catalogSource = [new OpenRouterComponent(), new AnthropicComponent()]

test('retryable model HTTP failures admit separate bounded attempts without repeating a completed tool', async t => {
  const requests: unknown[] = []
  let effects = 0
  const clock = new TestClock()
  const catalog = models(catalogSource, { openrouter: 'fixture-key' }, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    clock.time += 100
    if ([1, 3, 4, 5, 6].includes(requests.length)) return Response.json({ error: { message: 'fixture-key' } },
      { status: 429, headers: { 'retry-after': '0' } })
    return Response.json({ choices: [{ finish_reason: requests.length === 2 ? 'tool_calls' : 'stop', message: requests.length === 2
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'effect', type: 'function', function: { name: 'effect', arguments: '{}' } }] }
      : { role: 'assistant', content: 'done' } }] })
  })
  const effect: Binding = { id: 'effect', version: '1', tool: { definition: { name: 'effect', description: 'Count one effect', input: { type: 'object' } },
    async execute() { effects++; return { isError: false, content: 'recorded' } } } }
  const definition = parseRoutine('---\nname: retry-witness\ndescription: Retry witness\nmodel:\n  provider: openrouter\n  id: deepseek/deepseek-v4.1-flash\ntools: [effect]\n---\nComplete the task.')
  const [routine] = composeRoutines([definition], catalog, [effect], ['openrouter-deepseek-v4.1-flash', 'effect']).routines
  const { control } = await setup([...catalog.bindings, effect, routine!.binding], undefined, clock)
  t.after(() => control.close())
  const id = await control.start('retry-witness', 'input', routine!.permissions, limits)
  assert.deepEqual(await control.run(id), { status: 'completed', content: 'done' })
  assert.equal(effects, 1)
  assert.equal(requests.length, 7)
  assert.deepEqual(requests[0], requests[1])
  for (const request of requests.slice(3)) assert.deepEqual(requests[2], request)
  const messages = (request: unknown) => (request as { messages: { content: unknown }[] }).messages
  assert.match(String(messages(requests[0]).at(-1)?.content), /"calls":20,"steps":20,"time_ms":9000/)
  assert.match(String(messages(requests[2]).at(-1)?.content), /"calls":17,"steps":17,"time_ms":8800/)
  assert.ok(JSON.stringify(requests[2]).includes('Execution budget'), 'the model receives a fresh budget after tools')
  assert.match(String(messages(requests[0]).at(-1)?.content), /"at":1000/)
  assert.match(String(messages(requests[2]).at(-1)?.content), /"at":1200/)
  assert.match(String(messages(requests[2]).at(-1)?.content), /"previous_cycle_ms":200/)
  const calls = control.view(id).calls
  assert.equal(calls.length, 8)
  assert.ok(calls.every(call => call.dispatched))
  assert.deepEqual(calls.map(call => call.outcome!.status), ['failed', 'completed', 'completed', 'failed', 'failed', 'failed', 'failed', 'completed'])
  assert.equal(JSON.stringify(calls).includes('fixture-key'), false)
})

test('permanent failures stop once; rate limits and transport failures have bounded retries under both providers', async t => {
  for (const provider of ['openrouter', 'anthropic']) for (const status of [400, 401, 402, 403, 429, 500, 503]) {
    let requests = 0
    const f = await fixture(t, async () => { requests++; return Response.json({ error: { message: 'fixture-key' } },
      { status, headers: { 'retry-after': '0' } }) }, provider)
    const id = await f.start()
    const result = await f.control.run(id)
    assert.equal(result.status, 'failed')
    assert.equal(requests, status === 429 ? 6 : status >= 500 ? 4 : 1)
    assert.equal(f.control.view(id).calls.length, requests)
    assert.equal(JSON.stringify(result).includes('fixture-key'), false)
  }
})

test('Retry-After, cancellation, deadline, call allowance and restart cannot send an unadmitted retry', {timeout: 8000}, async t => {
  for (const stop of ['cancel', 'deadline', 'calls', 'restart']) {
    let requests = 0
    const f = await fixture(t, async () => { requests++; return Response.json({ error: { message: 'limited' } },
      { status: 429, headers: { 'retry-after': '60' } }) })
    const id = await f.start(stop === 'calls' ? 1 : 20)
    const running = f.control.run(id)
    if (stop !== 'calls') {
      await until(() => f.control.view(id).calls.length === 2 && f.control.view(id).calls[1]!.dispatched)
      assert.equal(requests, 1, 'the second accepted call waits before sending')
      const records = stop === 'restart' ? await Array.fromAsync(f.store.read()) : undefined
      if (stop === 'deadline') { f.clock.time = limits.deadline; await f.control.pump() }
      else await f.control.cancel(id)
      if (records) {
        await running
        await f.control.close()
        const restored = await setup(f.bindings, new MemoryStore(records))
        t.after(() => restored.control.close())
        const recovering = restored.control.run(id)
        await until(() => restored.control.view(id).calls.length === 3 && restored.control.view(id).calls[2]!.dispatched)
        assert.equal(requests, 1, 'Restart must not bypass the accepted provider wait')
        assert.equal(restored.control.view(id).calls[1]!.recoveries, 1)
        const args = await modelRequest(restored.control, restored.control.view(id).calls[2]!.args!) as {retry: {delay_ms: number}}
        assert.equal(args.retry.delay_ms, 60000)
        await restored.control.cancel(id)
        assert.equal((await recovering).status, 'cancelled')
      }
    }
    assert.notEqual((await running).status, 'completed')
    assert.equal(requests, 1)
  }
})

test('retry delays validate headers, use exponential backoff and stop before sending on abort', async () => {
  const now = Date.parse('2026-09-27T00:00:00Z')
  const failure = (header?: string) => apiError('Fixture', 429, new Headers(header === undefined ? {} : { 'retry-after': header }), now)
  assert.equal(failure('2').error.retry_after_ms, 2000)
  assert.equal(failure('Sun, 27 Sep 2026 00:00:03 GMT').error.retry_after_ms, 3000)
  assert.equal(failure('Sun, 27 Sep 2026 00:00:00 GMT').error.retry_after_ms, 0)
  assert.equal(failure('invalid').error.retry_after_ms, null)
  assert.equal(failure('999999999').error.retryable, false, 'an unrepresentable wait must not retry early')
  const received = { id: 'observed-failure', outcome: { status: 'failed' as const, content: failure() } }
  const first = modelRetry(received)!, second = modelRetry(received, first)!, third = modelRetry(received, second)!
  assert.ok(first.delay_ms >= 15000 && first.delay_ms <= 15500)
  assert.equal(second.delay_ms - first.delay_ms, 15000)
  assert.equal(third.delay_ms - second.delay_ms, 30000)
  const fourth = modelRetry(received, third)!, fifth = modelRetry(received, fourth)!
  assert.equal(fourth.delay_ms, third.delay_ms)
  assert.equal(fifth.delay_ms, third.delay_ms)
  assert.equal(modelRetry(received, fifth), undefined)
  assert.deepEqual(modelRetry(received), first, 'replay keeps the same delay')
  const explicit = {...received, outcome: {...received.outcome, content: failure('90')}}
  assert.equal(modelRetry(explicit)!.delay_ms, 90000, 'the fallback cap cannot shorten Retry-After')
  const transport = {...received, outcome: {...received.outcome, content: apiError('Fixture', 503)}}
  const one = modelRetry(transport)!, two = modelRetry(transport, one)!, three = modelRetry(transport, two)!
  assert.ok(one.delay_ms >= 1000 && one.delay_ms <= 1500)
  assert.equal(two.delay_ms - one.delay_ms, 1000)
  assert.equal(three.delay_ms - two.delay_ms, 2000)
  assert.equal(modelRetry(transport, three), undefined)
  assert.equal(modelRetry(transport, fifth), undefined, 'changing error status cannot reset the allowance')
  // No HTTP response at all: the same three attempts wait 5, 10 and 20 seconds.
  const connection = {...received, outcome: {...received.outcome, content: apiError('Fixture', undefined)}}
  const lost = modelRetry(connection)!, again = modelRetry(connection, lost)!, last = modelRetry(connection, again)!
  assert.ok(lost.delay_ms >= 5000 && lost.delay_ms <= 5500)
  assert.equal(again.delay_ms - lost.delay_ms, 5000)
  assert.equal(last.delay_ms - again.delay_ms, 10000)
  assert.equal(modelRetry(connection, last), undefined, 'a lost connection keeps the same attempt allowance')
  assert.equal(modelRetry({ ...received, outcome: { ...received.outcome, status: 'unknown' } }), undefined)
  const interrupted = {id: 'interrupted', outcome: {status: 'failed' as const,
    content: {error: {type: 'interrupted_inference', message: 'Lost owner'}}}}
  const recovered = modelRetry(interrupted)!
  assert.deepEqual(readRetry(recovered), {attempt: 0, delay_ms: 0})
  assert.deepEqual(modelRetry(received, recovered), first, 'Recovery cannot spend the provider failure allowance')
  assert.deepEqual(modelRetry(interrupted, fifth), fifth, 'Recovery cannot reset the provider failure allowance')
  for (const bad of [{ attempt: -1, delay_ms: 1 }, { attempt: 1, delay_ms: -1 }, { attempt: 1, delay_ms: 1, extra: true }]) assert.throws(() => readRetry(bad))
  const abort = new AbortController(); abort.abort()
  await assert.rejects(waitForRetry(first, { now: () => now, wait: async () => { throw new Error('must not wait') } }, abort.signal), /abort/i)
})

test('an interrupted stream keeps accepted text and cannot restart inference', async t => {
  let requests = 0
  const f = await fixture(t, async () => {
    requests++
    if (requests === 1) return Response.json({ error: { message: 'limited' } }, { status: 429, headers: { 'retry-after': '0' } })
    const chunk = { id: 'partial', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Already visible.' }, finish_reason: null }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: {"error":{"code":429,"message":"limited mid-stream"}}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  }, 'openrouter', true)
  const id = await f.start()
  assert.equal((await f.control.run(id)).status, 'unknown')
  assert.equal(requests, 2)
  const second = f.control.view(id).calls[1]!
  const records = (await f.control.read(second.id)).records
  assert.equal(records.filter(record => record.kind === 'message').length, 1)
  assert.equal(records.filter(record => record.kind === 'progress').length, 2)
})

test('classification uses the same retry admission without sending retry metadata to the provider', async t => {
  const requests: unknown[] = []
  const catalog = models(catalogSource, { openrouter: 'fixture-key' }, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return requests.length === 1 ? Response.json({ error: 'fixture-key' }, { status: 503, headers: { 'retry-after': '0' } })
      : Response.json(classification)
  })
  const definition = parseRoutine(readFileSync(new URL('../bundles/classify/classify.md', import.meta.url), 'utf8'))
  const [routine] = composeRoutines([definition], catalog, [], ['openrouter-jev']).routines
  const { control } = await setup([...catalog.bindings, routine!.binding])
  t.after(() => control.close())
  const id = await control.start(routine!.binding.id, 'input', routine!.permissions, limits)
  assert.equal((await control.run(id)).status, 'completed')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(Object.hasOwn(requests[1] as object, 'retry'), false)
  assert.deepEqual(control.view(id).calls.map(call => call.outcome!.status), ['failed', 'completed'])
})

test('connection failures retry inference once under each provider without recording the raw exception', async t => {
  for (const provider of ['openrouter', 'anthropic']) {
    let requests = 0
    const f = await fixture(t, async () => {
      if (++requests === 1) throw new Error('fixture-key connection failure')
      return Response.json(provider === 'anthropic' ? { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' }
        : { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] })
    }, provider)
    const id = await f.start()
    assert.deepEqual(await f.control.run(id), { status: 'completed', content: 'done' })
    assert.equal(requests, 2)
    assert.equal(JSON.stringify(f.control.view(id).calls).includes('fixture-key'), false)
  }
})
