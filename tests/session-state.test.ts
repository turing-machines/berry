import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {compose} from '../composition/compose.ts'
import {sessionTools} from '../composition/session.ts'
import {invoke} from '../machine/control/invoke.ts'
import type {Binding, CallRequest} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'

const budget = () => ({calls: 64, steps: 128, concurrency: 4, deadline: Date.now() + 30000})
const keys = ["machine.session.read", "machine.session.state.read", "machine.session.state.write"]
const grants = ['bridge', 'leaf', ...keys]
const bridge = (name: string, target?: string): Binding => ({id: name, version: '1',
  definition: {name, description: 'Forward an exact granted operation.', input: {}, output: {}},
  step: input => invoke(input, target ? {target, args: input.input!} : input.input as CallRequest)})
const root: Binding = {id: 'root', version: '1',
  definition: {name: 'root', description: 'Execute a sequence and resume its retained read operations.', input: {}, output: {}},
  port: {input: true, output: false, limits: {messages: 8, bytes: 65536, pending: 1}},
  resume: () => ({resuming: true, index: 0, values: []}),
  step: input => {
    const state = input.state as {resuming: boolean; index: number; values: Json[]} | null
      ?? {resuming: false, index: 0, values: []}
    const operations = (input.input as {initial: CallRequest[]; resumed: CallRequest[]})[state.resuming ? 'resumed' : 'initial']
    const result = input.results[0], consume = input.results.map(item => item.id), consumeMessages = input.messages.map(item => item.id)
    if (result && result.outcome.status !== 'completed') return {state, consume, consumeMessages, calls: [], result: result.outcome}
    const next = {...state, index: state.index + (result ? 1 : 0), values: [...state.values, ...(result ? [result.outcome.content] : [])]}
    return next.index < operations.length ? {state: next, consume, consumeMessages, calls: [{target: 'bridge', args: operations[next.index] as Json}]}
      : {state: next, consume, consumeMessages, calls: [], result: {status: 'completed', content: next.values}}
  }}
const identity = {target: "machine.session.read", args: {}}
const read = {target: "machine.session.state.read", args: {key: 'notes'}}
const write = (value: Json) => ({target: "machine.session.state.write", args: {key: 'notes', version: 0, value}})
// A technical start records no public opening; each read sees its own running thread.
const context = (session: string) => ({session, thread: session, threads: [{thread: session, status: 'running'}]})

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-session-state-'))
  const open = () => compose(join(directory, 'history.sqlite'), machine =>
    [root, bridge('bridge', 'leaf'), bridge('leaf'), ...sessionTools(machine)], 4)
  let machine = await open()
  t.after(async () => {await machine.close(); rmSync(directory, {recursive: true, force: true})})
  return {get machine() {return machine}, async reopen() {await machine.close(); machine = await open()}, async resume(id: string) {
    const next = await machine.resume(id, budget())
    await machine.send(next, {id: 'continue:' + next, content: null})
    return next
  }}
}

test('headless nested calls share their root state, isolate other roots and preserve identity through restart and continuation', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.machine.targets.map(item => item.id).sort(), ['root', ...grants].sort())
  const first = await f.machine.start('root', {initial: [identity, write(['A']), read], resumed: [identity, read]}, grants, budget())
  const second = await f.machine.start('root', {initial: [identity, read, write(['B']), read], resumed: [identity, read]}, grants, budget())
  const [a, b] = await Promise.all([f.machine.run(first), f.machine.run(second)])
  assert.equal(a.status, 'completed', JSON.stringify(a))
  assert.equal(b.status, 'completed', JSON.stringify(b))
  const av = a.content as any[], bv = b.content as any[]
  assert.deepEqual(av[0], context(first))
  assert.deepEqual(bv[0], context(second))
  assert.deepEqual(bv[1], {version: 0, value: null})
  assert.deepEqual(av[1], av[2])
  assert.deepEqual(av[2].value, ['A'])
  assert.deepEqual(bv[3].value, ['B'])
  await f.reopen()
  const resumed = await f.resume(first)
  assert.notEqual(resumed, first)
  assert.deepEqual(await f.machine.run(resumed), {status: 'completed', content: [context(first), av[2]]})
  assert.deepEqual((await f.machine.run(await f.resume(second))).content, [context(second), bv[3]])
})

test('session state rejects forged scope arguments, missing write authority and stale versions', async t => {
  const f = await fixture(t)
  for (const args of [{key: 'notes', sessionId: 'another'}, {key: 'notes', namespace: 'user'}]) {
    const id = await f.machine.start('root', {initial: [{target: "machine.session.state.read", args}], resumed: []}, grants, budget())
    assert.equal((await f.machine.run(id)).status, 'failed')
  }
  const denied = await f.machine.start('root', {initial: [write('Forbidden')], resumed: [read]}, grants.filter(id => id !== "machine.session.state.write"), budget())
  assert.equal((await f.machine.run(denied)).status, 'failed')
  assert.deepEqual((await f.machine.run(await f.resume(denied))).content, [{version: 0, value: null}])
  const conflict = await f.machine.start('root', {initial: [write('Original'), write('Overwrite')], resumed: [read]}, grants, budget())
  const failed = await f.machine.run(conflict)
  assert.equal(failed.status, 'failed')
  assert.match(JSON.stringify(failed.content), /conflict/)
  const retained = await f.machine.run(await f.resume(conflict))
  assert.equal((retained.content as any[])[0].value, 'Original')
  const binding = sessionTools(f.machine).find(item => item.id === "machine.session.state.read")!
  assert.ok('tool' in binding)
  await assert.rejects(binding.tool.execute({key: 'notes'}, {id: 'forged', signal: new AbortController().signal}), /Unknown|call/i)
})
