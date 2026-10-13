import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ProcessTransport} from '../components/mcp/transport.ts'
import {MCPConnectionResource} from '../components/mcp/resource.ts'
import type {ServiceIOUse} from '../machine/services.ts'
import {setImmediate} from 'node:timers/promises'
import {httpMCP, originalSchema} from './fixtures/mcp.ts'

function pendingAcquisition() {
  const acquired = Promise.withResolvers<AbortSignal>(), pending = Promise.withResolvers<ServiceIOUse>()
  return {acquired: acquired.promise, release: pending.reject,
    acquire(signal: AbortSignal) {
      acquired.resolve(signal)
      signal.addEventListener('abort', () => pending.reject(signal.reason), {once: true})
      if (signal.aborted) pending.reject(signal.reason)
      return pending.promise
    }}
}

test('stdio close cancels pending Services acquisition before joining start', {timeout: 3000}, async t => {
  const pending = pendingAcquisition(), transport = new ProcessTransport(pending.acquire)
  let closed = 0; transport.onclose = () => {closed++}
  t.after(() => pending.release(new Error('Witness cleanup')))
  const starting = transport.start(), failed = assert.rejects(starting, /abort/i)
  const signal = await pending.acquired
  await transport.close(); await failed
  assert.equal(signal.aborted, true)
  await transport.close()
  assert.equal(closed, 1)
})

for (const end of ['close', 'cancel'] as const) test(`MCP ${end} reaches the actual acquisition while SDK connect is pending`, {timeout: 3000}, async t => {
  const pending = pendingAcquisition(), abort = new AbortController()
  const resource = new MCPConnectionResource('controlled', 'stdio', {id: 'stdio', transport: 'stdio', command: 'owned-service', tools: []},
    pending.acquire, {version: 'empty', use: async () => {throw new Error('No secret was configured')}}, fetch,
    async () => {throw new Error('No result exists before transport acquisition')})
  t.after(async () => {pending.release(new Error('Witness cleanup')); await resource.close()})
  const opening = resource.open(abort.signal), failed = assert.rejects(opening, /abort|closed/i)
  const signal = await pending.acquired
  if (end === 'close') await resource.close()
  else abort.abort()
  await failed; await resource.close()
  assert.equal(signal.aborted, true)
  assert.equal(resource.connected, false)
})

test('expired catalog is withdrawn from local selection without making model reads perform IO', async t => {
  const f = await httpMCP(t)
  assert.ok('tool' in f.binding)
  assert.ok(f.binding.tool.catalog!.list().length)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 120000)
  assert.deepEqual(f.binding.tool.catalog!.list(), [])
  assert.deepEqual(f.binding.tool.catalog!.list(), [])
  assert.equal(f.observed.lists, 1)
})

test('a live connection refreshes an expired catalog without Tool calls and clears maintenance at close', {timeout: 5000}, async t => {
  const f = await httpMCP(t), resource = f.mcp.resources[0]!
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  t.mock.timers.enable({apis: ['setTimeout']})
  try {
    resource.invalidate(); await resource.discover(t.signal)
    f.setTools([{name: 'replacement', description: 'New operation', inputSchema: originalSchema, annotations: {readOnlyHint: true, idempotentHint: true}}])
    const before = f.observed.lists
    now += 60001; t.mock.timers.tick(60001)
    for (let poll = 0; poll < 1000 && !resource.catalog; poll++) await setImmediate()
    assert.deepEqual(resource.catalog?.tools.map(tool => tool.name), ['replacement'])
    assert.equal(f.observed.lists, before + 1)
    await f.mcp.close()
    now += 120000; t.mock.timers.tick(120000)
    await setImmediate()
    assert.equal(f.observed.lists, before + 1, 'Closed owner cannot keep refreshing')
    assert.equal(resource.catalog, undefined)
  } finally {t.mock.timers.reset()}
})
