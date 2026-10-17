import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Machine} from '../machine/machine.ts'
import {State} from '../machine/history/state.ts'
import {Communication, communicationNames} from '../composition/communication.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {flush, limits, program, setup} from './helpers.ts'

const port = {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
// A conversation-like thread: it records each message and answers it.
const resident: Binding = {...program(({state, messages}) => ({state: [...(state ?? []) as string[], ...messages.map(item => String(item.content))],
  consume: [], consumeMessages: messages.map(item => item.id), calls: [], wait: true,
  updates: messages.map(item => ({kind: 'message' as const, content: {type: 'response.completed', response: {id: item.id, content: 'Answered ' + String(item.content)}}}))})),
  port, resume: ({state}) => state}

async function eventually(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await flush() }
  assert.fail('Expected recorded transition')
}

test('a session is its primary thread and the threads spawned inside it; threads close alone, the session closes all', async t => {
  const f = await setup([resident])
  const machine = new Machine(f.control)
  t.after(() => machine.close())
  const session = await machine.start('main', undefined, [], limits)
  const child = await machine.spawn(session, 'child')
  const grandchild = await machine.spawn(child, 'grandchild')
  assert.deepEqual(machine.queries.threads(session), [session, child, grandchild])
  assert.equal(machine.queries.session(grandchild), session)
  assert.equal(machine.queries.thread(grandchild), grandchild)
  assert.equal(machine.inspect(grandchild).parentThreadId, child)
  assert.throws(() => machine.queries.threads(child), /Unknown session/, 'A spawned thread is no session')

  await machine.sendThread(child, {id: 'task', content: 'Build it'}, limits)
  await f.control.pump()
  assert.deepEqual(await machine.value(machine.inspect(child).state!), ['Build it'], 'A person or thread can write into a thread')

  await machine.closeThread(child)
  assert.equal(machine.inspect(machine.queries.latest(child)).closed, true)
  assert.equal(machine.inspect(machine.queries.latest(child)).outcome?.status, 'cancelled')
  assert.equal(machine.inspect(grandchild).closed, undefined, 'Threads a thread spawned belong to the session')
  assert.equal(machine.canResume(machine.queries.latest(child)), false)
  await assert.rejects(machine.sendThread(child, {id: 'late', content: 'More'}, limits), /Thread is closed/)
  await assert.rejects(machine.spawn(child, 'late-spawn'), /spawned by an open thread/)
  const closedAt = machine.revision
  await machine.closeThread(child)
  assert.equal(machine.revision, closedAt, 'Closing is recorded once')

  await machine.closeThread(session)
  for (const thread of [session, grandchild]) assert.equal(machine.inspect(machine.queries.latest(thread)).closed, true)
  await assert.rejects(machine.sendThread(session, {id: 'after', content: 'Hello'}, limits), /Thread is closed/)
  assert.deepEqual((await machine.read(child)).records.filter(record => record.direction === 'input').map(record => record.id), ['task'],
    'History stays readable after closing')
})

test('a session ends with its primary thread: a finished primary closes the threads it leaves', async t => {
  // It waits for messages and finishes on "Exit", with no continuation after.
  const finite: Binding = {...program(({state, messages}) => messages.some(item => item.content === 'Exit')
    ? {state, consume: [], consumeMessages: messages.map(item => item.id), calls: [], result: {status: 'completed', content: []}}
    : {state: state ?? 0, consume: [], consumeMessages: messages.map(item => item.id), calls: [], wait: true}, 'finite'), port}
  const f = await setup([finite])
  const machine = new Machine(f.control)
  t.after(() => machine.close())
  const session = await machine.start('finite', undefined, [], limits)
  await f.control.pump()
  const thread = await machine.spawn(session, 'thread')
  await f.control.pump()
  assert.equal(machine.inspect(thread).status, 'idle')
  await machine.send(session, {id: 'exit', content: 'Exit'})
  await machine.run(session)
  const ended = machine.inspect(machine.queries.latest(thread))
  assert.equal(ended.closed, true, 'The process exits; its threads end with it')
  assert.deepEqual(await machine.outcome(ended.outcome!), {status: 'cancelled', content: 'Session ended; external effects may remain unresolved'})
})

test('a spawned thread answers its spawner with each finished turn', async t => {
  const f = await setup([])
  const machine = new Machine(f.control, undefined, new State(f.history))
  const communication = new Communication(machine, f.clock, [...communicationNames])
  // Started with spawn:true it spawns once; a spawned thread, started without
  // input, answers what it is told.
  const spawner: Binding = {id: 'spawner', version: '1', definition: {name: 'spawner', description: 'Spawns one thread'}, port,
    step: ({input, state, messages, results}) => state === null && (input as {spawn?: boolean} | undefined)?.spawn
      ? {state: [], consume: [], calls: [{target: 'machine.thread.spawn', args: {message: 'Do the work'}}], wait: true}
      : {state: [...(state ?? []) as Json[], ...messages.map(item => item.content)], consume: results.map(item => item.id),
        consumeMessages: messages.map(item => item.id), calls: [], wait: true,
        updates: messages.map(item => ({kind: 'message' as const, content: {type: 'response.completed', response: {id: item.id, content: 'Answered ' + JSON.stringify(item.content)}}}))},
    resume: ({state}) => state}
  f.bindings.prepare([spawner, ...communication.bindings])()
  await communication.observations.open()
  t.after(async () => {await communication.observations.close(); await machine.close()})
  const session = await machine.start('spawner', {spawn: true}, [...communicationNames], limits)
  await eventually(async () => {await f.control.pump(); return machine.queries.threads(session).length === 2})
  const thread = machine.queries.threads(session)[1]!
  assert.equal(machine.inspect(thread).parentThreadId, session)
  assert.equal(machine.inspect(thread).target.id, 'spawner', 'A spawned thread runs its spawner\'s own agent')
  const answers = () => machine.inspect(machine.queries.latest(session)).ports[machine.queries.latest(session)]!.records.filter(record => record.direction === 'input')
  await eventually(async () => {await f.control.pump(); return answers().length > 0})
  const answer = await machine.value(answers()[0]!.content) as {type: string; thread: string; value: {response: {content: string}}}
  assert.equal(answer.type, 'thread.output')
  assert.equal(answer.thread, thread)
  assert.equal(answer.value.response.content, 'Answered "Do the work"', 'The notice carries the answer itself')
})

test('what a closed thread observed reaches its session\'s primary thread', async t => {
  const f = await setup([resident])
  const machine = new Machine(f.control, undefined, new State(f.history))
  const communication = new Communication(machine, f.clock, [...communicationNames])
  await communication.observations.open()
  t.after(async () => {await communication.observations.close(); await machine.close()})
  const session = await machine.start('main', undefined, [], limits)
  const spawner = await machine.spawn(session, 'spawner')
  const worker = await machine.spawn(session, 'worker')
  await communication.observations.register('observe-worker', {execution: worker, recipient: spawner, limits, after: 0, output: true, settled: true, messages: 4,
    source: {execution: spawner, thread: spawner, call: 'observe-worker'}})
  await machine.closeThread(spawner)
  await machine.sendThread(worker, {id: 'ping', content: 'Ping'}, limits)
  const delivered = () => machine.inspect(session).ports[session]!.records.filter(record => record.direction === 'input')
  await eventually(async () => {await f.control.pump(); return delivered().length > 0})
  assert.equal((await machine.value(delivered()[0]!.content) as {type: string}).type, 'thread.output')
  assert.equal(machine.inspect(machine.queries.latest(spawner)).ports[machine.queries.latest(spawner)]!.records.length, 0)
})

test('an observation follows its thread across continuations and reports each ended turn once', async t => {
  const f = await setup([resident])
  const machine = new Machine(f.control, undefined, new State(f.history))
  const communication = new Communication(machine, f.clock, [...communicationNames])
  await communication.observations.open()
  t.after(async () => {await communication.observations.close(); await machine.close()})
  const session = await machine.start('main', undefined, [], limits)
  const thread = await machine.spawn(session, 'thread')
  await communication.observations.register('observe-thread', {execution: thread, recipient: session, limits, after: 0, output: true, settled: true, messages: 8,
    source: {execution: session, thread: session, call: 'observe-thread'}})
  const notices = async () => Promise.all(machine.inspect(machine.queries.latest(session)).ports[machine.queries.latest(session)]!.records
    .filter(record => record.direction === 'input').map(async record => await machine.value(record.content) as {type: string; execution: string; status?: string}))
  await machine.sendThread(thread, {id: 'first', content: 'One'}, limits)
  await eventually(async () => {await f.control.pump(); return (await notices()).length === 1})
  await machine.cancel(thread)
  await eventually(async () => {await f.control.pump(); return (await notices()).length === 2})
  await machine.sendThread(thread, {id: 'second', content: 'Two'}, limits)
  await eventually(async () => {await f.control.pump(); return (await notices()).length === 3})
  const [first, ended, second] = await notices()
  assert.deepEqual([first!.type, ended!.type, ended!.status, second!.type], ['thread.output', 'thread.completed', 'cancelled', 'thread.output'])
  assert.equal(first!.execution, thread)
  assert.notEqual(second!.execution, thread, 'The answer comes from the thread\'s continuation')
  assert.equal(machine.queries.thread(second!.execution), thread)
  assert.equal((await communication.observations.list())[0]!.status, 'active')
})

test('what a session\'s calls left running ends with the session, not with one of its threads', async t => {
  const released: string[] = []
  const command: Binding = {id: 'command', version: '1', tool: {definition: {name: 'command', description: 'Leaves a command running'},
    execute: async () => ({isError: false, content: 'started'}), release: async callId => {released.push(callId)}}}
  // Each message starts one command; the conversation then waits for the next.
  const worker: Binding = {...program(({state, messages, results}) => ({state: state ?? 0, consume: results.map(item => item.id),
    consumeMessages: messages.map(item => item.id), calls: messages.map(() => ({target: 'command'})), wait: true}), 'worker'), port, resume: ({state}) => state}
  const f = await setup([worker, command])
  const machine = new Machine(f.control)
  t.after(() => machine.close())
  const session = await machine.start('worker', undefined, ['command'], limits)
  const thread = await machine.spawn(session, 'thread')
  await machine.sendThread(session, {id: 'first', content: 'Run'}, limits)
  await machine.sendThread(thread, {id: 'second', content: 'Run'}, limits)
  const calls = () => [session, thread].flatMap(id => machine.inspect(id).calls).filter(call => call.outcome).map(call => call.id)
  await eventually(async () => {await f.control.pump(); return calls().length === 2})
  await machine.closeThread(thread)
  await flush()
  assert.deepEqual(released, [], 'A thread owns no process; closing it alone releases nothing')
  await machine.closeThread(session)
  await eventually(() => released.length === 2)
  assert.deepEqual([...released].sort(), [...calls()].sort())
})

test('a session\'s threads share its allowance; work another execution continues spends that execution\'s', async t => {
  const f = await setup([resident])
  const machine = new Machine(f.control)
  t.after(() => machine.close())
  const session = await machine.start('main', undefined, [], limits)
  const thread = await machine.spawn(session, 'thread')
  assert.equal(machine.inspect(thread).allowance, machine.inspect(session).allowance, 'A spawned thread draws on the allowance it was spawned under')
  assert.deepEqual(machine.inspect(thread).limits, machine.inspect(session).limits)
  // Another execution's message continues an ended thread under that execution's allowance.
  await machine.cancel(thread)
  const fresh = {...limits, deadline: limits.deadline + 1000}
  const sent = await machine.sendThread(thread, {id: 'from-session', content: 'More', source: {execution: session, thread: session, call: 'send'}}, fresh)
  assert.notEqual(sent.executionId, thread)
  assert.equal(machine.inspect(sent.executionId).allowance, machine.inspect(session).allowance)
  // A host's own input brings a fresh allowance.
  await machine.cancel(sent.executionId)
  const own = await machine.sendThread(thread, {id: 'from-person', content: 'Again'}, fresh)
  assert.equal(machine.inspect(own.executionId).allowance, own.executionId)
  assert.equal(machine.inspect(own.executionId).limits.deadline, fresh.deadline)
})
