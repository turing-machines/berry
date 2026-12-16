import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {ProcessTransport} from '../adapters/mcp/transport.ts'
import {MCPConnection} from '../adapters/mcp/resource.ts'
import type {ProcessHandle} from '../adapters/process/contract.ts'
import {setImmediate} from 'node:timers/promises'
import {mcpPeer} from './fixtures/mcp-peer.ts'

async function catalogPeer(t: TestContext) {
  let name = 'original', lists = 0
  const resource = await mcpPeer(t, async (req, res) => {
    if (req.method !== 'POST') {res.writeHead(405).end(); return}
    let body = ''
    for await (const part of req) body += part
    const message = JSON.parse(body)
    const result = message.method === 'server/discover'
      ? {resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: {tools: {}}, serverInfo: {name: 'fixture', version: '1'}}
      : (lists++, {resultType: 'complete', tools: [{name, inputSchema: {type: 'object'}}], ttlMs: 60000, cacheScope: 'private'})
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
  })
  await resource.open(t.signal)
  await resource.discover(t.signal)
  return {resource, lists: () => lists, replace() {name = 'replacement'}}
}

function pendingAcquisition() {
  const acquired = Promise.withResolvers<AbortSignal>(), pending = Promise.withResolvers<ProcessHandle>()
  return {acquired: acquired.promise, release: pending.reject,
    acquire(signal: AbortSignal) {
      acquired.resolve(signal)
      signal.addEventListener('abort', () => pending.reject(signal.reason), {once: true})
      if (signal.aborted) pending.reject(signal.reason)
      return pending.promise
    }}
}

test('stdio close cancels pending process acquisition before joining start', {timeout: 3000}, async t => {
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
  const resource = new MCPConnection({id: 'stdio', transport: 'stdio', command: 'owned-process', tools: []},
    {scope: 'fixture/stdio', stdio: pending.acquire})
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
  const f = await catalogPeer(t)
  assert.ok(f.resource.observed?.length)
  const now = performance.now()
  t.mock.method(performance, 'now', () => now + 120000)
  assert.equal(f.resource.observed, undefined)
  assert.equal(f.resource.observed, undefined)
  assert.equal(f.lists(), 1)
})

test('a live connection refreshes an expired catalog without Tool calls and clears maintenance at close', {timeout: 5000}, async t => {
  const f = await catalogPeer(t), resource = f.resource
  let now = performance.now()
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({apis: ['setTimeout']})
  try {
    resource.invalidate(); await resource.discover(t.signal)
    f.replace()
    const before = f.lists()
    now += 60001; t.mock.timers.tick(60001)
    while (!resource.observed) await setImmediate(undefined, {signal: t.signal})
    assert.deepEqual(resource.observed?.map(({tool}) => tool.name), ['replacement'])
    assert.equal(f.lists(), before + 1)
    await resource.close()
    now += 120000; t.mock.timers.tick(120000)
    await setImmediate()
    assert.equal(f.lists(), before + 1, 'Closed owner cannot keep refreshing')
    assert.equal(resource.observed, undefined)
  } finally {t.mock.timers.reset()}
})
