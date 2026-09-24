import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { address } from '../machine/history/value.ts'
import type { ToolResult } from '../machine/control/tool.ts'
import { batch, FaultStore, flush, limits, program, setup, TestClock, tool } from './helpers.ts'

test('equal calls have distinct identities; accepted results and incremental projections survive restart', async () => {
  const ids: string[] = []
  const bindings = [program(batch), tool(async (args, call) => {
    ids.push(call.id)
    return { isError: false, content: args as string }
  })]
  const first = setup(bindings)
  const id = first.control.start('main', undefined, ['echo'], limits)
  assert.deepEqual(await first.control.run(id), { status: 'completed', content: ['same', 'same'] })
  assert.equal(new Set(ids).size, 2)
  const snapshots = first.control.executions
  const records = [...first.store.read()]
  first.control.close()
  const restored = setup(bindings, new MemoryStore(records))
  assert.deepEqual(restored.control.executions, snapshots)
  assert.deepEqual(await restored.control.run(id), snapshots[0]!.outcome)
  assert.equal(ids.length, 2)
  restored.control.close()
})

test('an unacknowledged intent never dispatches; reopening reconciles a committed intent once', async () => {
  for (const after of [false, true]) {
    const store = new FaultStore()
    let effects = 0
    const bindings = [program(batch), tool(async () => { effects++; return { isError: false, content: 'ok' } })]
    const { control } = setup(bindings, store)
    const id = control.start('main', undefined, ['echo'], limits)
    store.failAt = 2
    store.after = after
    assert.throws(() => control.pump(), /Injected/)
    assert.equal(effects, 0)
    assert.equal(control.view(id).steps, 0)
    assert.throws(() => control.pump(), /reopen/)
    const records = [...store.read()]
    control.close()
    const restored = setup(bindings, new MemoryStore(records))
    await restored.control.run(id)
    assert.equal(effects, 2)
    assert.equal(restored.control.view(id).calls.length, 2)
    restored.control.close()
  }
})

test('lost dispatch acknowledgement produces unknown without repeating a possibly sent call', async () => {
  const store = new FaultStore()
  let effects = 0
  const bindings = [program(batch), tool(async () => { effects++; return { isError: false, content: 'ok' } })]
  const { control } = setup(bindings, store)
  const id = control.start('main', undefined, ['echo'], limits)
  store.failAt = 3
  store.after = true
  assert.throws(() => control.pump(), /lost acknowledgement/)
  assert.equal(effects, 0)
  const records = [...store.read()]
  control.close()
  const restored = setup(bindings, new MemoryStore(records))
  await restored.control.run(id)
  assert.equal(effects, 1)
  assert.equal(restored.control.view(id).calls[0]!.outcome!.status, 'unknown')
  restored.control.close()
})

test('lost result acknowledgement restores the accepted result without redispatch or duplicate consumption', async () => {
  const store = new FaultStore()
  let finish!: (result: ToolResult) => void
  let effects = 0
  const bindings = [program(({ state, results }) => state === null
    ? { state: 'waiting', consume: [], calls: [{ target: 'echo', args: 'one' }] }
    : { state: 'done', consume: results.map(r => r.id), calls: [], result: { status: 'completed', content: [results[0]!.outcome.content as string] } }),
  tool(() => { effects++; return new Promise(resolve => { finish = resolve }) })]
  const { control, history } = setup(bindings, store)
  const id = control.start('main', undefined, ['echo'], limits)
  control.pump()
  store.failAt = history.revision
  store.after = true
  finish({ isError: false, content: 'accepted' })
  await flush()
  assert.throws(() => control.pump(), /reopen/)
  assert.equal(control.view(id).calls[0]!.outcome, null)
  const records = [...store.read()]
  control.close()
  const restored = setup(bindings, new MemoryStore(records))
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: ['accepted'] })
  assert.equal(effects, 1)
  assert.equal(restored.control.view(id).steps, 2)
  restored.control.close()
})

test('cancellation wins once, retains physical capacity, and records late evidence without resuming', async () => {
  let finish!: (result: ToolResult) => void
  let signal!: AbortSignal
  let calls = 0
  const bindings = [program(batch), tool((_args, call) => {
    calls++
    signal = call.signal
    return new Promise(resolve => { finish = resolve })
  })]
  const { control, history } = setup(bindings, undefined, undefined, 1)
  const id = control.start('main', undefined, ['echo'], limits)
  control.pump()
  assert.equal(calls, 1)
  control.cancel(id)
  assert.equal(signal.aborted, true)
  const other = control.start('main', undefined, ['echo'], limits)
  control.pump()
  assert.equal(calls, 1)
  finish({ isError: false, content: 'late' })
  await flush()
  assert.equal(control.view(id).outcome!.status, 'cancelled')
  assert.equal(control.view(id).steps, 1)
  assert.equal(history.commits.flatMap(commit => commit.events).filter(event => (event as { type?: string }).type === 'call.observed').length, 1)
  control.pump()
  assert.equal(calls, 2)
  control.cancel(other)
  finish({ isError: false, content: 'late again' })
  await flush()
  control.close()
})

test('deadline is enforced even when a late result arrives before the next scheduler pass', async () => {
  let finish!: (result: ToolResult) => void
  const { control, clock } = setup([program(batch), tool(() => new Promise(resolve => { finish = resolve }))], undefined, undefined, 1)
  const id = control.start('main', undefined, ['echo'], limits)
  control.pump()
  clock.time = limits.deadline
  finish({ isError: false, content: 'too late' })
  await flush()
  assert.equal(control.view(id).outcome!.status, 'deadline')
  assert.equal(control.view(id).calls[0]!.outcome!.status, 'deadline')
  control.close()
})

test('a deadline reached during durable dispatch recording prevents the actual effect', () => {
  const clock = new TestClock()
  class SlowStore extends MemoryStore {
    override append(sequence: number, record: string): void {
      super.append(sequence, record)
      if (record.includes('call.dispatched')) clock.time = limits.deadline
    }
  }
  let effects = 0
  const { control } = setup([program(batch), tool(async () => { effects++; return { isError: false, content: 'late' } })], new SlowStore(), clock)
  const id = control.start('main', undefined, ['echo'], limits)
  control.pump()
  assert.equal(effects, 0)
  assert.equal(control.view(id).outcome!.status, 'deadline')
  control.close()
})

test('invalid input, missing authority, and malformed output cannot become successful calls', async () => {
  let calls = 0
  const badInput = program(() => ({ state: 'waiting', consume: [], calls: [{ target: 'echo', args: 42 }] }))
  const echo = tool(async () => { calls++; return { isError: false, content: 123 } })
  for (const permissions of [[], ['echo']]) {
    const { control } = setup([badInput, echo])
    const id = control.start('main', undefined, permissions, limits)
    control.pump()
    assert.equal(control.view(id).calls[0]!.outcome!.status, 'failed')
    control.close()
  }
  assert.equal(calls, 0)
  const { control } = setup([program(batch), echo])
  const id = control.start('main', undefined, ['echo'], limits)
  control.pump()
  await flush()
  assert.equal(control.view(id).calls[0]!.outcome!.status, 'unknown')
  control.close()
})

test('child completion and parent availability share a commit; restart reconnects existing children', async () => {
  const parent = program(({ state, results }) => state === null
    ? { state: [], consume: [], calls: [{ target: 'child', permissions: ['echo'] }, { target: 'child', permissions: ['echo'] }] }
    : { state: [...state as readonly string[], ...results.map(result => String(result.outcome.content))], consume: results.map(r => r.id), calls: [],
      ...((state as readonly string[]).length + results.length === 2 ? { result: { status: 'completed' as const, content: ['done'] } } : {}) })
  const bindings = [parent, program(batch, 'child'), tool(async () => ({ isError: false, content: 'ok' }))]
  const first = setup(bindings)
  const id = first.control.start('main', undefined, ['child', 'echo'], limits)
  first.control.pump()
  const children = first.control.view(id).calls.map(call => call.childId)
  assert.equal(new Set(children).size, 2)
  const records = [...first.store.read()]
  first.control.close()
  const restored = setup(bindings, new MemoryStore(records))
  await restored.control.run(id)
  assert.deepEqual(restored.control.view(id).calls.map(call => call.childId), children)
  assert.equal(restored.control.executions.length, 3)
  for (const childId of children) {
    const commit = restored.history.commits.find(commit => commit.events.some(value => {
      const event = value as { type?: string; executionId?: string }
      return event.type === 'execution.completed' && event.executionId === childId
    }))!
    assert.ok(commit.events.some(value => (value as { type?: string }).type === 'call.completed'))
  }
  const snapshots = restored.control.executions
  const again = setup(bindings, new MemoryStore([...restored.store.read()]))
  assert.deepEqual(again.control.executions, snapshots)
  restored.control.close()
  again.control.close()
})

test('siblings share reservations, child grants narrow, and parent cancellation closes attached children', async () => {
  let effects = 0
  const parent = program(({ state, results }) => state === null
    ? { state: 'waiting', consume: [], calls: [{ target: 'child', permissions: ['echo'] }, { target: 'child', permissions: ['echo'] }] }
    : { state: 'done', consume: results.map(r => r.id), calls: [], result: { status: 'completed', content: ['done'] } })
  const bindings = [parent, program(batch, 'child'), tool(async () => { effects++; return { isError: false, content: 'ok' } })]
  const { control } = setup(bindings)
  const id = control.start('main', undefined, ['echo', 'child'], { ...limits, calls: 4 })
  control.pump()
  control.pump()
  await flush()
  assert.equal(effects, 2)
  assert.equal(control.executions.filter(execution => execution.outcome?.status === 'failed').length, 1)
  control.cancel(id)
  assert.ok(control.executions.every(execution => execution.outcome !== null))
  control.close()

  const broaden = setup([program(() => ({ state: 'waiting', consume: [], calls: [{ target: 'child', permissions: ['echo'] }] })), ...bindings.slice(1)])
  const denied = broaden.control.start('main', undefined, ['child'], limits)
  broaden.control.pump()
  assert.equal(broaden.control.view(denied).calls[0]!.outcome!.status, 'failed')
  assert.equal(broaden.control.executions.length, 1)
  broaden.control.close()
})

test('recovery refuses a changed binding', async () => {
  const initial = setup([program(batch), tool(async () => ({ isError: false, content: 'ok' }))])
  const id = initial.control.start('main', undefined, ['echo'], limits)
  const records = [...initial.store.read()]
  initial.control.close()
  const changed = setup([{ ...program(batch), version: '2' }, tool(async () => ({ isError: false, content: 'ok' }))], new MemoryStore(records))
  assert.equal((await changed.control.run(id)).status, 'failed')
  changed.control.close()
})

test('admitted arguments and definitions are frozen snapshots; absent, null and empty input differ', async () => {
  const data = { text: 'original' }
  let supplied: unknown
  const binding = { id: 'object-tool', version: '1', tool: {
    definition: { name: 'object-tool', description: 'Inspect an object', input: { type: 'object' as const, properties: { text: { type: 'string' as const } }, required: ['text'], additionalProperties: false } },
    async execute(args: unknown) { supplied = args; return { isError: false, content: 'ok' } },
  } }
  const main = program(() => ({ state: 'waiting', consume: [], calls: [{ target: 'object-tool', args: data }] }))
  const { control } = setup([main, binding])
  const absent = control.start('main', undefined, ['object-tool'], limits)
  const empty = control.start('main', '', ['object-tool'], limits)
  assert.notEqual(control.view(absent).input, control.view(empty).input)
  assert.throws(() => control.start('main', null, [], limits), /optional text/)
  control.pump()
  data.text = 'changed outside'
  assert.deepEqual(supplied, { text: 'original' })
  assert.equal(Object.isFrozen(supplied), true)
  await flush()
  control.close()
})

test('an effect whose result fails to persist remains unknown after restart', async () => {
  let effects = 0
  const store = new FaultStore()
  let finish!: (result: ToolResult) => void
  const bindings = [program(batch), tool(() => {
    effects++
    return new Promise(resolve => { finish = resolve })
  })]
  const first = setup(bindings, store, undefined, 1)
  const id = first.control.start('main', undefined, ['echo'], limits)
  first.control.pump()
  store.failAt = first.history.revision
  finish({ isError: false, content: 'external effect completed' })
  await flush()
  const records = [...store.read()]
  first.control.close()
  const second = setup(bindings, new MemoryStore(records), undefined, 1)
  second.control.pump()
  assert.equal(second.control.view(id).calls[0]!.outcome!.status, 'unknown')
  assert.equal(effects, 1)
  assert.equal(second.control.view(id).calls[1]!.dispatched, false)
  second.control.close()
})

test('a stale step cannot commit calls after another transition changed history', () => {
  let mutate!: () => void
  let effects = 0
  const child = program(() => ({ state: 'done', consume: [], calls: [], result: { status: 'completed', content: [] } }), 'child')
  const main = program(() => { mutate(); return { state: 'waiting', consume: [], calls: [{ target: 'echo' }] } })
  const { control } = setup([main, child, tool(async () => { effects++; return { isError: false, content: 'ok' } })])
  const id = control.start('main', undefined, ['echo'], limits)
  mutate = () => { control.start('child', undefined, [], limits) }
  assert.throws(() => control.pump(), /Stale step/)
  assert.equal(control.view(id).calls.length, 0)
  assert.equal(effects, 0)
  control.close()
})

test('reconstruction rejects values introduced after the event that claims to have seen them', () => {
  const bindings = [program(batch)]
  const first = setup(bindings)
  // The envelopes and hashes are valid; the causal value reference is not.
  const value = 'future input'
  const futureAddress = address(value)
  first.history.commit(1, [{ type: 'execution.started', executionId: 'root', rootId: 'root', at: 1_000,
    target: { id: 'main', version: '1', kind: 'step', definition: { name: 'main', description: 'Test program' } },
    input: futureAddress, parentCallId: null, permissions: [], limits }])
  first.history.commit(2, [{ type: 'execution.stepped', executionId: 'root', at: 1_001,
    state: futureAddress, consume: [], calls: [] }], [value])
  const records = [...first.store.read()]
  first.control.close()
  assert.throws(() => setup(bindings, new MemoryStore(records)), /not yet committed/)
})
