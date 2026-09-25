import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../routines/compose.ts'
import { parseRoutine, type RoutineDefinition } from '../routines/parse.ts'
import { Machine } from '../machine/machine.ts'
import type { Json } from '../machine/history/value.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, tool, flush, FaultStore } from './helpers.ts'

const declaration = readFileSync('assemblies/models.yaml', 'utf8')
const port = 'port: {input: false, output: true, limits: {messages: 8, bytes: 4096, pending: 4}}\n'
const source = (extra = '') => parseRoutine(`---\nname: main\ndescription: Native output witness\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\ntools: [echo]\n${extra}---\nComplete the task.\n`)
const reply = (text: string, names: string[] = []) => ({ choices: [{ finish_reason: names.length ? 'tool_calls' : 'stop',
  message: { role: 'assistant', content: text, reasoning: 'private reasoning',
    ...(names.length ? { tool_calls: names.map((name, i) => ({ id: `call-${i}`, type: 'function', function: { name, arguments: '{}' } })) } : {}) } }],
  usage: { prompt_tokens: 10, completion_tokens: 5 } })

function fixture(responses: Json[], extra = port, echo = tool(async () => ({ isError: false, content: 'tool-only evidence' })),
  additional: RoutineDefinition[] = []) {
  let requests = 0
  const catalog = models(declaration, { openrouter: 'fixture-key' }, async () => {
    const response = responses[requests++]
    assert.ok(response, 'Unexpected inference')
    return Response.json(response)
  }, ['openrouter-haiku'])
  const routines = composeRoutines([source(extra), ...additional], catalog, [echo],
    ['openrouter-haiku', 'echo', ...additional.map(routine => routine.definition.name)])
  const main = routines.find(routine => routine.binding.id === 'main')!
  return { main, bindings: [...catalog.bindings, echo, ...routines.map(routine => routine.binding)], requests: () => requests }
}
async function until(control: ReturnType<typeof setup>['control'], condition: () => boolean) {
  for (let pass = 0; pass < 60; pass++) {
    if (condition()) return
    control.pump()
    await flush()
  }
  throw new Error('Native output witness did not reach its boundary')
}

test('native commentary publishes once per tool batch before effects, reconnects by cursor and keeps one terminal result', async () => {
  const completions: ((value: { isError: boolean; content: string }) => void)[] = []
  const f = fixture([reply(' Checking files.\n', ['echo', 'echo']), reply('Applying the correction.', ['echo']), reply('done')], port,
    tool(async () => new Promise(resolve => { completions.push(resolve) })))
  const { control, history } = setup(f.bindings), machine = new Machine(control)
  const id = machine.start('main', 'Task', f.main.permissions, limits)
  const signal = new AbortController().signal
  const reader = machine.subscribe(id, { signal }).getReader()
  try {
    assert.equal((await reader.read()).value!.cursor, 0)
    const waiting = reader.read()
    await until(control, () => completions.length === 1)
    const page = (await waiting).value!
    assert.deepEqual(page.records.map(record => [record.kind, record.content]), [['message', ' Checking files.\n']])
    assert.equal(page.outcome, null)
    const publication = history.commits.find(commit => commit.events.some(event => (event as { type: string }).type === 'port.message'))!
    const step = publication.events.find(event => (event as { type: string }).type === 'execution.stepped') as { consume: string[]; calls: { id: string }[] }
    assert.equal(step.consume.length, 1)
    assert.equal(step.calls.length, 1)
    const dispatch = history.commits.find(commit => commit.events.some(event => (event as { type: string; callId?: string }).type === 'call.dispatched'
      && (event as { callId: string }).callId === step.calls[0]!.id))!
    assert.ok(dispatch.sequence > publication.sequence)
    await reader.cancel()
    const resumed = machine.subscribe(id, { signal, after: page.cursor }).getReader()
    assert.equal((await resumed.read()).value!.records.length, 0)
    completions[0]!({ isError: false, content: 'first' })
    await until(control, () => completions.length === 2)
    assert.equal(machine.read(id).records.length, 1)
    completions[1]!({ isError: false, content: 'second' })
    await until(control, () => completions.length === 3)
    const second = (await resumed.read()).value!
    assert.deepEqual(second.records.map(record => record.content), ['Applying the correction.'])
    assert.equal(second.cursor, 2)
    completions[2]!({ isError: false, content: 'third' })
    const outcome = await machine.run(id)
    const last = (await resumed.read()).value!
    assert.deepEqual(last.records, [])
    assert.deepEqual(last.outcome, { status: 'completed', content: 'done' })
    assert.deepEqual(outcome, last.outcome)
    assert.equal((await resumed.read()).done, true)
    assert.equal(f.requests(), 3)
  } finally { machine.close() }
})

test('output publication and outgoing intent recover atomically before commit and after lost acknowledgement', async () => {
  for (const after of [false, true]) {
    let tools = 0
    const f = fixture([reply('Inspecting.', ['echo']), reply('done')], port,
      tool(async () => { tools++; return { isError: false, content: 'evidence' } }))
    const store = new FaultStore(), first = setup(f.bindings, store)
    const id = first.control.start('main', undefined, f.main.permissions, limits)
    await until(first.control, () => first.control.view(id).calls[0]?.outcome?.status === 'completed')
    store.failAt = first.control.revision
    store.after = after
    assert.throws(() => first.control.pump(), /Injected/)
    assert.equal(tools, 0)
    assert.deepEqual(first.control.read(id).records, [])
    first.control.close()
    const restored = setup(f.bindings, new MemoryStore([...store.read()]))
    try {
      assert.equal(restored.control.read(id).records.length, after ? 1 : 0)
      assert.equal((await restored.control.run(id)).status, 'completed')
      const output = restored.control.read(id)
      assert.deepEqual(output.records.map(record => record.content), ['Inspecting.'])
      assert.equal(tools, 1)
      assert.equal(f.requests(), 2)
      const tail = restored.control.subscribe(id, { after: output.cursor, signal: new AbortController().signal }).getReader()
      assert.deepEqual((await tail.read()).value!.records, [])
      assert.equal((await tail.read()).done, true)
    } finally { restored.control.close() }
  }
})

test('blank commentary, input-only ports, refusals and invalid calls do not publish output', async () => {
  const cases = [
    { responses: [reply(' \n', ['echo']), reply('done')], extra: port, outcome: 'completed' },
    { responses: [reply('Checking.', ['echo']), reply('done')], extra: port.replace('input: false, output: true', 'input: true, output: false'), outcome: 'completed' },
    { responses: [{ choices: [{ finish_reason: 'content_filter', message: { role: 'assistant', content: 'refusal' } }] }], extra: port, outcome: 'failed' },
    { responses: [reply('Unaccepted proposal.', ['unoffered'])], extra: port, outcome: 'failed' },
  ]
  for (const value of cases) {
    const f = fixture(value.responses, value.extra), { control } = setup(f.bindings)
    const id = control.start('main', undefined, f.main.permissions, limits)
    try {
      assert.equal((await control.run(id)).status, value.outcome)
      assert.deepEqual(control.read(id).records, [])
    } finally { control.close() }
  }
})

test('a superseded final answer remains context and structured completion is not a port message', async () => {
  const f = fixture([reply('{"result":1}'), reply('{"result":2}')], port.replace('input: false', 'input: true') + 'output: {type: integer}\n')
  const { control } = setup(f.bindings)
  const id = control.start('main', undefined, f.main.permissions, limits)
  try {
    await until(control, () => control.view(id).calls[0]?.outcome?.status === 'completed')
    control.send(id, { id: 'correction', content: 'Return two instead.' })
    assert.deepEqual(await control.run(id), { status: 'completed', content: 2 })
    assert.deepEqual(control.read(id).records.map(record => record.direction), ['input'])
    assert.equal(f.requests(), 2)
  } finally { control.close() }
})

test('port bounds reject the entire publication step before its requested effect', async () => {
  for (const byteLimit of [false, true]) {
    let tools = 0
    const f = fixture([reply('First update.', ['echo']), reply('Second update.', ['echo'])],
      byteLimit ? port.replace('bytes: 4096', 'bytes: 1') : port.replace('messages: 8', 'messages: 1'),
      tool(async () => { tools++; return { isError: false, content: 'evidence' } }))
    const { control } = setup(f.bindings)
    const id = control.start('main', undefined, f.main.permissions, limits)
    try {
      assert.equal((await control.run(id)).status, 'failed')
      assert.equal(control.read(id).records.length, byteLimit ? 0 : 1)
      assert.equal(tools, byteLimit ? 0 : 1)
      assert.equal(control.view(id).calls.filter(call => call.target?.id === 'echo').length, tools)
    } finally { control.close() }
  }
})

test('compaction uses its child privately and does not publish reasoning, tool results or summary text', async () => {
  const summary = parseRoutine('---\nname: summarize\ndescription: Private summary\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\n---\nSummarize.\n')
  const first = reply('Visible commentary.', ['echo'])
  const f = fixture([first, reply('private summary'), reply('done')],
    port + 'context: {max_tokens: 10, keep_turns: 0, summary: summarize}\n', undefined, [summary])
  const { control } = setup(f.bindings)
  const id = control.start('main', undefined, f.main.permissions, limits)
  try {
    assert.equal((await control.run(id)).status, 'completed')
    assert.deepEqual(control.read(id).records.map(record => record.content), ['Visible commentary.'])
    assert.equal(f.requests(), 3)
    assert.equal(control.executions.length, 2)
  } finally { control.close() }
})

test('cancellation after commentary ends the subscription without further output or inference', async () => {
  let finish!: (value: { isError: boolean; content: string }) => void
  const f = fixture([reply('Checking.', ['echo'])], port, tool(async () => new Promise(resolve => { finish = resolve })))
  const { control } = setup(f.bindings), machine = new Machine(control)
  const id = machine.start('main', undefined, f.main.permissions, limits)
  try {
    await until(control, () => !!finish)
    const page = machine.read(id)
    const reader = machine.subscribe(id, { after: page.cursor, signal: new AbortController().signal }).getReader()
    await reader.read()
    const pending = reader.read()
    machine.cancel(id)
    finish({ isError: false, content: 'late tool result' })
    assert.equal((await pending).value!.outcome!.status, 'cancelled')
    assert.equal((await reader.read()).done, true)
    await flush()
    assert.equal(machine.read(id).records.length, 1)
    assert.equal(f.requests(), 1)
  } finally { machine.close() }
})
