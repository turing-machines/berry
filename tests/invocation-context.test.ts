import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseSource } from '../native/parse.ts'
import { isRoutine } from '../native/definition.ts'
import { contextTool } from '../composition/context.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import type { Json } from '../machine/memory/value.ts'

const fixture = JSON.parse(readFileSync('tests/fixtures/development-routing.json', 'utf8'))
const progress = {transition: 'complete', rounds: 5, problems: [], report: {
  summary: 'Verified.', phase: 'verified', artifacts: [], services: [], selections: [],
  requirements: [{id: 'goal', status: 'accepted'}],
}}
const delivered = {...progress.report, installed: [], summary: 'All internal candidate requirements were verified. Selected 0 revision(s). Caller-owned external checks, if explicitly assigned in the original request, are not certified by this result.'}
const answer = (content: string) => ({ role: 'assistant', content })
const call = (args: Json = {}) => ({ ...answer('Checking.'), tool_calls: [
  { id: 'provider-call', type: 'function', function: { name: 'develop', arguments: JSON.stringify(args) } },
] })

async function setup(t: TestContext, respond: (request: any) => ReturnType<typeof answer>, selectionFailure = false) {
  const code = new JavaScript(), seen: {goal: string; previous: Json; context: {role: string; content: Json}[]}[] = [], requests: any[] = []
  let pause = false, sequence = 0
  let control: Control
  const context = contextTool({ atCall: id => control.queries.atCall(id), value: ref => control.value(ref), describeState: view => control.describeState(view) })
  const worker = { id: 'advance_development', version: '1', tool: {
    definition: parseSource(readFileSync('bundles/agent-builder/advance_development.md', 'utf8')).definition,
    async execute(args: unknown, call: {signal: AbortSignal}) {
      seen.push(args as typeof seen[number])
      if (pause) { pause = false; await new Promise<void>(resolve => call.signal.addEventListener('abort', () => resolve(), {once: true})) }
      return { isError: false, content: selectionFailure ? {...progress, report: {...progress.report, artifacts: [{root: 'prepared:one'}], selections: [{id: 'first', version: 0, root: 'prepared:one'}, {id: 'second', version: 0, root: 'prepared:one'}]}} : progress }
    },
  } }
  const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), {openrouter: 'controlled-context-witness'}, async (_url, init) => {
    const request = JSON.parse(String(init?.body))
    requests.push(request)
    const messages = request.messages.filter((message: any) =>
      !(typeof message.content === 'string' && message.content.startsWith('Execution budget remaining')))
    const last = messages.at(-1)
    let event
    try {event = JSON.parse(last.content)} catch {}
    // The scripted model understands acceptance and the later machine event.
    // Keep the actual wire request above for assertions about its representation.
    if (event?.type === 'call.completed') messages[messages.length - 1] = {role: 'tool',
      content: JSON.stringify(event.outcome.status === 'completed' ? event.outcome.content : event.outcome)}
    const message = event?.status === 'accepted' ? answer('Work accepted.') : respond({...request, messages})
    return Response.json({choices: [{message, finish_reason: 'tool_calls' in message ? 'tool_calls' : 'stop'}],
      usage: {prompt_tokens: 32, completion_tokens: 16}})
  }, ['openrouter-deepseek-flash'])
  const sources = ['agent-builder/agent_builder', 'agent-builder/develop', 'compaction/main'].map(name => {
    const source = parseSource(readFileSync(`bundles/${name}.md`, 'utf8').replace('interaction: stream', 'interaction: request'))
    assert.ok(isRoutine(source))
    return source
  })
  const guidance = ['choose_pattern', 'load'].map(id => ({id, version: '1', tool: {
    definition: {name: id, description: 'Guidance is available but unnecessary for these context-only requests.'},
    async execute(): Promise<never> { throw new Error('Unexpected guidance lookup in context witness') },
  }}))
  const grants = ['openrouter-deepseek-flash', 'develop', 'advance_development', 'get_context', 'compaction', 'inspect_agent', 'inspect_services', 'install_agent', ...guidance.map(item => item.id)]
  const inspections = ['inspect_agent', 'inspect_services', 'install_agent'].map(id => ({id, version: '1', tool: {
    definition: {name: id, description: id, input: {type: 'object' as const}},
    async execute(input: any) {
      if (id === 'install_agent') return input.id === 'second' ? {isError: true, content: 'Selection version conflict'} : {isError: false, content: {...input, version: 1}}
      return {isError: false, content: id === 'inspect_agent' ? {root: input.target, available: true} : {items: []}}
    }
  }}))
  const {routines} = composeRoutines(sources, catalog, [worker, context, ...inspections, ...guidance], grants, new Map(), false, new Map(), code)
  const bindings = new Bindings([...catalog.bindings, worker, context, ...inspections, ...guidance, ...routines.map(item => item.binding)])
  const open = async (store = new MemoryStore()) => Control.open(await History.open(store, () => 'context-witness'), bindings, new SystemClock(), 2)
  control = await open()
  t.after(async () => { await control.close(); await code.close() })
  const main = routines.find(item => item.binding.id === 'agent_builder')!
  const limits = {calls: 64, steps: 128, concurrency: 2, deadline: Date.now() + 30000}
  const start = () => control.start('agent_builder', undefined, main.permissions, limits)
  const send = async (id: string, text: string) => {
    const before = control.view(id).calls.length
    await control.send(id, {id: `message-${++sequence}`, content: text})
    while (Date.now() < limits.deadline) {
      await control.pump()
      const view = control.view(id)
      assert.equal(view.outcome, null, JSON.stringify({outcome: view.outcome, messages: requests.at(-1)?.messages.slice(0, 9)}))
      if (view.waitingInput && !view.inbox.length && !view.calls.some(call => !call.outcome) && !view.ports[id]!.pending.length && view.calls.length > before) return
      await delay(5)
    }
    assert.fail('Context witness did not complete')
  }
  return { get control() {return control}, context, seen, requests, start, send, main, limits,
    pauseNext() { pause = true },
    async reopen() {
      const history = await control.export()
      await control.close()
      const restored = await History.open(new MemoryStore(), () => 'unused', {bundle: history})
      control = await Control.open(restored, bindings, new SystemClock(), 2)
    } }
}

test('original request and prior report are supplied by code; generated replacements fail the offered schema', async t => {
  let malformed = true
  const f = await setup(t, request => {
    const last = request.messages.at(-1)
    if (last.role !== 'tool') {
      if (malformed) { malformed = false; return call({goal: 'Changed requirement', previous: {}}) }
      return call()
    }
    const result = JSON.parse(last.content)
    if (!result.done) return call()
    return answer('Accepted.')
  })
  const id = await f.start()
  await f.send(id, fixture.goal)
  assert.equal(f.seen.length, 1)
  assert.equal(f.seen[0]!.goal, fixture.goal)
  assert.deepEqual(f.seen[0]!.previous, {})
  assert.ok(f.requests.some(request => JSON.stringify(request.messages).includes('unexpected goal')))
  const contextCall = f.control.executions.flatMap(execution => execution.calls).find(item => item.target?.definition.name === 'get_context')!
  const original = await f.control.queries.atCall(contextCall.id)
  await f.reopen()
  await f.send(id, fixture.followup)
  assert.equal(f.seen[1]!.goal, fixture.followup)
  assert.deepEqual(f.seen[1]!.previous, delivered)
  assert.ok(f.seen[1]!.context.some(message => message.role === 'user' && message.content === fixture.goal))
  assert.deepEqual(await f.control.queries.atCall(contextCall.id), original, 'The call snapshot survives later messages and restoration')
  assert.ok('tool' in f.context)
  const retained = await f.context.tool.execute({}, {id: contextCall.id, signal: new AbortController().signal})
  assert.equal((retained.content as any).turns[0].messages[0].content, fixture.goal)
  assert.equal((retained.content as any).turns.length, 1, 'Only the earlier schema-rejected proposal belongs to that snapshot')
  assert.deepEqual(Object.keys((retained.content as any).pending.response).sort(), ['calls', 'text'])
  assert.ok((retained.content as any).calls.every((call: any) => call.outcome === undefined && call.args === undefined))
  const completed = (retained.content as any).turns[0]
  const expected = completed.results[0].outcome.content
  let offset = 0, text = ''
  for (;;) {
    const read: {isError: boolean; content: Json} = await f.context.tool.execute({result: {turn: completed.id, call: completed.results[0].id, offset, limit: 16}},
      {id: contextCall.id, signal: new AbortController().signal})
    assert.equal(read.isError, false)
    const page = read.content as any
    text += page.text
    if (page.next === null) break
    assert.ok(page.next > offset)
    offset = page.next
  }
  assert.deepEqual(JSON.parse(text), expected, 'Bounded scoped reads recover exact original evidence after restart')
  const deniedRead = await f.context.tool.execute({result: {turn: 'unrelated', call: completed.results[0].id}},
    {id: contextCall.id, signal: new AbortController().signal})
  assert.equal(deniedRead.isError, true)
  const other = await f.start()
  await f.send(other, 'Create an unrelated second agent.')
  assert.equal(f.seen[2]!.goal, 'Create an unrelated second agent.')
  assert.deepEqual(f.seen[2]!.previous, {})
  assert.deepEqual(f.seen[2]!.context, [])
  await assert.rejects(async () => f.control.queries.atCall('unrelated-call'), /Unknown call/)
})

test('a second model request for the same input cannot start another development loop', async t => {
  let calls = 0
  const f = await setup(t, () => ++calls <= 2 ? call() : answer('The recorded result is final for this request.'))
  const id = await f.start()
  await f.send(id, fixture.goal)
  assert.equal(f.seen.length, 1)
  const repeated = f.control.executions.filter(item => item.target.definition.name === 'develop').at(-1)!
  assert.equal(repeated.outcome?.status, 'failed')
  assert.match(String(repeated.outcome?.content), /already admitted/)
  assert.ok(!repeated.calls.some(item => item.target?.definition.name === 'advance_development'))
})

test('ordinary conversation requires no worker and no context lookup', async t => {
  const f = await setup(t, () => answer('A pinned import retains its selected library content.'))
  const id = await f.start()
  await f.send(id, 'What does a pinned import mean?')
  assert.equal(f.seen.length, 0)
  assert.equal(f.control.executions.length, 1)
  assert.ok(!f.control.view(id).calls.some(item => item.target?.definition.name === 'get_context'))
})

test('context access rejects root invocation, ungranted reads and arbitrary lookup arguments', async t => {
  const f = await setup(t, () => answer('Unused.'))
  const id = await f.control.start('develop', {}, f.main.permissions, f.limits)
  assert.match(String((await f.control.run(id)).content), /Context requires a routine invoked/)
  const denied = await f.control.start('develop', {}, f.main.permissions.filter(id => id !== 'get_context'), f.limits)
  assert.match(String((await f.control.run(denied)).content), /not granted/)
  assert.equal(f.seen.length, 0)
  assert.ok('tool' in f.context)
  await assert.rejects(f.context.tool.execute({target: id}, {id: 'forged', signal: new AbortController().signal}), /unexpected target/)
})

test('parallel duplicate requests cannot create parallel development loops', async t => {
  const f = await setup(t, request => {
    if (request.messages.at(-1).role === 'tool') return answer('The duplicate request was rejected.')
    const proposal = call()
    return {...proposal, tool_calls: [...proposal.tool_calls, {...proposal.tool_calls[0]!, id: 'second-call'}]}
  })
  const id = await f.start()
  await f.send(id, fixture.goal)
  assert.equal(f.seen.length, 0)
  const requests = f.control.executions.filter(item => item.target.definition.name === 'develop')
  assert.equal(requests.length, 2)
  assert.ok(requests.every(item => item.outcome?.status === 'failed'))
})

test('continuing interrupted work uses the new user message, not a synthetic interruption notice', async t => {
  const f = await setup(t, request => request.messages.at(-1).role === 'tool' ? answer('Recorded.') : call())
  const id = await f.start()
  f.pauseNext()
  await f.control.send(id, {id: 'interrupted', content: fixture.goal})
  while (!f.seen.length) { await f.control.pump(); await delay(5); assert.ok(Date.now() < f.limits.deadline) }
  await f.control.cancel(id)
  const next = await f.control.resume(id, f.limits)
  await f.send(next, fixture.followup)
  assert.equal(f.seen.length, 2)
  assert.equal(f.seen[1]!.goal, fixture.followup)
  assert.deepEqual(f.seen[1]!.previous, {})
  assert.ok(f.seen[1]!.context.some(message => message.content === fixture.goal))
})

test('a batch retains every original text without asking the model to merge it', async t => {
  const f = await setup(t, request => request.messages.at(-1).role === 'tool' ? answer('Recorded.') : call())
  const id = await f.start()
  await f.control.send(id, {id: 'first-part', content: 'Create a library.\nPreserve whitespace:  X  Y.'})
  await f.send(id, 'Export its entry as normalize_title.')
  assert.equal(f.seen.length, 1)
  assert.equal(f.seen[0]!.goal, 'Create a library.\nPreserve whitespace:  X  Y.\n\nExport its entry as normalize_title.')
})

test('a selection conflict preserves verified artifacts and earlier receipts without restarting development', async t => {
  const f = await setup(t, request => request.messages.at(-1).role === 'tool' ? answer('Delivery conflict retained.') : call(), true)
  const id = await f.start()
  await f.send(id, fixture.goal)
  assert.equal(f.seen.length, 1)
  const result = f.control.executions.find(item => item.target.definition.name === 'develop')!.outcome!.content as any
  assert.equal(result.done, false)
  assert.equal(result.report.phase, 'verified')
  assert.equal(result.report.artifacts[0].root, 'prepared:one')
  assert.deepEqual(result.report.installed, [{id: 'first', version: 1, root: 'prepared:one'}])
  assert.match(result.problems.join(' '), /Selection version conflict/)
})
