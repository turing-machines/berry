import {offeredTools} from './fixtures/model-calls.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Json } from '../machine/memory/value.ts'
import { setup, limits, tool, flush, FaultStore, modelState } from './helpers.ts'

const port = 'port: {input: true, output: true, limits: {messages: 32, bytes: 16384, pending: 4}}\n'
const source = (extra = '', conversation = true) => `---\nname: main\ndescription: Conversation witness\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\ntools: [echo]\n${conversation ? 'conversation: true\n' : ''}${port}${extra}---\nAssist the user.\n`
const reply = (text: string, call = false) => ({ choices: [{ finish_reason: call ? 'tool_calls' : 'stop', message: {
  role: 'assistant', content: text, ...(call ? { tool_calls: [{ id: 'echo-call', type: 'function', function: { name: 'echo', arguments: '{}' } }] } : {}),
} }], usage: { prompt_tokens: 30, completion_tokens: 5 } })

function fixture(responses: Json[], extra = '', holdSecond = false) {
  const requests: any[] = []
  let effects = 0
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: 'fixture' }, async (_url, init) => {
    requests.push(JSON.parse(init!.body as string))
    const response = responses[requests.length - 1]
    assert.ok(response, 'Unexpected model request')
    return Response.json(response)
  }, ['openrouter-haiku'])
  const echo = tool(async (_args, call) => {
    // A held second call stays in flight until cancellation aborts it.
    if (++effects === 2 && holdSecond) await new Promise((_resolve, reject) =>
      call.signal.addEventListener('abort', () => reject(new Error('Aborted by cancellation')), { once: true }))
    return { isError: false, content: 'Tool evidence' }
  })
  const definitions = [parseRoutine(source(extra))]
  if (extra.includes('summary:')) definitions.push(parseRoutine('---\nname: compaction\ndescription: Summarize\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\n---\nSummarize only.\n'))
  const routines = composeRoutines(definitions, catalog, [echo], ['openrouter-haiku', 'echo', ...definitions.slice(1).map(source => source.definition.name)]).routines
  const main = routines.find(routine => routine.binding.id === 'main')!
  return { main, catalog, echo, bindings: [...catalog.bindings, echo, ...routines.map(routine => routine.binding)], requests, effects: () => effects }
}

async function until(control: Awaited<ReturnType<typeof setup>>['control'], condition: () => boolean | Promise<boolean>) {
  for (let pass = 0; pass < 100; pass++) {
    if (await condition()) return
    await control.pump()
    await flush()
  }
  throw new Error('Conversation witness did not reach its boundary')
}
async function answers(control: Awaited<ReturnType<typeof setup>>['control'], id: string) {
  return (await control.read(id)).records.filter(record => record.direction === 'output' && typeof record.content === 'object'
    && record.content !== null && 'type' in record.content && record.content.type === 'response.completed')
}

test('explicit conversation continuation observes fresh limits while retaining the original exchange', async () => {
  const f = fixture([reply('First answer'), reply('Second answer')])
  const { control, clock } = await setup(f.bindings)
  try {
    const first = await control.start('main', 'Original request', f.main.permissions, limits)
    await until(control, () => control.view(first).waitingInput)
    const original = f.requests[0].messages.at(-1)
    await control.cancel(first)
    clock.time = 2000
    const next = await control.resume(first, { calls: 3, steps: 8, concurrency: 1, deadline: 12000 })
    await control.send(next, { id: 'followup', content: 'Continue' })
    await until(control, () => f.requests.length === 2 && control.view(next).waitingInput)
    assert.equal(control.view(first).outcome?.status, 'cancelled')
    assert.deepEqual(f.requests[1].messages[1], original)
    assert.match(f.requests[1].messages.at(-1).content, /^Allowance: 3 calls remain/)
  } finally { await control.close() }
})

test('conversation frontmatter requires explicit generation IO; omitted policy preserves finite routines', async () => {
  for (const invalid of [source().replace('conversation: true', 'conversation: false'), source().replace(port, ''),
    source().replace('output: true', 'output: false'), source().replace('input: true', 'input: false')]) {
    assert.throws(() => parseRoutine(invalid), /Conversation/)
  }
  const finite = parseRoutine(source('', false))
  assert.ok('model' in finite)
  assert.equal(finite.conversation, undefined)
  const conversation = parseRoutine(source())
  assert.ok('model' in conversation)
  assert.equal(conversation.conversation, true)
})

test('idle conversations retain context across text, media, a Tool call and another complete answer', async () => {
  const f = fixture([reply('First answer'), reply('Checking evidence', true), reply('Second answer')])
  const { control, history } = await setup(f.bindings)
  const id = await control.start('main', undefined, f.main.permissions, limits)
  try {
    await control.pump()
    await until(control, () => control.view(id).waitingInput)
    const waiting = control.revision
    for (let i = 0; i < 4; i++) await control.pump()
    assert.equal(control.revision, waiting)
    assert.equal(f.requests.length, 0)
    assert.equal(control.view(id).waitingInput, true)
    const first = { id: 'first', content: 'Remember blue.' }
    await control.send(id, first)
    await until(control, async () => (await answers(control, id)).length === 1)
    assert.equal(control.view(id).outcome, null)
    assert.equal(control.view(id).waitingInput, true)
    const revision = control.revision
    assert.equal(await control.send(id, first), 1)
    await control.pump()
    assert.equal(control.revision, revision)
    const media = { parts: [{ text: 'Use the picture and inspect the evidence.' }, { mediaType: 'image/png', raw: 'YWJj' }] }
    await control.send(id, { id: 'second', content: media })
    await until(control, async () => (await answers(control, id)).length === 2)
    assert.equal(f.effects(), 1)
    assert.equal(f.requests.length, 3)
    assert.equal(f.requests[1].messages.some((message: any) => message.role === 'assistant' && message.content === 'First answer'), true)
    assert.equal(f.requests[1].messages.at(-1).content[1].image_url.url, 'data:image/png;base64,YWJj')
    assert.equal(f.requests[2].messages.at(-1).content, 'Tool evidence')
    assert.deepEqual(control.view(id).limits, limits)
    const completion = (await answers(control, id)).at(-1)!
    assert.equal(((await control.details(id)).calls[1]!.outcome!.content as any).text, 'Checking evidence', 'Decision prose stays at its original inference')
    assert.equal((await answers(control, id)).some(record => (record.content as any).response.content === 'Checking evidence'), false)
    assert.deepEqual(completion.content, { type: 'response.completed', response: { id: control.view(id).calls.at(-1)!.id, content: 'Second answer' } })
    const committed = history.commits.find(commit => commit.events.some((event: any) => event.type === 'port.message' && event.message.id === completion.id))!
    const step = committed.events.find((event: any) => event.type === 'execution.stepped') as any
    assert.equal(step.wait, true)
    assert.equal(step.consume.length, 1)
    assert.deepEqual(step.calls, [])
  } finally { await control.close() }
})

test('answer publication and waiting survive failed append and lost acknowledgement without another inference', async () => {
  for (const after of [false, true]) {
    const f = fixture([reply('Accepted answer'), reply('Follow-up answer')])
    const store = new FaultStore(), first = await setup(f.bindings, store)
    const id = await first.control.start('main', 'First question', f.main.permissions, limits)
    await until(first.control, () => first.control.view(id).calls[0]?.outcome?.status === 'completed')
    store.failAt = first.control.revision
    store.after = after
    await assert.rejects(() => until(first.control, () => first.control.view(id).waitingInput), /Injected/)
    await first.control.close()
    const restored = await setup(f.bindings, new MemoryStore((await Array.fromAsync(store.read()))))
    try {
      await until(restored.control, () => restored.control.view(id).waitingInput)
      assert.equal((await answers(restored.control, id)).length, 1)
      assert.equal(f.requests.length, 1)
      const revision = restored.control.revision
      await restored.control.pump()
      assert.equal(restored.control.revision, revision)
      await restored.control.send(id, { id: 'follow-up', content: 'Continue' })
      const records = await Array.fromAsync(restored.store.read())
      await restored.control.close()
      const next = await setup(f.bindings, new MemoryStore(records))
      try {
        await next.control.send(id, { id: 'follow-up', content: 'Continue' })
        await until(next.control, async () => (await answers(next.control, id)).length === 2)
        assert.equal(f.requests.length, 2)
        assert.equal((await next.control.read(id)).records.filter(record => record.direction === 'input').length, 1)
      } finally { await next.control.close() }
    } finally { await restored.control.close() }
  }
})

test('idle conversations remain bounded by deadline, cancellation and shared call allowance', async () => {
  for (const mode of ['deadline', 'cancel', 'budget']) {
    const f = fixture([reply('One answer')])
    const { control, clock } = await setup(f.bindings)
    const id = await control.start('main', 'First question', f.main.permissions, { ...limits, calls: 1 })
    try {
      await until(control, () => control.view(id).waitingInput)
      if (mode === 'deadline') clock.time = limits.deadline
      else if (mode === 'cancel') await control.cancel(id)
      else await control.send(id, { id: 'next', content: 'Second question' })
      await until(control, () => control.view(id).outcome !== null)
      assert.equal(control.view(id).outcome?.status, mode === 'budget' ? 'failed' : mode === 'cancel' ? 'cancelled' : 'deadline')
      assert.equal(f.requests.length, 1)
      await assert.rejects(async () => await control.send(id, { id: 'late', content: 'Resume' }))
      const next = await control.resume(id, { ...limits, deadline: clock.now() + 10_000 })
      await control.pump()
      assert.equal(control.view(next).waitingInput, true)
      assert.equal(control.view(next).previousExecutionId, id)
      assert.equal(control.view(id).limits.calls, 1)
      assert.equal(f.requests.length, 1)
    } finally { await control.close() }
  }
})

test('answer schemas and output bounds fail before publishing a complete answer', async () => {
  for (const extra of ['output: {type: integer}\n', '']) {
    const f = fixture(Array.from({length: extra ? 3 : 1}, () => reply('invalid integer')), extra)
    const bindings = extra ? f.bindings : f.bindings.map(binding => binding.id === 'main'
      ? { ...binding, port: { ...binding.port!, limits: { ...binding.port!.limits, bytes: 1 } } } : binding)
    const { control } = await setup(bindings)
    const id = await control.start('main', 'Question', f.main.permissions, limits)
    try {
      assert.equal((await control.run(id)).status, 'failed')
      assert.deepEqual((await answers(control, id)), [])
    } finally { await control.close() }
  }
})

test('compaction between conversation answers waits for new input and consumes it after the summary', async () => {
  const f = fixture([reply('First answer'), reply('Summary of the first exchange'), reply('Second answer')],
    'compaction: {max_tokens: 1, keep_turns: 0, summary: compaction}\n')
  const { control } = await setup(f.bindings)
  const id = await control.start('main', undefined, f.main.permissions, limits)
  try {
    await control.send(id, { id: 'first', content: 'Remember the first detail' })
    await until(control, async () => (await answers(control, id)).length === 1)
    await control.pump()
    assert.equal(f.requests.length, 1)
    await control.send(id, { id: 'second', content: 'Use the second detail' })
    await until(control, async () => (await answers(control, id)).length === 2)
    assert.equal(f.requests.length, 3)
    assert.match(f.requests[1].messages[0].content, /Summarize/)
    assert.ok(JSON.stringify(f.requests[1]).includes('Remember the first detail'))
    assert.ok(!JSON.stringify(f.requests[1]).includes('Use the second detail'))
    assert.equal(f.requests[2].messages.at(-1).content, 'Use the second detail')
    assert.ok(JSON.stringify(f.requests[2]).includes('Summary of the first exchange'))
  } finally { await control.close() }
})

test('queued follow-up preserves the earlier answer and publishes the later answer separately', async () => {
  const f = fixture([reply('Earlier draft'), reply('Answer after correction')])
  const { control } = await setup(f.bindings)
  const id = await control.start('main', 'Question', f.main.permissions, limits)
  try {
    await until(control, () => control.view(id).calls[0]?.outcome?.status === 'completed')
    await control.send(id, { id: 'correction', content: 'Use the revised requirement' })
    await until(control, () => control.view(id).waitingInput)
    const completed = (await answers(control, id))
    assert.deepEqual(completed.map(record => (record.content as any).response.content), ['Earlier draft', 'Answer after correction'])
    assert.ok(f.requests[1].messages.some((message: any) => message.role === 'assistant' && message.content === 'Earlier draft'))
    assert.equal(f.requests[1].messages.at(-1).content, 'Use the revised requirement')
    assert.equal(f.requests.length, 2)
  } finally { await control.close() }
})

test('conversation completion publishes a validated structured value while retaining raw model continuation', async () => {
  const f = fixture([reply('{"result":3}'), reply('{"result":4}')], 'output: {type: object, properties: {result: {type: integer}}, required: [result], additionalProperties: false}\n')
  const { control } = await setup(f.bindings)
  const id = await control.start('main', 'First question', f.main.permissions, limits)
  try {
    await until(control, async () => (await answers(control, id)).length === 1)
    assert.deepEqual(((await answers(control, id))[0]!.content as any).response.content, { result: 3 })
    await control.send(id, { id: 'next', content: 'Add one' })
    await until(control, async () => (await answers(control, id)).length === 2)
    assert.deepEqual(((await answers(control, id))[1]!.content as any).response.content, { result: 4 })
    assert.ok(f.requests[1].messages.some((message: any) => message.role === 'assistant' && message.content === '{"result":3}'))
  } finally { await control.close() }
})

test('a stopped conversation continues with retained context, one successor and no idle inference after reopening', async () => {
  const f = fixture([reply('Remembered Cedar'), reply('Still Cedar')])
  const first = await setup(f.bindings)
  const id = await first.control.start('main', undefined, f.main.permissions, limits)
  await first.control.send(id, { id: 'first', content: 'Our project is Cedar' })
  await until(first.control, async () => (await answers(first.control, id)).length === 1)
  await first.control.cancel(id)
  const next = await first.control.resume(id, limits)
  const revision = first.control.revision
  assert.equal(await first.control.resume(id, limits), next)
  assert.equal(first.control.revision, revision)
  assert.equal(first.control.view(next).previousExecutionId, id)
  assert.equal(first.control.view(next).waitingInput, true)
  assert.equal(first.control.view(id).outcome?.status, 'cancelled')
  await assert.rejects(async () => await first.control.resume(next, limits), /continuation/)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const reopened = await setup(f.bindings, new MemoryStore(records))
  try {
    await reopened.control.pump()
    assert.equal(f.requests.length, 1)
    assert.equal(await reopened.control.resume(id, limits), next)
    await reopened.control.send(next, { id: 'follow-up', content: 'What is the project name?' })
    await until(reopened.control, async () => (await answers(reopened.control, next)).length === 1)
    assert.ok(JSON.stringify(f.requests[1]).includes('Our project is Cedar'))
    assert.ok(f.requests[1].messages.some((message: any) => message.role === 'assistant' && message.content === 'Remembered Cedar'))
    assert.equal(f.requests.length, 2)
  } finally { await reopened.control.close() }
})

test('continuation preserves observed and cancelled running calls without repeating an effect', async () => {
  const proposed = reply('Inspecting evidence', true)
  const calls = proposed.choices[0]!.message.tool_calls!
  calls.push({ ...calls[0]!, id: 'running-call' })
  // Calls of one step dispatch together even on a single machine slot
  // (e5c5b3a5), so the second is still running when the conversation stops.
  const f = fixture([proposed, reply('Continued after interruption')], '', true)
  const { control } = await setup(f.bindings, undefined, undefined, 1)
  const id = await control.start('main', undefined, f.main.permissions, limits)
  await control.send(id, { id: 'inspect', content: 'Inspect twice' })
  try {
    await until(control, () => control.view(id).calls[1]?.outcome?.status === 'completed' && f.effects() === 2)
    await control.cancel(id)
    const next = await control.resume(id, limits)
    await control.pump()
    assert.equal(f.effects(), 2)
    await control.send(next, { id: 'follow-up', content: 'Report what happened without more tools' })
    await until(control, async () => (await answers(control, next)).length === 1 || !!control.view(next).outcome)
    assert.equal(control.view(next).outcome, null, JSON.stringify(control.view(next).outcome))
    const request = JSON.stringify(f.requests[1])
    assert.match(request, /Tool evidence/)
    assert.equal(control.view(id).calls[2]!.dispatched, true)
    assert.equal(control.view(id).calls[2]!.outcome!.status, 'cancelled')
    assert.match(request, /running-call/)
    assert.match(request, /cancelled/)
    assert.match(request, /External effects may remain unresolved/)
    assert.equal(f.effects(), 2)
    assert.equal(f.requests.length, 2)
  } finally { await control.close() }
})

test('explicit model replacement retains public history without replaying incompatible reasoning', async () => {
  for (const opaque of [false, true]) {
    const response = reply('Remembered Cedar')
    const f = fixture([{ ...response, choices: response.choices.map(choice => ({ ...choice,
      message: { ...choice.message, reasoning: 'Retained plain text', reasoning_details: opaque
        ? [{ type: 'reasoning.encrypted', data: 'Provider-specific state' }]
        : [{ type: 'reasoning.text', text: 'Retained plain text', format: 'unknown', index: 0 }] } })) }])
    const first = await setup(f.bindings)
    const id = await first.control.start('main', undefined, f.main.permissions, limits)
    await first.control.send(id, { id: 'first', content: 'Our project is Cedar' })
    await until(first.control, async () => (await answers(first.control, id)).length === 1)
    await first.control.cancel(id)
    const records = await Array.fromAsync(first.store.read())
    await first.control.close()
    const requests: any[] = []
    const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: 'fixture' }, async (_url, init) => {
      requests.push(JSON.parse(init!.body as string))
      return Response.json(reply('Still Cedar'))
    }, ['openrouter-deepseek-flash'])
    const updated = composeRoutines([parseRoutine(source().replace('anthropic/claude-haiku-4.5', 'deepseek/deepseek-v4-flash'))],
      catalog, [f.echo], ['openrouter-deepseek-flash', 'echo']).routines[0]!
    const second = await setup([...catalog.bindings, f.echo, updated.binding], new MemoryStore(records))
    try {
      await assert.rejects(async () => await second.control.resume(id, limits), /continuation/)
      const next = await second.control.resume(id, limits, updated.permissions)
      assert.equal(second.control.view(id).target.version, f.main.binding.version)
      assert.equal(second.control.view(next).target.version, updated.binding.version)
      await second.control.pump()
      assert.equal(requests.length, 0)
      await second.control.send(next, { id: 'next', content: 'What is our project called?' })
      await until(second.control, async () => (await answers(second.control, next)).length === 1)
      assert.equal(requests[0].model, 'deepseek/deepseek-v4-flash')
      assert.match(JSON.stringify(requests[0].messages), /Our project is Cedar/)
      assert.match(JSON.stringify(requests[0].messages), /Remembered Cedar/)
      assert.equal(JSON.stringify(requests[0]).includes('reasoning_details'), false)
      assert.equal(JSON.stringify(requests[0]).includes('Retained plain text'), false)
      assert.equal(JSON.stringify(requests[0]).includes('recorded_exchange'), false)
      assert.ok(requests[0].messages.some((message: any) => message.role === 'assistant'), 'Earlier turns replay natively')
      const retained = await modelState(second.control, second.control.view(next).state!) as any
      assert.equal(retained.context.turns[0].response.continuation.reasoning, 'Retained plain text')
      assert.equal(f.effects(), 0)
      assert.equal(requests.length, 1)
    } finally { await second.control.close() }
  }
})

test('continuation commit and retained state survive failed append and lost acknowledgement as one successor', async () => {
  for (const after of [false, true]) {
    const f = fixture([]), store = new FaultStore(), first = await setup(f.bindings, store)
    const id = await first.control.start('main', undefined, f.main.permissions, limits)
    await first.control.pump()
    await first.control.cancel(id)
    store.failAt = first.control.revision
    store.after = after
    await assert.rejects(async () => await first.control.resume(id, limits), /Injected/)
    await first.control.close()
    const reopened = await setup(f.bindings, new MemoryStore((await Array.fromAsync(store.read()))))
    try {
      const next = await reopened.control.resume(id, limits)
      assert.equal(await reopened.control.resume(id, limits), next)
      assert.equal(reopened.control.executions.filter(execution => execution.previousExecutionId === id).length, 1)
      assert.equal(reopened.control.view(next).waitingInput, true)
      await reopened.control.pump()
      assert.equal(f.requests.length, 0)
    } finally { await reopened.control.close() }
  }
})

test('an explicit composition update retains chat, grants only the new host selection and does not replay effects', async () => {
  const f = fixture([reply('Remembered Cedar'), reply('Cedar with browser access')])
  const first = await setup(f.bindings)
  const id = await first.control.start('main', undefined, f.main.permissions, limits)
  await first.control.send(id, { id: 'first', content: 'Our project is Cedar' })
  await until(first.control, async () => (await answers(first.control, id)).length === 1)
  await first.control.cancel(id)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  let browserEffects = 0
  const browser = tool(async () => { browserEffects++; return { isError: false, content: 'Page' } }, "browser.snapshot")
  const updated = composeRoutines([parseRoutine(source().replace('[echo]', "[browser.snapshot]"))], f.catalog,
    [browser], ['openrouter-haiku', "browser.snapshot"]).routines[0]!
  const bindings = [...f.catalog.bindings, browser, updated.binding]
  const second = await setup(bindings, new MemoryStore(records))
  await assert.rejects(async () => await second.control.resume(id, limits), /continuation/)
  const next = await second.control.resume(id, limits, updated.permissions)
  assert.deepEqual(second.control.view(next).permissions, updated.permissions)
  assert.equal(second.control.view(next).target.version, updated.binding.version)
  assert.equal(second.control.view(id).target.version, f.main.binding.version)
  await second.control.pump()
  assert.equal(f.requests.length, 1)
  const saved = await Array.fromAsync(second.store.read())
  await second.control.close()
  const reopened = await setup(bindings, new MemoryStore(saved))
  try {
    assert.equal(await reopened.control.resume(id, limits, updated.permissions), next)
    await reopened.control.send(next, { id: 'next', content: 'Name our project and available browser tool.' })
    await until(reopened.control, async () => (await answers(reopened.control, next)).length === 1)
    assert.match(JSON.stringify(f.requests[1]), /Cedar/)
    const names = f.requests[1].tools.map((t: any) => t.function.name)
    assert.deepEqual(names, [offeredTools(names).name('browser.snapshot')])
    assert.equal(browserEffects, 0)
    assert.equal(f.effects(), 0)
  } finally { await reopened.control.close() }
})
