import {test} from 'node:test'
import assert from 'node:assert/strict'
import {activityUsage, activityWait, cloudRefusal} from '../clients/app/src/activity.ts'
import {tokenUsage} from '../machine/models/usage.ts'
import {Machine} from '../machine/machine.ts'
import {setup, limits} from './helpers.ts'
import {streamCompletion} from '../components/openrouter/stream.ts'
import {plainDialect} from '../adapters/models/dialect.ts'
import {waitForRetry} from '../adapters/models/retry.ts'
import {StreamTimeout} from '../components/openrouter/timeout.ts'
import type {Json} from '../machine/memory/value.ts'

test('Activity projects durable live estimates and replaces them with exact usage without leaking inference', async t => {
  let advance!: () => void
  const barrier = () => new Promise<void>(resolve => {advance = resolve})
  const stream = {controller: new AbortController(), async *[Symbol.asyncIterator]() {
    const chunk = (delta: Json, finish_reason: string | null = null) => ({choices: [{index: 0, delta, finish_reason}]})
    await barrier()
    c.clock.time += 1100
    yield chunk({role: 'assistant', reasoning: 'private thought', reasoning_details: [{index: 0, type: 'reasoning.text', text: 'private thought'}]})
    await barrier()
    c.clock.time += 1100
    yield chunk({reasoning: ' more thought'})
    await barrier()
    yield chunk({content: 'OK'}, 'stop')
  }}
  const c = await setup([
    {id: 'main', version: '1', definition: {name: 'main', description: 'Observe'}, step: ({state, results}) => state === null
      ? {state: true, consume: [], calls: [{target: 'generate', args: {}}]}
      : {state, consume: results.map(r => r.id), calls: [], result: {status: 'completed', content: 'done'}}},
    {id: 'generate', version: '1', port: {input: false, output: true, limits: {bytes: 8192, messages: 30, pending: 1}},
      tool: {definition: {name: 'generate', description: 'Generate', input: {type: 'object'}, output: {type: 'object'}}, execute: async (_args, call) => {
        await waitForRetry({attempt: 1, delay_ms: 15000}, {now: () => c.clock.now(), wait: barrier}, call.signal, call.port)
        await streamCompletion(stream, {...call, port: call.port!}, c.clock, 8192, plainDialect.text(),
          new StreamTimeout({first_data_ms: 30000, idle_ms: 30000}, c.clock, call.signal))
        return {isError: false, content: {continuation: 'private transport', usage: {prompt_tokens: 1200, completion_tokens: 17, completion_tokens_details: {reasoning_tokens: 15}}}}
      }}},
  ])
  const machine = new Machine(c.control)
  t.after(() => machine.close())
  const id = await machine.start('main', undefined, ['generate'], limits)
  const running = machine.run(id)
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {if (await check()) return; await new Promise(r => setTimeout(r, 5))}
    assert.fail('Progress did not arrive')
  }
  await until(async () => !!advance)
  const waiting = (await machine.observe(id, {signal: t.signal})).calls[0]!
  assert.equal(activityWait(waiting, c.clock.now()), 'Retry 1 · waiting 15s before sending')
  assert.equal(activityWait(waiting, c.clock.now() + 15000), 'Retry 1 · waiting for request to resume')
  assert.equal(activityUsage(waiting, c.clock.now()), undefined, 'waiting cannot invent received tokens')
  const resume = advance; resume()
  await until(async () => advance !== resume)
  assert.equal(activityWait((await machine.observe(id, {signal: t.signal})).calls[0]!, c.clock.now()), undefined)
  advance()
  await until(async () => ((await machine.observe(id, {signal: t.signal})).calls[0]?.progress?.content as any)?.type === 'usage')
  let call = (await machine.observe(id, {signal: t.signal})).calls[0]!
  assert.equal((call.progress!.content as any).received_chars, 15, 'Mirrored reasoning is not counted twice')
  assert.match(activityUsage(call, c.clock.now())!.tokens, /Output ≈4 tokens/)
  assert.equal(JSON.stringify(call).includes('private thought'), false)
  advance()
  await until(async () => ((await machine.observe(id, {signal: t.signal})).calls[0]?.progress?.content as any)?.received_chars > 15)
  call = (await machine.observe(id, {signal: t.signal})).calls[0]!
  assert.match(activityUsage(call, c.clock.now())!.tokens, /Output ≈7 tokens/)
  advance(); await running
  call = (await machine.observe(id, {signal: t.signal})).calls[0]!
  assert.equal(activityUsage(call, c.clock.now())!.tokens, 'Input 1,200 · Output 17 tokens · Reasoning 15')
  assert.equal(JSON.stringify(call).includes('private transport'), false)
  assert.equal(call.outcome, undefined)
  assert.deepEqual(await machine.observe(id, {signal: t.signal}), await machine.observe(id, {signal: t.signal}), 'Reopening Activity reads the same recorded counters')
})

test('usage keeps unknown separate from zero and includes cached input exactly once', () => {
  assert.equal(tokenUsage(null), undefined)
  assert.deepEqual(tokenUsage({prompt_tokens: 100, completion_tokens: 0, prompt_tokens_details: {cached_tokens: 80}}),
    {input_tokens: 100, output_tokens: 0, reasoning_tokens: null})
  assert.deepEqual(tokenUsage({input_tokens: 10, cache_creation_input_tokens: 30, cache_read_input_tokens: 60, output_tokens: 5}),
    {input_tokens: 100, output_tokens: 5, reasoning_tokens: null})
  assert.deepEqual(tokenUsage({input_tokens: -1, output_tokens: null}), {input_tokens: null, output_tokens: null, reasoning_tokens: null})
  assert.equal(tokenUsage({input_tokens: 10, cache_read_input_tokens: null})!.input_tokens, null)
  assert.equal(tokenUsage({completion_tokens: null, output_tokens: 5})!.output_tokens, null)
})

test('a conversation shows Cloud\'s own refusal and nothing else as its reason', () => {
  const message = 'Not enough credits for this use; buy credits or wait for the plan to renew. Nothing was reserved'
  assert.equal(cloudRefusal({error: {type: 'cloud_refusal', code: 'capacity', message}}), message)
  for (const content of [null, 'text', {error: 'text'}, {error: {type: 'tool_exception', message}}, {error: {type: 'cloud_refusal', message: ''}}, {error: {type: 'cloud_refusal'}}])
    assert.equal(cloudRefusal(content), undefined)
})

