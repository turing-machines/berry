import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { promisify } from 'node:util'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { address } from '../machine/memory/value.ts'
import type { Tool, ToolResult } from '../machine/control/tool.ts'
import { batch, FaultStore, flush, limits, program, setup, TestClock, tool } from './helpers.ts'
import { childLimits } from '../machine/control/limits.ts'
import type {Binding, StepHandler} from '../machine/control/step.ts'

// One call per execution, so a witness about capacity held across executions
// is not confounded by calls of one step, which always go out together.
const single: StepHandler = ({ state, results }) => state === null ? { state: [], consume: [], calls: [{ target: 'echo' }] }
  : { state: [], consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: [] } }

test('Control records synchronous exceptions, rejected promises and invalid results without replaying effects', async t => {
  const cause = Object.assign(new Error('Response body stopped arriving'), { code: 'UND_ERR_BODY_TIMEOUT', headers: { authorization: 'not-recordable' } })
  const exception = new TypeError('Stream terminated', { cause })
  exception.stack = 'not-recordable-stack'
  for (const mode of ['sync', 'async', 'schema', 'shape', 'json', 'reference', 'error-reference'] as const) await t.test(mode, async t => {
    let effects = 0
    const effect = tool(() => {
      effects++
      if (mode === 'sync') throw exception
      if (mode === 'async') return Promise.reject(exception)
      if (mode === 'schema') return Promise.resolve({ isError: false, content: 42 })
      if (mode === 'shape') return Promise.resolve(null as unknown as ToolResult)
      if (mode === 'reference' || mode === 'error-reference') return Promise.resolve({isError: mode === 'error-reference', content: {nested: {$ref: address('absent')}}})
      return Promise.resolve({ isError: false, content: undefined } as unknown as ToolResult)
    })
    assert.ok('tool' in effect)
    const echo = {...effect, tool: {...effect.tool, definition: {...effect.tool.definition,
      output: {type: mode === 'reference' || mode === 'error-reference' ? 'object' as const : 'string' as const}}}}
    const received: unknown[] = []
    const bindings = [program(({ state, results }) => state === null
      ? { state: 'waiting', consume: [], calls: [{ target: 'echo' }] }
      : (received.push(results[0]!.outcome), { state: 'done', consume: results.map(r => r.id), calls: [],
          result: { status: 'completed', content: [] } })), echo]
    const first = await setup(bindings)
    t.after(() => first.control.close())
    const id = await first.control.start('main', undefined, ['echo'], limits)
    await first.control.run(id)
    const outcome = await first.control.outcome(first.control.view(id).calls[0]!.outcome!)
    assert.equal(outcome.status, 'unknown')
    assert.deepEqual(received, [outcome])
    const content = outcome.content as { error: { phase: string; cause: { name: string; message: string; cause?: { code: string; message: string } } } }
    assert.equal(content.error.phase, ['sync', 'async'].includes(mode) ? 'execute' : 'validate_result')
    if (mode === 'sync' || mode === 'async') {
      assert.equal(content.error.cause.name, 'TypeError')
      assert.equal(content.error.cause.message, 'Stream terminated')
      assert.equal(content.error.cause.cause!.code, 'UND_ERR_BODY_TIMEOUT')
      assert.equal(content.error.cause.cause!.message, 'Response body stopped arriving')
    } else assert.match(content.error.cause.message, mode === 'schema' ? /Output of echo/ : mode === 'shape' ? /Invalid tool result/
      : mode === 'reference' || mode === 'error-reference' ? /Unresolved content reference/ : /undefined/)
    assert.equal(first.control.available, true)
    const records = await Array.fromAsync(first.store.read())
    assert.equal(JSON.stringify(records).includes('not-recordable'), false)
    await first.control.close()
    const restored = await setup(bindings, new MemoryStore(records))
    t.after(() => restored.control.close())
    await restored.control.run(id)
    assert.deepEqual(await restored.control.outcome(restored.control.view(id).calls[0]!.outcome!), outcome)
    assert.equal(effects, 1)
  })
})

test('an unretainable program proposal fails its execution while unrelated work and History remain usable', async t => {
  const f = await setup([program(() => ({state: {nested: {$ref: address('absent')}}, calls: [], consume: []}), 'broken'),
    program(() => ({state: null, calls: [], consume: [], result: {status: 'completed', content: ['ready']}}))])
  t.after(() => f.control.close())
  const broken = await f.control.start('broken', undefined, [], limits)
  const unaffected = await f.control.start('main', undefined, [], limits)
  assert.equal((await f.control.run(broken)).status, 'failed')
  assert.equal(f.control.available, true)
  assert.deepEqual(await f.control.run(unaffected), {status: 'completed', content: ['ready']})
  assert.equal(JSON.stringify(await Array.fromAsync(f.store.read())).includes(address('absent')), false)
})

test('response interruption rejects an invalid binding proposal without cancelling any admitted operation', async t => {
  const held=Promise.withResolvers<ToolResult>(), port={input:true,output:true,limits:{messages:16,bytes:8192,pending:4}}
  let signal:AbortSignal|undefined
  const binding:Binding={id:'conversation',version:'1',definition:{name:'conversation',description:'Controlled conversation'},port,
    step:()=>({state:null,consume:[],calls:[{target:'echo'}]}),
    interrupt:()=>({state:{$ref:address('missing-interruption-state')}})}
  const f=await setup([binding,tool(async(_,call)=>{signal=call.signal;return held.promise})])
  t.after(async()=>{held.resolve({isError:false,content:null});await f.control.close()})
  const id=await f.control.start('conversation',undefined,['echo'],limits)
  for(let n=0;n<10&&!signal;n++){await f.control.pump();await flush()}
  assert.ok(signal)
  const before=f.control.view(id), revision=f.control.revision
  await assert.rejects(()=>f.control.interrupt(id),/Unresolved|Unknown|missing|reference/i)
  assert.deepEqual(f.control.view(id),before)
  assert.equal(f.control.revision,revision)
  assert.equal(signal.aborted,false)
})

for(const after of [false,true]) test(`response interruption is one durable transition across ${after?'lost acknowledgement':'append refusal'}`,async t=>{
  const held=Promise.withResolvers<ToolResult>(), port={input:true,output:true,limits:{messages:16,bytes:8192,pending:4}}
  const child:Binding={id:'child',version:'1',definition:{name:'child',description:'Background work'},port,
    step:({state,messages})=>({state,consume:[],calls:[],wait:true,consumeMessages:messages.map(message=>message.id)})}
  const parent:Binding={id:'conversation',version:'1',definition:{name:'conversation',description:'Foreground and background'},port,
    step:({state,results})=>({state:true,consume:results.map(result=>result.id),calls:state===null?[{target:'child',async:true},{target:'echo'}]:[],wait:state!==null}),
    interrupt:()=>({state:'interrupted',updates:[{kind:'message',content:{type:'response.interrupted'}}]})}
  const bindings=[parent,child,tool(async()=>held.promise)],store=new FaultStore(),f=await setup(bindings,store)
  t.after(async()=>{held.resolve({isError:false,content:null});await f.control.close()})
  const id=await f.control.start('conversation',undefined,['child','echo'],limits)
  await f.control.pump()
  const original=f.control.view(id),foreground=original.calls.find(call=>!call.async)!,background=original.calls.find(call=>call.async)!
  store.failAt=f.control.revision;store.after=after
  await assert.rejects(()=>f.control.interrupt(id),/Injected/)
  await f.control.close()
  const restored=await setup(bindings,new MemoryStore(await Array.fromAsync(store.read())))
  t.after(()=>restored.control.close())
  const view=restored.control.view(id)
  assert.equal(view.outcome,null)
  assert.equal(restored.control.view(background.childId!).outcome,null)
  assert.equal(view.calls.find(call=>call.id===background.id)!.outcome,null)
  assert.equal(view.calls.find(call=>call.id===foreground.id)!.outcome?.status,after?'cancelled':undefined)
  assert.equal(view.waitingInput,after)
  const output=(await restored.control.read(id)).records
  assert.equal(output.length,after?1:0)
  if(after) assert.deepEqual(output[0]!.content,{type:'response.interrupted'})
})

test('step budgets observe shared admitted work and elapsed time across children and restart', async t => {
  const observed: { calls: number; steps: number; time_ms: number }[] = []
  const clock = new TestClock()
  const bindings = [program(({ state, results, budget }) => {
    assert.ok(Object.isFrozen(budget))
    observed.push(budget)
    return state === null
      ? { state: 'waiting', consume: [], calls: [{ target: 'child', permissions: ['echo'] }] }
      : { state: 'done', consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: [] } }
  }), program(({ state, results, budget }) => {
    observed.push(budget)
    return state === null
      ? { state: 'waiting', consume: [], calls: [{ target: 'echo' }] }
      : { state: 'done', consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: [] } }
  }, 'child'), tool(async () => { clock.time += 500; return { isError: false, content: 'ok' } })]
  const first = await setup(bindings, undefined, clock)
  const id = await first.control.start('main', undefined, ['child', 'echo'], limits)
  await first.control.pump()
  assert.deepEqual(observed, [{ calls: 20, steps: 20, time_ms: 9000 }])
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  clock.time += 1000
  const restored = await setup(bindings, new MemoryStore(records), clock)
  t.after(() => restored.control.close())
  assert.equal((await restored.control.run(id)).status, 'completed')
  assert.deepEqual(observed, [
    { calls: 20, steps: 20, time_ms: 9000 }, { calls: 19, steps: 19, time_ms: 8000 },
    { calls: 18, steps: 18, time_ms: 7500 }, { calls: 18, steps: 17, time_ms: 7500 },
  ])
  const independent = await restored.control.start('main', undefined, ['child', 'echo'], limits)
  await restored.control.pump()
  assert.deepEqual(observed[4], { calls: 20, steps: 20, time_ms: 7500 })
  await restored.control.cancel(independent)
})

test('step diagnostics preserve failure and cancel unfinished siblings without accepting the proposal', async () => {
  const release = Promise.withResolvers<ToolResult>()
  let signal: AbortSignal | undefined
  let dispatches = 0
  const { control } = await setup([
    program(({ state }) => {
      if (state === null) return { state: 'waiting', consume: [], calls: [{ target: 'echo', args: 'fast', async: true }, { target: 'echo', args: 'slow', async: true }] }
      throw new Error('Join expected two results but received one')
    }),
    tool(async (args, call) => {
      dispatches++
      if (args === 'fast') return { isError: false, content: 'first' }
      signal = call.signal
      return release.promise
    }),
  ])
  try {
    const id = await control.start('main', undefined, ['echo'], limits)
    const result = await control.run(id)
    assert.equal(result.status, 'failed')
    assert.match(String(result.content), /Join expected two results but received one/)
    assert.equal(signal?.aborted, true)
    assert.equal(control.view(id).steps, 1)
    release.resolve({ isError: false, content: 'late' })
    await flush()
    await control.pump()
    assert.deepEqual(await control.outcome(control.view(id).outcome!), result)
    assert.equal(dispatches, 2)
  } finally { release.resolve({ isError: false, content: 'cleanup' }); await control.close() }
})

test('equal calls have distinct identities; accepted results and incremental projections survive restart', async () => {
  const ids: string[] = []
  const bindings = [program(batch), tool(async (args, call) => {
    ids.push(call.id)
    return { isError: false, content: args as string }
  })]
  const first = await setup(bindings)
  const id = await first.control.start('main', undefined, ['echo'], limits)
  assert.deepEqual(await first.control.run(id), { status: 'completed', content: ['same', 'same'] })
  assert.equal(new Set(ids).size, 2)
  const snapshots = first.control.executions
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(records))
  assert.deepEqual(restored.control.executions, snapshots)
  assert.deepEqual(await restored.control.run(id), await restored.control.outcome(snapshots[0]!.outcome!))
  assert.equal(ids.length, 2)
  await restored.control.close()
})

test('an unacknowledged intent never dispatches; reopening reconciles a committed intent once', async () => {
  for (const after of [false, true]) {
    const store = new FaultStore()
    let effects = 0
    const bindings = [program(batch), tool(async () => { effects++; return { isError: false, content: 'ok' } })]
    const { control } = await setup(bindings, store)
    const id = await control.start('main', undefined, ['echo'], limits)
    store.failAt = 2
    store.after = after
    await assert.rejects(async () => await control.pump(), /Injected/)
    assert.equal(effects, 0)
    assert.equal(control.view(id).steps, 0)
    await assert.rejects(async () => await control.pump(), /reopen/)
    const records = await Array.fromAsync(store.read())
    await control.close()
    const restored = await setup(bindings, new MemoryStore(records))
    await restored.control.run(id)
    assert.equal(effects, 2)
    assert.equal(restored.control.view(id).calls.length, 2)
    await restored.control.close()
  }
})

test('lost dispatch acknowledgement produces unknown without repeating a possibly sent call', async () => {
  const store = new FaultStore()
  let effects = 0
  const bindings = [program(batch), tool(async () => { effects++; return { isError: false, content: 'ok' } })]
  const { control } = await setup(bindings, store)
  const id = await control.start('main', undefined, ['echo'], limits)
  store.failAt = 3
  store.after = true
  await assert.rejects(async () => await control.pump(), /lost acknowledgement/)
  assert.equal(effects, 0)
  const records = await Array.fromAsync(store.read())
  await control.close()
  const restored = await setup(bindings, new MemoryStore(records))
  await restored.control.run(id)
  assert.equal(effects, 1)
  assert.equal(restored.control.view(id).calls[0]!.outcome!.status, 'unknown')
  await restored.control.close()
})

test('lost result acknowledgement restores the accepted result without redispatch or duplicate consumption', async () => {
  const store = new FaultStore()
  let finish!: (result: ToolResult) => void
  let effects = 0
  const bindings = [program(({ state, results }) => state === null
    ? { state: 'waiting', consume: [], calls: [{ target: 'echo', args: 'one' }] }
    : { state: 'done', consume: results.map(r => r.id), calls: [], result: { status: 'completed', content: [results[0]!.outcome.content as string] } }),
  tool(() => { effects++; return new Promise(resolve => { finish = resolve }) })]
  const { control, history } = await setup(bindings, store)
  const id = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  store.failAt = history.revision
  store.after = true
  finish({ isError: false, content: 'accepted' })
  await flush()
  await assert.rejects(async () => await control.pump(), /reopen/)
  assert.equal(control.view(id).calls[0]!.outcome, null)
  const records = await Array.fromAsync(store.read())
  await control.close()
  const restored = await setup(bindings, new MemoryStore(records))
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: ['accepted'] })
  assert.equal(effects, 1)
  assert.equal(restored.control.view(id).steps, 2)
  await restored.control.close()
})

test('cancellation wins once, retains physical capacity, and records late evidence without resuming', async () => {
  let finish!: (result: ToolResult) => void
  let signal!: AbortSignal
  let calls = 0
  // The cancelled execution keeps holding the sole machine slot while its
  // attempt still runs; another execution waits for that physical release.
  const bindings = [program(single), tool((_args, call) => {
    calls++
    signal = call.signal
    return new Promise(resolve => { finish = resolve })
  })]
  const { control, history } = await setup(bindings, undefined, undefined, 1)
  const id = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  assert.equal(calls, 1)
  await control.cancel(id)
  assert.equal(signal.aborted, true)
  const other = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  assert.equal(calls, 1)
  finish({ isError: false, content: 'late' })
  await flush()
  assert.equal(control.view(id).outcome!.status, 'cancelled')
  assert.equal(control.view(id).steps, 1)
  assert.equal(history.commits.flatMap(commit => commit.events).filter(event => (event as { type?: string }).type === 'call.observed').length, 1)
  await control.pump()
  assert.equal(calls, 2)
  await control.cancel(other)
  finish({ isError: false, content: 'late again' })
  await flush()
  await control.close()
})

test('deadline is enforced even when a late result arrives before the next scheduler pass', async () => {
  let finish!: (result: ToolResult) => void
  const { control, clock } = await setup([program(batch), tool(() => new Promise(resolve => { finish = resolve }))], undefined, undefined, 1)
  const id = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  clock.time = limits.deadline
  finish({ isError: false, content: 'too late' })
  await flush()
  assert.equal(control.view(id).outcome!.status, 'deadline')
  assert.equal(control.view(id).calls[0]!.outcome!.status, 'deadline')
  await control.close()
})

// A deadline closes the tree, but a program's own outcome names the position it
// was at and carries that position's exact input: the caller can continue the
// same work under a new allowance without any model copying it. The open Tool
// call keeps the plain outcome: its effect is uncertain, not resumable.
test('a deadline ends each program at a checkpoint with its position and exact input', async () => {
  let finish!: (result: ToolResult) => void
  const { control, clock } = await setup([program(batch), program(({state}) => state === null
    ? {state: 'started', consume: [], calls: [{target: 'main', args: {task: 'inner'}}]}
    : {state, consume: [], calls: []}, 'outer'), tool(() => new Promise(resolve => { finish = resolve }))], undefined, undefined, 1)
  const id = await control.start('outer', {task: 'outer'}, ['main', 'echo'], limits)
  for (let pass = 0; pass < 8 && !finish; pass++) { await control.pump(); await flush() }
  clock.time = limits.deadline
  finish({ isError: false, content: 'too late' })
  await flush()
  for (let pass = 0; pass < 8 && !control.view(id).outcome; pass++) { await control.pump(); await flush() }
  const outer = await control.details(id), inner = await control.details(outer.calls[0]!.childId!)
  // The inner tree and the outer program are closed by different passes; each names its own cause.
  const checkpoint = (outcome: unknown) => { const {content, ...rest} = outcome as {status: string; content: {reason: string}}; return {...rest, content: {...content, reason: content.reason.replace(/ (before|during) .*$/, '')}} }
  assert.deepEqual(checkpoint(outer.outcome), {status: 'deadline', content: {reason: 'Execution deadline reached', position: 'outer', input: {task: 'outer'}}})
  assert.deepEqual(checkpoint(inner.outcome), {status: 'deadline', content: {reason: 'Execution deadline reached', position: 'main', input: {task: 'inner'}}})
  assert.deepEqual(outer.calls[0]!.outcome, inner.outcome, 'The caller reads the child checkpoint as its call outcome')
  assert.deepEqual(inner.calls[0]!.outcome, {status: 'deadline', content: (inner.outcome!.content as {reason: string}).reason})
  await control.close()
})

test('a deadline reached during durable dispatch recording prevents the actual effect', async () => {
  const clock = new TestClock()
  class SlowStore extends MemoryStore {
    override async append(sequence: number, record: string): Promise<void> {
      await super.append(sequence, record)
      if (record.includes('call.dispatched')) clock.time = limits.deadline
    }
  }
  let effects = 0
  const { control } = await setup([program(batch), tool(async () => { effects++; return { isError: false, content: 'late' } })], new SlowStore(), clock)
  const id = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  assert.equal(effects, 0)
  assert.equal(control.view(id).outcome!.status, 'deadline')
  await control.close()
})

test('invalid input, missing authority, and malformed output cannot become successful calls', async () => {
  let calls = 0
  const badInput = program(() => ({ state: 'waiting', consume: [], calls: [{ target: 'echo', args: 42 }] }))
  const effect = tool(async () => { calls++; return { isError: false, content: 123 } })
  assert.ok('tool' in effect)
  const echo = {...effect, tool: {...effect.tool, definition: {...effect.tool.definition, input: {type: 'string' as const}, output: {type: 'string' as const}}}}
  for (const permissions of [[], ['echo']]) {
    const { control } = await setup([badInput, echo])
    const id = await control.start('main', undefined, permissions, limits)
    await control.pump()
    assert.equal(control.view(id).calls[0]!.outcome!.status, 'failed')
    await control.close()
  }
  assert.equal(calls, 0)
  const { control } = await setup([program(batch), echo])
  const id = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  await flush()
  assert.equal(control.view(id).calls[0]!.outcome!.status, 'unknown')
  await control.close()
})

test('child completion and parent availability share a commit; restart reconnects existing children', async () => {
  const parent = program(({ state, results }) => state === null
    ? { state: [], consume: [], calls: [{ target: 'child', permissions: ['echo'] }, { target: 'child', permissions: ['echo'] }] }
    : { state: [...state as readonly string[], ...results.map(result => String(result.outcome.content))], consume: results.map(r => r.id), calls: [],
      ...((state as readonly string[]).length + results.length === 2 ? { result: { status: 'completed' as const, content: ['done'] } } : {}) })
  const bindings = [parent, program(batch, 'child'), tool(async () => ({ isError: false, content: 'ok' }))]
  const first = await setup(bindings)
  const id = await first.control.start('main', undefined, ['child', 'echo'], limits)
  await first.control.pump()
  const children = first.control.view(id).calls.map(call => call.childId)
  assert.equal(new Set(children).size, 2)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(records))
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
  const again = await setup(bindings, new MemoryStore((await Array.fromAsync(restored.store.read()))))
  assert.deepEqual(again.control.executions, snapshots)
  await restored.control.close()
  await again.control.close()
})

test('siblings share reservations, child grants narrow, and parent cancellation closes attached children', async () => {
  let effects = 0
  const parent = program(({ state, results }) => state === null
    ? { state: 'waiting', consume: [], calls: [{ target: 'child', permissions: ['echo'] }, { target: 'child', permissions: ['echo'] }] }
    : { state: 'done', consume: results.map(r => r.id), calls: [], result: { status: 'completed', content: ['done'] } })
  const bindings = [parent, program(batch, 'child'), tool(async () => { effects++; return { isError: false, content: 'ok' } })]
  const { control } = await setup(bindings)
  const id = await control.start('main', undefined, ['echo', 'child'], { ...limits, calls: 4 })
  await control.pump()
  await control.pump()
  await flush()
  assert.equal(effects, 2)
  assert.equal(control.executions.filter(execution => execution.outcome?.status === 'failed').length, 1)
  await control.cancel(id)
  assert.ok(control.executions.every(execution => execution.outcome !== null))
  await control.close()

  const broaden = await setup([program(() => ({ state: 'waiting', consume: [], calls: [{ target: 'child', permissions: ['echo'] }] })), ...bindings.slice(1)])
  const denied = await broaden.control.start('main', undefined, ['child'], limits)
  await broaden.control.pump()
  assert.equal(broaden.control.view(denied).calls[0]!.outcome!.status, 'failed')
  assert.equal(broaden.control.executions.length, 1)
  await broaden.control.close()
})

test('a child with limits of its own has its own allowance, bounded by the caller and closed alone', async t => {
  // The parent spends one call on each child; children spend from their own allowance.
  const observed: Record<string, { calls: number; steps: number }[]> = {parent: [], child: []}
  const bindings = [program(({ state, results, budget }) => {
    observed.parent!.push({calls: budget.calls, steps: budget.steps})
    return state === null
      ? { state: 'waiting', consume: [], calls: [{ target: 'child', permissions: ['echo'], limits: {calls: 3, steps: 6, concurrency: 1, timeout: 5000} },
        { target: 'child', permissions: ['echo'], limits: {calls: 1, steps: 6, concurrency: 1, timeout: 5000} }] }
      : { state: 'done', consume: results.map(r => r.id), calls: [], result: { status: 'completed', content: results.map(r => r.outcome.status).toSorted() } }
  }), program(({ state, results, budget }) => {
    observed.child!.push({calls: budget.calls, steps: budget.steps})
    // Two echo calls, then done: the second child has an allowance of one and fails on its own.
    return state === null ? { state: 'waiting', consume: [], calls: [{ target: 'echo' }, { target: 'echo' }] }
      : { state: 'done', consume: results.map(r => r.id), calls: [], result: { status: 'completed', content: ['ok'] } }
  }, 'child'), tool(async () => ({ isError: false, content: 'ok' }))]
  const first = await setup(bindings)
  const id = await first.control.start('main', undefined, ['child', 'echo'], { ...limits, calls: 5 })
  await first.control.pump()
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  // Accounting is rebuilt from the recorded allowance of each execution.
  const restored = await setup(bindings, new MemoryStore(records))
  t.after(() => restored.control.close())
  const outcome = await restored.control.run(id)
  assert.deepEqual(outcome, { status: 'completed', content: ['completed', 'failed'] }, 'Results arrive in settlement order; the statuses are sorted')
  const view = restored.control.view(id)
  assert.deepEqual(observed.parent!.map(b => b.calls), [5, 3], 'The parent paid one call per child and nothing for their work')
  assert.deepEqual(observed.child![0], {calls: 3, steps: 6}, 'The first child observes its own allowance')
  const children = view.calls.map(call => restored.control.view(call.childId!))
  assert.equal(children[0]!.allowance, children[0]!.id)
  assert.equal(children[0]!.limits.calls, 3)
  assert.ok(children[0]!.limits.deadline <= view.limits.deadline, 'A child deadline never exceeds the caller deadline')
  assert.match(String((await restored.control.outcome(children[1]!.outcome!)).content), /Shared call allowance exhausted/)
  assert.equal(children[1]!.outcome!.status, 'failed')
  assert.equal(view.outcome!.status, 'completed', 'A child allowance ends only its own subtree')
  // Declared limits are maxima: a child never receives more than its caller has.
  const greedy = await setup([program(({state, results}) => state === null
    ? { state: 'waiting', consume: [], calls: [{ target: 'child', permissions: ['echo'], limits: {calls: 21, steps: 999, concurrency: 9, timeout: 5000} }] }
    : { state: 'done', consume: results.map(r => r.id), calls: [], result: { status: 'completed', content: [] } }), ...bindings.slice(1)])
  t.after(() => greedy.control.close())
  const clamped = await greedy.control.start('main', undefined, ['child', 'echo'], limits)
  await greedy.control.pump()
  const grandchild = greedy.control.view(greedy.control.view(clamped).calls[0]!.childId!)
  assert.deepEqual({calls: grandchild.limits.calls, steps: grandchild.limits.steps, concurrency: grandchild.limits.concurrency}, {calls: 20, steps: 20, concurrency: 4})
  assert.throws(() => childLimits({calls: 1, steps: 1, concurrency: 1, timeout: 0}, limits, 0), /Invalid child timeout limit/)
  assert.throws(() => childLimits({calls: 1, steps: 1, concurrency: 1, timeout: 5, extra: 1} as never, limits, 0), /Invalid child limits/)
})

// Until 2026-10-16 recovery finished such work as failed. A missing exact
// program now leaves it waiting (tests/control-recovery.test.ts); a changed
// implementation is still never substituted for the recorded one.
test('recovery never substitutes a changed program binding', async () => {
  let substituted = 0
  const initial = await setup([program(batch), tool(async () => ({ isError: false, content: 'ok' }))])
  const id = await initial.control.start('main', undefined, ['echo'], limits)
  const records = await Array.fromAsync(initial.store.read())
  await initial.control.close()
  const changed = await setup([{ ...program(input => {substituted++; return batch(input)}), version: '2' },
    tool(async () => ({ isError: false, content: 'ok' }))], new MemoryStore(records))
  await changed.control.pump()
  assert.equal(changed.control.view(id).outcome, null)
  assert.equal(changed.control.view(id).steps, 0)
  changed.clock.time = limits.deadline
  assert.equal((await changed.control.run(id)).status, 'deadline')
  assert.equal(substituted, 0)
  await changed.control.close()
})

test('admitted arguments and definitions are frozen snapshots; absent, null and empty input differ', async () => {
  const data = { text: 'original' }
  let supplied: unknown
  const binding = { id: 'object-tool', version: '1', tool: {
    definition: { name: 'object-tool', description: 'Inspect an object', input: { type: 'object' as const, properties: { text: { type: 'string' as const } }, required: ['text'], additionalProperties: false } },
    async execute(args: unknown) { supplied = args; return { isError: false, content: 'ok' } },
  } }
  const main = program(() => ({ state: 'waiting', consume: [], calls: [{ target: 'object-tool', args: data }] }))
  const { control } = await setup([main, binding])
  const absent = await control.start('main', undefined, ['object-tool'], limits)
  const empty = await control.start('main', '', ['object-tool'], limits)
  assert.notEqual(control.view(absent).input, control.view(empty).input)
  const explicitNull = await control.start('main', null, ['object-tool'], limits)
  assert.notEqual(control.view(explicitNull).input, control.view(absent).input)
  assert.notEqual(control.view(explicitNull).input, control.view(empty).input)
  await control.pump()
  data.text = 'changed outside'
  assert.deepEqual(supplied, { text: 'original' })
  assert.equal(Object.isFrozen(supplied), true)
  await flush()
  await control.close()
})

test('start receipts distinguish absent origin from explicit null before and after reopening', async t => {
  const bindings = [program(() => ({state: null, consume: [], calls: [], result: {status: 'completed', content: []}}))]
  let owner = await setup(bindings)
  t.after(() => owner.control.close())
  const absent = await owner.control.start('main', undefined, [], limits, 'absent-origin')
  const explicit = await owner.control.start('main', undefined, [], limits, 'null-origin', null)
  for (const reopen of [false, true]) {
    if (reopen) {
      const records = await Array.fromAsync(owner.store.read())
      await owner.control.close()
      owner = await setup(bindings, new MemoryStore(records))
    }
    assert.equal(await owner.control.start('main', undefined, [], limits, 'absent-origin'), absent)
    assert.equal(await owner.control.start('main', undefined, [], limits, 'null-origin', null), explicit)
    await assert.rejects(owner.control.start('main', undefined, [], limits, 'absent-origin', null), /Conflicting start request identity/)
    await assert.rejects(owner.control.start('main', undefined, [], limits, 'null-origin'), /Conflicting start request identity/)
    assert.equal(Object.hasOwn(owner.control.view(absent), 'origin'), false)
    assert.equal(owner.control.view(explicit).origin, null)
  }
})

test('an effect whose result fails to persist remains unknown after restart', async () => {
  let effects = 0
  const store = new FaultStore()
  let finish!: (result: ToolResult) => void
  const bindings = [program(single), tool(() => {
    effects++
    return new Promise(resolve => { finish = resolve })
  })]
  const first = await setup(bindings, store, undefined, 1)
  const id = await first.control.start('main', undefined, ['echo'], limits)
  await first.control.pump()
  store.failAt = first.history.revision
  finish({ isError: false, content: 'external effect completed' })
  await flush()
  const records = await Array.fromAsync(store.read())
  await first.control.close()
  const second = await setup(bindings, new MemoryStore(records), undefined, 1)
  await second.control.pump()
  assert.equal(second.control.view(id).calls[0]!.outcome!.status, 'unknown')
  assert.equal(effects, 1)
  // The uncertain effect keeps its reservation of the sole machine slot.
  const other = await second.control.start('main', undefined, ['echo'], limits)
  await second.control.pump()
  assert.equal(second.control.view(other).calls[0]!.dispatched, false)
  await second.control.close()
})

test('one step dispatches every call together under a ceiling of two, whatever the tools are', {timeout: 20_000}, async t => {
  // The retained conversation allowance and machine capacity of the reported
  // machine are both two; the step proposes three remote and three local calls.
  const server = createServer((_request, response) => { setTimeout(() => response.end('remote'), 400) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  const durations: number[] = []
  let active = 0, peak = 0
  const timed = (work: () => Promise<string>): Tool['execute'] => async () => {
    const started = performance.now()
    peak = Math.max(peak, ++active)
    try { return { isError: false, content: await work() } }
    finally { active--; durations.push(performance.now() - started) }
  }
  const remote = tool(timed(async () => (await fetch(url)).text()), 'remote')
  const local = tool(timed(async () => {
    await promisify(execFile)(process.execPath, ['-e', 'setTimeout(() => {}, 400)'])
    return 'local'
  }), 'local')
  const main = program(({ state, results }) => state === null
    ? { state: [], consume: [], calls: [0, 1, 2].flatMap(() => [{ target: 'remote' }, { target: 'local' }]) }
    : { state: [], consume: results.map(result => result.id), calls: [],
      result: { status: 'completed', content: results.map(result => String(result.outcome.content)).toSorted() } })
  const { control } = await setup([main, remote, local], undefined, undefined, 2)
  t.after(() => control.close())
  const started = performance.now()
  const id = await control.start('main', undefined, ['remote', 'local'], { ...limits, concurrency: 2 })
  assert.deepEqual(await control.run(id), { status: 'completed', content: ['local', 'local', 'local', 'remote', 'remote', 'remote'] })
  const elapsed = performance.now() - started
  assert.equal(peak, 6, 'Every call of the step is in flight at once')
  assert.ok(elapsed < 2 * Math.max(...durations), `The step takes about its slowest call (${Math.round(elapsed)} ms), not the sum`)
})

test('the ceiling bounds executions holding work: another execution of the allowance waits while one execution keeps its calls together', async t => {
  const releases: (() => void)[] = []
  const hold = tool(async (_args, call) => {
    await new Promise<void>(resolve => { releases.push(resolve); call.signal.addEventListener('abort', () => resolve(), { once: true }) })
    return { isError: false, content: 'held' }
  }, 'hold')
  const child = program(({ state, results }) => state === null
    ? { state: [], consume: [], calls: [{ target: 'hold' }, { target: 'hold' }] }
    : { state: [], consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: ['child'] } }, 'child')
  const main = program(({ state, results }) => state === null
    ? { state: [], consume: [], calls: [{ target: 'child', permissions: ['hold'] }, { target: 'child', permissions: ['hold'] }] }
    : { state: [], consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: ['main'] } })
  const { control } = await setup([main, child, hold])
  t.after(() => control.close())
  const id = await control.start('main', undefined, ['child', 'hold'], { ...limits, concurrency: 1 })
  await control.pump()
  await control.pump()
  const children = control.view(id).calls.map(call => control.view(call.childId!))
  const dispatched = () => children.map(view => control.view(view.id).calls.filter(call => call.dispatched).length)
  assert.deepEqual(dispatched(), [2, 0], 'One child holds both of its calls; its sibling waits for the shared ceiling')
  for (const release of releases.splice(0)) release()
  await flush()
  await control.pump()
  assert.deepEqual(dispatched(), [2, 2], 'The waiting child is admitted with all of its calls once the first releases')
  for (const release of releases.splice(0)) release()
  assert.deepEqual(await control.run(id), { status: 'completed', content: ['main'] })
})

test('live attempts stay within the History queue that records their outcomes, so a cancellation burst cannot stop Control', async t => {
  let active = 0, peak = 0
  const hold = tool((_args, call) => new Promise((_resolve, reject) => {
    peak = Math.max(peak, ++active)
    call.signal.addEventListener('abort', () => { active--; reject(new Error('Aborted by cancellation')) }, { once: true })
  }), 'hold')
  const echo = tool(async () => ({ isError: false, content: 'ok' }))
  const main = program(({ state, results }) => state === null
    ? { state: [], consume: [], calls: Array.from({ length: 300 }, () => ({ target: 'hold' })) }
    : { state: [], consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: [] } })
  const after = program(single, 'after')
  const { control, history } = await setup([main, after, hold, echo])
  t.after(() => control.close())
  const id = await control.start('main', undefined, ['hold'], { ...limits, calls: 300 })
  await control.pump()
  assert.equal(peak, history.capacity / 2, 'One step beyond the recording queue dispatches only what can be recorded')
  await control.cancel(id)
  for (let pass = 0; pass < 8; pass++) await flush()
  assert.equal(active, 0)
  assert.equal(control.available, true, 'Every late observation found History admission')
  assert.equal(control.view(id).calls.filter(call => call.dispatched).length, history.capacity / 2)
  assert.deepEqual(await control.run(await control.start('after', undefined, ['echo'], limits)), { status: 'completed', content: [] })
})

test('reentrant admission waits until the current transition has committed and published', async () => {
  let mutate!: () => void
  let childStart: Promise<string> | undefined
  let effects = 0
  const child = program(() => ({ state: 'done', consume: [], calls: [], result: { status: 'completed', content: [] } }), 'child')
  const main = program(() => { mutate(); return { state: 'waiting', consume: [], calls: [{ target: 'echo' }] } })
  const { control, history } = await setup([main, child, tool(async () => { effects++; return { isError: false, content: 'ok' } })])
  const id = await control.start('main', undefined, ['echo'], limits)
  mutate = () => { childStart = control.start('child', undefined, [], limits) }
  await control.pump()
  const childId = await childStart!
  const stepped = history.commits.find(commit => commit.events.some(event => (event as { type: string; executionId: string }).type === 'execution.stepped'
    && (event as { executionId: string }).executionId === id))!
  const started = history.commits.find(commit => commit.events.some(event => (event as { executionId: string }).executionId === childId))!
  assert.ok(stepped.sequence < started.sequence)
  assert.equal(control.view(id).calls.length, 1)
  assert.equal(effects, 1)
  await control.close()
})

test('reconstruction rejects values introduced after the event that claims to have seen them', async () => {
  const bindings = [program(batch)]
  const first = await setup(bindings)
  // The envelopes and hashes are valid; the causal value reference is not.
  const value = 'future input'
  const futureAddress = address(value)
  await first.history.commit(1, [{ type: 'execution.started', executionId: 'root', rootId: 'root', at: 1_000,
    target: { id: 'main', version: '1', kind: 'step', definition: { name: 'main', description: 'Test program' } },
    input: futureAddress, parentCallId: null, permissions: [], limits }])
  await first.history.commit(2, [{ type: 'execution.stepped', executionId: 'root', at: 1_001,
    state: futureAddress, consume: [], calls: [] }], [value])
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  await assert.rejects(async () => await setup(bindings, new MemoryStore(records)), /not yet committed/)
})
