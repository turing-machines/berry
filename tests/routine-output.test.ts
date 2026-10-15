import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {modelCalls} from './fixtures/model-calls.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import type { RoutineDefinition } from '../native/definition.ts'
import { Machine } from '../machine/machine.ts'
import type { Json } from '../machine/memory/value.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, tool, flush, FaultStore } from './helpers.ts'

const declaration = [new OpenRouterComponent(), new AnthropicComponent()]
const port = 'port: {input: false, output: true, limits: {messages: 32, bytes: 4096, pending: 4}}\n'
const source = (extra = '') => parseRoutine(`---\nname: main\ndescription: Native output witness\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\ntools: [echo]\n${extra}---\nComplete the task.\n`)
const reply = (text: string, names: string[] = []) => ({ choices: [{ finish_reason: names.length ? 'tool_calls' : 'stop',
  message: { role: 'assistant', content: text, reasoning: 'private reasoning',
    ...(names.length ? { tool_calls: names.map((name, i) => ({ id: `call-${i}`, type: 'function', function: { name, arguments: '{}' } })) } : {}) } }],
  usage: { prompt_tokens: 10, completion_tokens: 5 } })
// A progress record carries a line of text; a completed answer wraps its content.
const textOf = (content: Json) => typeof content === 'string' ? content : (content as {response:{content:Json}}).response.content

function fixture(responses: Json[], extra = port, echo = tool(async () => ({ isError: false, content: 'tool-only evidence' })),
  additional: RoutineDefinition[] = []) {
  let requests = 0
  const catalog = models(declaration, { openrouter: 'fixture-key' }, async (_url, init) => {
    const body=JSON.parse(String(init?.body))
    if(modelCalls(body.messages).pending.size) return Response.json(reply('Waiting for accepted calls.'))
    const response = responses[requests++]
    assert.ok(response, 'Unexpected inference')
    return Response.json(response)
  }, ['openrouter-haiku'])
  const routines = composeRoutines([source(extra), ...additional], catalog, [echo],
    ['openrouter-haiku', 'echo', ...additional.map(routine => routine.definition.name)]).routines
  const main = routines.find(routine => routine.binding.id === 'main')!
  return { main, bindings: [...catalog.bindings, echo, ...routines.map(routine => routine.binding)], requests: () => requests }
}
async function until(control: Awaited<ReturnType<typeof setup>>['control'], condition: () => boolean) {
  for (let pass = 0; pass < 60; pass++) {
    if (condition()) return
    await control.pump()
    await flush()
  }
  throw new Error('Native output witness did not reach its boundary')
}

test('tool-decision prose publishes once as progress while the final answer publishes once and reconnects by cursor', {timeout: 10000}, async () => {
  const completions: ((value: { isError: boolean; content: string }) => void)[] = []
  const f = fixture([reply(' Checking files.\n', ['echo', 'echo']), reply('Applying the correction.', ['echo']), reply('done')], port,
    tool(async () => new Promise(resolve => { completions.push(resolve) })))
  const { control } = await setup(f.bindings), machine = new Machine(control)
  const id = await machine.start('main', 'Task', f.main.permissions, limits)
  const signal = new AbortController().signal
  const reader = machine.subscribe(id, {signal}).getReader()
  try {
    const initial = (await reader.read()).value!
    assert.equal(initial.cursor, 0)
    await until(control, () => completions.length === 2)
    assert.deepEqual((await machine.read(id)).records.map(record => [record.kind, record.content]), [['progress', 'Checking files.']])
    assert.ok(JSON.stringify(await control.outcome(control.view(id).calls[0]!.outcome!)).includes('Checking files.'))
    await reader.cancel()
    const resumed = machine.subscribe(id, {signal, after: initial.cursor}).getReader()
    assert.deepEqual((await resumed.read()).value!.records.map(record => record.content), ['Checking files.'])
    completions[0]!({isError: false, content: 'first'})
    completions[1]!({isError: false, content: 'second'})
    await until(control, () => completions.length === 3)
    assert.ok((await machine.read(id)).records.every(record => record.kind === 'progress' || textOf(record.content) === 'Waiting for accepted calls.'))
    completions[2]!({isError: false, content: 'third'})
    const outcome = await machine.run(id), records: Json[] = []
    for (;;) {
      const item = await resumed.read()
      if (item.done) break
      records.push(...item.value.records.map(record => textOf(record.content)))
      if (item.value.outcome) assert.deepEqual(item.value.outcome, outcome)
    }
    assert.deepEqual(records.filter(text => text !== 'Waiting for accepted calls.'), ['Applying the correction.', 'done'])
    assert.deepEqual(outcome, {status: 'completed', content: 'done'})
    assert.equal(f.requests(), 3)
  } finally {
    completions.forEach(finish => finish({isError: false, content: 'owned fixture cleanup'}))
    await machine.close()
  }
})

test('final publication and outcome recover atomically without repeating completed tools', {timeout: 10000}, async () => {
  for (const after of [false, true]) {
    let tools = 0
    const f = fixture([reply('Inspecting.', ['echo', 'echo']), reply('done')], port,
      tool(async () => {tools++; return {isError: false, content: 'evidence'}}))
    const store = new FaultStore(), first = await setup(f.bindings, store)
    const id = await first.control.start('main', undefined, f.main.permissions, limits)
    await until(first.control, () => tools === 2 && first.control.view(id).calls.at(-1)?.target?.id === 'openrouter-haiku'
      && first.control.view(id).calls.at(-1)?.outcome?.status === 'completed')
    assert.deepEqual((await first.control.read(id)).records.map(record => record.content), ['Inspecting.'])
    store.failAt = first.control.revision; store.after = after
    await assert.rejects(() => until(first.control, () => first.control.view(id).outcome !== null), /Injected/)
    await first.control.close()
    const restored = await setup(f.bindings, new MemoryStore(await Array.fromAsync(store.read())))
    try {
      assert.equal((await restored.control.read(id)).records.length, after ? 2 : 1)
      assert.equal((await restored.control.run(id)).status, 'completed')
      const output = await restored.control.read(id)
      assert.deepEqual(output.records.map(record => textOf(record.content)), ['Inspecting.', 'done'])
      assert.equal(tools, 2); assert.equal(f.requests(), 2)
      const tail = restored.control.subscribe(id, {after: output.cursor, signal: new AbortController().signal}).getReader()
      assert.deepEqual((await tail.read()).value!.records, [])
      assert.equal((await tail.read()).done, true)
    } finally {await restored.control.close()}
  }
})

test('blank or rejected tool-decision prose stays private and input-only ports and refusals publish nothing', {timeout: 10000}, async () => {
  const cases = [
    { responses: [reply(' \n', ['echo']), reply('done')], extra: port, outcome: 'completed' },
    { responses: [reply('Checking.', ['echo']), reply('done')], extra: port.replace('input: false, output: true', 'input: true, output: false'), outcome: 'completed' },
    { responses: [{ choices: [{ finish_reason: 'content_filter', message: { role: 'assistant', content: 'refusal' } }] }], extra: port, outcome: 'failed' },
    { responses: [reply('Unaccepted proposal.', ['unoffered']), reply('done')], extra: port, outcome: 'completed' },
  ]
  for (const value of cases) {
    const f = fixture(value.responses, value.extra), { control } = await setup(f.bindings)
    const id = await control.start('main', undefined, f.main.permissions, limits)
    try {
      assert.equal((await control.run(id)).status, value.outcome)
      assert.deepEqual((await control.read(id)).records.map(record => textOf(record.content)),
        value.outcome === 'completed' && value.extra === port ? ['done'] : [])
    } finally { await control.close() }
  }
})

test('a superseded final answer remains context and structured completion is not a port message', async () => {
  const f = fixture([reply('{"result":1}'), reply('{"result":2}')], port.replace('input: false', 'input: true') + 'output: {type: integer}\n')
  const { control } = await setup(f.bindings)
  const id = await control.start('main', undefined, f.main.permissions, limits)
  try {
    await until(control, () => control.view(id).calls[0]?.outcome?.status === 'completed')
    await control.send(id, { id: 'correction', content: 'Return two instead.' })
    assert.deepEqual(await control.run(id), { status: 'completed', content: 2 })
    assert.deepEqual((await control.read(id)).records.map(record => record.direction), ['input'])
    assert.equal(f.requests(), 2)
  } finally { await control.close() }
})

test('output bounds validate the final publication', {timeout: 10000}, async () => {
  for (const byteLimit of [false, true]) {
    let tools = 0
    const f = fixture([reply('', ['echo']), reply('done')],
      byteLimit ? port.replace('bytes: 4096', 'bytes: 1') : port.replace('messages: 32', 'messages: 1'),
      tool(async () => {tools++; return {isError: false, content: 'evidence'}}))
    const {control} = await setup(f.bindings)
    const id = await control.start('main', undefined, f.main.permissions, limits)
    try {
      assert.equal((await control.run(id)).status, byteLimit ? 'failed' : 'completed')
      assert.deepEqual((await control.read(id)).records.map(record => textOf(record.content)), byteLimit ? [] : ['done'])
      assert.equal(tools, 1)
    } finally {await control.close()}
  }
})

test('compaction uses its child privately and does not publish reasoning, tool results or summary text', async () => {
  const summary = parseRoutine('---\nname: compaction\ndescription: Private summary\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\n---\nSummarize.\n')
  const first = reply('Visible commentary.', ['echo'])
  const f = fixture([first, reply('private summary'), reply('done')],
    port + 'compaction: {max_tokens: 10, keep_turns: 0, summary: compaction}\n', undefined, [summary])
  const { control } = await setup(f.bindings)
  const id = await control.start('main', undefined, f.main.permissions, limits)
  try {
    assert.equal((await control.run(id)).status, 'completed')
    assert.deepEqual((await control.read(id)).records.map(record => textOf(record.content)), ['Visible commentary.', 'done'])
    assert.equal(f.requests(), 3)
    assert.equal(control.executions.length, 2)
  } finally { await control.close() }
})

test('cancellation during a Tool ends the subscription with only its progress published', {timeout: 10000}, async () => {
  let finish!: (value: { isError: boolean; content: string }) => void
  const f = fixture([reply('Checking.', ['echo'])], port, tool(async () => new Promise(resolve => { finish = resolve })))
  const { control } = await setup(f.bindings), machine = new Machine(control)
  const id = await machine.start('main', undefined, f.main.permissions, limits)
  try {
    await until(control, () => !!finish)
    const page = (await machine.read(id))
    const reader = machine.subscribe(id, { after: page.cursor, signal: new AbortController().signal }).getReader()
    await reader.read()
    const pending = reader.read()
    await machine.cancel(id)
    finish({ isError: false, content: 'late tool result' })
    assert.equal((await pending).value!.outcome!.status, 'cancelled')
    assert.equal((await reader.read()).done, true)
    await flush()
    assert.deepEqual((await machine.read(id)).records.map(record => [record.kind, record.content]), [['progress', 'Checking.']])
    assert.equal(f.requests(), 1)
  } finally { finish?.({isError: false, content: 'owned fixture cleanup'}); await machine.close() }
})
