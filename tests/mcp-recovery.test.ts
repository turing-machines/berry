import {test} from 'node:test'
import assert from 'node:assert/strict'
import {httpMCP, operation} from './fixtures/mcp.ts'
import {Bindings} from '../machine/control/bindings.ts'
import type {Tool} from '../machine/control/tool.ts'

function restored(f: Awaited<ReturnType<typeof httpMCP>>, target: ReturnType<typeof operation>['target']): Tool {
  const selected = new Bindings([f.binding]).get(target)
  assert.ok(selected && 'tool' in selected.implementation)
  return selected.implementation.tool
}

test('Control retries transient metadata faults after explicit invalidation without duplicating an effect', async t => {
  for (const failure of ['socket', '503', '429'] as const) await t.test(failure, async t => {
    const f = await httpMCP(t), target = operation(f.binding, 'generate').target
    let fail = true
    f.intercept((message, response) => {
      if (message.method !== 'tools/list' || !fail) return false
      fail = false
      if (failure === 'socket') response.destroy()
      else response.writeHead(Number(failure), {'retry-after': '0'}).end()
      return true
    })
    f.mcp.resources[0]!.invalidate()
    const result = await f.run(target)
    assert.equal(result.result.status, 'completed', JSON.stringify(result.result))
    assert.equal(f.observed.effects, 1)
    assert.equal(result.view.calls[0]!.attempts!.length, 1)
  })
})

test('lost effect replies remain fenced after restart; only supplying-component-qualified reads retry', async t => {
  const f = await httpMCP(t), original = operation(f.binding, 'generate'), call = {id: 'lost', signal: t.signal}
  let fail = true
  f.intercept((message, response) => {if (message.method !== 'tools/call' || !fail) return false; fail = false; response.destroy(); return true})
  await assert.rejects(original.tool.execute({value: 'ok'}, call), /effects may have occurred/)
  assert.equal(f.observed.effects, 1)
  await f.reopen()
  await assert.rejects(restored(f, original.target).recover!({value: 'ok'}, call), /effects may have occurred/)
  assert.equal(f.observed.effects, 1)
  fail = true
  const read = await f.run(operation(f.binding, 'inspect').target)
  assert.equal(read.result.status, 'completed', JSON.stringify(read.result))
  assert.equal(f.observed.reads, 2); assert.equal(read.view.calls[0]!.attempts!.length, 1)
  assert.equal(f.observed.effects, 1, 'Server annotations do not authorize replaying generation')
})

test('retained results bypass a closed transport and reject changed input without IO', async t => {
  const f = await httpMCP(t), original = operation(f.binding, 'generate'), call = {id: 'retained', signal: t.signal}
  const result = await original.tool.execute({value: 'original'}, call)
  await f.mcp.resources[0]!.close()
  const counts = {...f.observed}
  assert.deepEqual(await original.tool.recover!({value: 'original'}, call), result)
  assert.deepEqual(f.observed, counts)
  await assert.rejects(original.tool.execute({value: 'different'}, call), /retained input/)
  await f.reopen()
  const afterActivation = {...f.observed}
  assert.deepEqual(await restored(f, original.target).recover!({value: 'original'}, call), result)
  assert.deepEqual(f.observed, afterActivation)
})

test('lost State acknowledgements preserve one dispatch and one original result', async t => {
  const f = await httpMCP(t), lost = new Set<string>()
  f.onSave(async (stage, value) => {
    const phase = (value as {phase: string}).phase
    if (stage === 'after' && !lost.has(phase)) {lost.add(phase); throw new Error('Controlled lost State acknowledgement')}
  })
  const result = await f.call('generate', {value: 'ok'}, {id: 'state-loss'})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual([...lost], ['dispatched', 'complete'])
  assert.equal(f.observed.effects, 1)
  f.onSave()
  assert.deepEqual(await f.call('generate', {value: 'ok'}, {id: 'state-loss'}), result)
  assert.equal(f.observed.effects, 1)
})

test('refused intent admission sends nothing; recovery can complete the original unadmitted operation', async t => {
  const f = await httpMCP(t), selected = operation(f.binding, 'generate'), call = {id: 'unadmitted', signal: t.signal}
  f.onSave(async stage => {if (stage === 'before') throw new Error('Controlled State refusal')})
  await assert.rejects(selected.tool.execute({value: 'ok'}, call), /effects may have occurred/)
  assert.equal(f.observed.effects, 0)
  f.onSave(); await f.reopen()
  assert.equal((await restored(f, selected.target).recover!({value: 'ok'}, call))?.isError, false)
  assert.equal(f.observed.effects, 1)
})

test('restoration cannot cross changed catalogs, credentials or HTTP sessions', async t => {
  for (const changed of ['catalog', 'credential', 'session'] as const) await t.test(changed, async t => {
    const f = await httpMCP(t)
    if (changed === 'session') {f.observed.session = 'original-session'; await f.mcp.reconnect('remote')}
    const original = operation(f.binding, 'generate')
    if (changed === 'catalog') f.observed.changed = true
    if (changed === 'credential') await f.vault.set('AUTH', 'replacement-credential', ['mcp:' + f.url])
    if (changed === 'session') f.observed.session = 'replacement-session'
    await f.reopen()
    const result = await restored(f, original.target).execute({value: 'ok'}, {id: 'stale', signal: t.signal})
    assert.equal(result.isError, true); assert.match(JSON.stringify(result), /catalog changed/)
    assert.equal(f.observed.effects, 0); assert.equal(result.retry, undefined)
  })
})

test('invalid arguments and permanent metadata denial do not consume retry attempts or dispatch effects', async t => {
  const f = await httpMCP(t), target = operation(f.binding, 'generate').target
  const invalid = await f.run(target, {value: 'x'})
  assert.equal(invalid.result.status, 'failed'); assert.equal(f.observed.effects, 0)
  for (const status of [401, 403]) {
    f.intercept((message, response) => {if (message.method !== 'tools/list') return false; response.writeHead(status).end(); return true})
    f.mcp.resources[0]!.invalidate()
    const result = await f.run(target)
    assert.equal(result.result.status, 'failed')
    assert.equal(result.view.calls[0]!.attempts?.length ?? 0, 0)
    assert.equal(f.observed.effects, 0)
    f.intercept(); await f.mcp.open()
  }
})

test('unrepresentable Retry-After cannot shorten the provider wait', async t => {
  const f = await httpMCP(t), target = operation(f.binding, 'inspect').target
  f.intercept((message, response) => {if (message.method !== 'tools/list') return false; response.writeHead(429, {'retry-after': '9'.repeat(400)}).end(); return true})
  f.mcp.resources[0]!.invalidate()
  const result = await f.run(target)
  assert.equal(result.result.status, 'failed'); assert.equal(result.view.calls[0]!.attempts?.length ?? 0, 0)
  assert.equal(f.observed.reads, 0)
})
