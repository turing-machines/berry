import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout} from 'node:timers/promises'
import {httpMCP, stdioMCP, operation, payload, originalSchema} from './fixtures/mcp.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {toolSchema} from '../adapters/models/format.ts'
import {Memory, references} from '../machine/memory/memory.ts'
import {availableTools} from '../native/tools.ts'
import type {Tool} from '../machine/control/tool.ts'
import {isObject} from '../utils/object.ts'
import {address, encode} from '../machine/memory/value.ts'
import {catalogTools} from '../native/content.ts'

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 10000
  while (!await check()) {if (Date.now() > end) throw new Error('Observation deadline'); await setTimeout(10)}
}

test('only a granted supplier joins its initial acquisition; cancellation closes that same connection', async t => {
  const f = await httpMCP(t), entered = Promise.withResolvers<void>()
  f.intercept(message => {if (message.method !== 'initialize') return false; entered.resolve(); return true})
  const opening = f.reopen()
  await entered.promise
  let selected = false
  const available = availableTools(new Bindings([f.mcp.scope('resource', ['remote'])]).implementations)
  const selection = available(['resource']).finally(() => {selected = true})
  void selection.catch(() => {})
  assert.deepEqual(await available([]), [], 'Unrelated authority does not wait for the remote handshake')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(selected, false)
  await f.mcp.close()
  await opening
  await assert.rejects(selection, /abort|closed/i)
  assert.equal(f.observed.initializations, 2, 'Joining readiness never initiates another connection')
  assert.equal(f.observed.effects, 0)
})

test('first catalog selection waits for complete original schemas without another discovery', async t => {
  const f = await httpMCP(t), entered = Promise.withResolvers<void>()
  let release!: () => void
  f.intercept((message, response) => {
    if (message.method !== 'tools/list') return false
    release = () => response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id,
      result: {tools: [{name: 'original', description: 'Original remote schema', inputSchema: originalSchema}]}}))
    entered.resolve(); return true
  })
  const opening = f.reopen()
  await entered.promise
  let selected = false
  const selection = availableTools(new Bindings([f.mcp.scope('resource', ['remote'])]).implementations)(['resource']).then(entries => {selected = true; return entries})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(selected, false)
  release(); await opening
  const entries = await selection
  assert.deepEqual(entries.map(entry => entry.target.definition.name), ['original'])
  assert.deepEqual(toolSchema(entries[0]!.target.definition), originalSchema)
  assert.equal(f.observed.initializations, 2)
  assert.equal(f.observed.lists, 2)
  assert.equal(f.observed.effects, 0)
})

test('a per-request vocabulary offers ready tools now and the pending catalog once it is discovered', async t => {
  const f = await httpMCP(t), entered = Promise.withResolvers<void>()
  let release!: () => void
  f.intercept((message, response) => {
    if (message.method !== 'tools/list') return false
    release = () => response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id,
      result: {tools: [{name: 'original', description: 'Original remote schema', inputSchema: originalSchema}]}}))
    entered.resolve(); return true
  })
  const opening = f.reopen()
  await entered.promise
  const local = {id: 'local', version: '1', tool: {definition: {name: 'local', description: 'Ready local operation'},
    execute: async () => ({isError: false, content: null})}}
  const available = availableTools(new Bindings([f.mcp.scope('resource', ['remote']), local]).implementations)
  assert.deepEqual((await available(['resource', 'local'], false, false)).map(entry => entry.target.id), ['local'],
    'A pending catalog neither delays nor fails the ready tools')
  release(); await opening
  assert.deepEqual((await available(['resource', 'local'], false, false)).map(entry => entry.operation ?? entry.target.id), ['remote/original', 'local'])
  assert.equal(f.observed.lists, 2, 'Listing current tools never starts another discovery')
  assert.equal(f.observed.effects, 0)
})

test('activation warms one complete catalog; selection and calls reuse original schemas without discovery choreography', async t => {
  const f = await httpMCP(t), owner = new Bindings([f.binding])
  assert.deepEqual(f.observed, {initializations: 1, lists: 1, effects: 0, reads: 0, session: '', changed: false})
  const available = availableTools([f.binding])
  const call = {id: 'select', signal: t.signal, permissions: ['resource']}
  const entry = catalogTools(await available(['resource']), new Map()).find(item => item.target.definition.name === 'generate')!
  assert.equal(entry.name, 'generate')
  assert.deepEqual(toolSchema(entry.target.definition), originalSchema)
  assert.deepEqual(references(entry.target), [], 'Foreign schema references are not machine graph edges')
  assert.doesNotThrow(() => new Memory().put(entry.target))
  const resolved = owner.get(entry.target)!
  assert.ok('tool' in resolved.implementation)
  await assert.rejects(resolved.implementation.tool.execute({value: 'x'}, call), /fewer than 2|shorter than 2/)
  assert.equal(f.observed.effects, 0)
  const result = await resolved.implementation.tool.execute({value: 'valid'}, {...call, id: 'invoke'})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(payload(result), {value: 'valid'})
  assert.equal(f.observed.lists, 1)
  assert.equal(f.observed.effects, 1)
  assert.deepEqual(await available([]), [])
  assert.equal(f.observed.lists, 1, 'Denied selection cannot perform IO')
  const control = await f.run(entry.target)
  assert.equal(control.result.status, 'completed', JSON.stringify(control.result))
  assert.equal(f.observed.effects, 2, 'Control admits the original contract under the existing provider grant')
})

test('retained MCP calls use their captured label without replacing the original operation or read', async t => {
  const f = await httpMCP(t), current = operation(f.binding, 'generate')
  const definition = {...current.target.definition, name: 'mcp_' + address(['remote', 'generate']).slice(7, 39)}
  const target = {...current.target, definition}, owner = new Bindings([f.binding])
  const before = encode(target)
  const resolved = owner.get(target)!
  assert.ok('tool' in resolved.implementation)
  const run = await f.run(target, {value: 'original operation'})
  assert.equal(run.result.status, 'completed')
  assert.deepEqual(payload({isError: false, content: run.result.content}), {value: 'original operation'})
  assert.equal(f.observed.effects, 1)
  const recorded = run.view.calls.find(call => call.target?.id === target.id)!
  assert.deepEqual(recorded.target, target)
  await f.reopen()
  const observation = await f.machine.queries.observe(run.id, {signal: t.signal, details: false})
  const call = observation.calls.find(call => call.name === definition.name)!
  assert.equal(call.title, 'generate', 'Activity reads the original title after restart without renaming History')
  assert.deepEqual(f.machine.inspect(run.id).calls.find(call => call.target?.id === target.id)!.target, target)
  assert.equal(encode(target), before, 'The original Target is not rewritten')
})

test('catalog invalidation refuses a stale captured contract before effects; fresh selection uses the new schema', async t => {
  const f = await httpMCP(t), original = operation(f.binding, 'generate')
  f.observed.changed = true
  f.mcp.resources[0]!.invalidate()
  const refused = await original.tool.execute({value: 'valid'}, {id: 'stale', signal: t.signal})
  assert.equal(refused.isError, true); assert.match(JSON.stringify(refused), /catalog changed/)
  assert.equal(f.observed.effects, 0); assert.equal(f.observed.lists, 2)
  const updated = operation(f.binding, 'generate')
  assert.notEqual(updated.target.selection, original.target.selection)
  assert.equal((await updated.tool.execute({value: 'valid'}, {id: 'fresh', signal: t.signal})).isError, false)
  assert.equal(f.observed.lists, 2)
})

test('unrelated catalog changes preserve the selected operation and local metadata pages perform no network IO', async t => {
  const f = await httpMCP(t), original = operation(f.binding, 'generate')
  f.setTools(['generate', 'inspect', 'other_read', ...Array.from({length: 38}, (_, index) => 'extra_' + index)].map(name => ({
    name, description: 'Original operation', inputSchema: originalSchema, annotations: {readOnlyHint: true, idempotentHint: true}})))
  f.mcp.resources[0]!.invalidate()
  assert.equal((await original.tool.execute({value: 'valid'}, {id: 'unchanged-contract', signal: t.signal})).isError, false)
  assert.equal(operation(f.binding, 'generate').target.selection, original.target.selection)
  const selected = await availableTools([f.binding])(['resource'])
  const seen = new Set(selected.map(item => item.target.selection))
  assert.equal(seen.size, 41); assert.equal(f.observed.lists, 2)
})

test('unsupported or substituted schemas fail before effects and invalid output retains the original result', async t => {
  const f = await httpMCP(t), original = operation(f.binding, 'generate')
  const forged = {...original.target.definition, description: 'Substituted instructions'}
  assert.ok('tool' in f.binding)
  const selected = f.binding.tool.catalog!.resolve(original.target.selection!, forged)!
  assert.equal((await selected.execute({value: 'valid'}, {id: 'forged', signal: t.signal})).isError, true)
  assert.equal(f.observed.effects, 0)
  f.setTools([{name: 'generate', description: 'Original operation', annotations: {readOnlyHint: false, idempotentHint: false},
    inputSchema: {type: 'object', $ref: 'https://foreign.invalid/unresolvable'} as any}])
  f.mcp.resources[0]!.invalidate(); await f.mcp.resources[0]!.discover(t.signal)
  const invalid = operation(f.binding, 'generate')
  await assert.rejects(invalid.tool.execute({}, {id: 'unsupported', signal: t.signal}), /resolve reference/)
  assert.equal(f.observed.effects, 0)
  const local = await stdioMCP(t), binding = await local.start(), bad = operation(binding, 'bad_output')
  const call = {id: 'invalid-result', signal: t.signal}
  const result = await bad.tool.execute({}, call)
  assert.equal(result.isError, true); assert.match(JSON.stringify(result), /Complete invalid output evidence/)
  assert.deepEqual(await bad.tool.recover!({}, call), result)
  assert.equal(await readFile(join(local.root, 'effects'), 'utf8'), 'bad_output\n')
})

test('independent qualified reads overlap; cancelling one request leaves its peer and session usable', async t => {
  const f = await httpMCP(t), admitted = Promise.withResolvers<void>(), abort = new AbortController()
  f.intercept((message, _response) => {
    if (message.method !== 'tools/call' || message.params.name !== 'inspect') return false
    admitted.resolve(); return true
  })
  const first = f.call('inspect', {value: 'hold'}, {signal: abort.signal})
  await admitted.promise
  const peer = await f.call('other_read')
  assert.equal(peer.isError, false, JSON.stringify(peer)); assert.equal(f.observed.reads, 2)
  abort.abort()
  await assert.rejects(first)
  assert.equal(f.mcp.resources[0]!.connected, true)
  assert.equal((await f.call('other_read')).isError, false)
  assert.equal(f.observed.initializations, 1)
})

test('effects form barriers with session reads; requests beyond the bound wait for capacity instead of being refused', async t => {
  const f = await httpMCP(t), admitted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const held: (() => void)[] = []
  let reading = 0, peak = 0
  f.intercept((message, response) => {
    if (message.method !== 'tools/call') return false
    const reply = () => response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result: {content: []}}))
    if (message.params.name === 'generate') {admitted.resolve(); void release.promise.then(reply); return true}
    peak = Math.max(peak, ++reading)
    held.push(() => {reading--; reply()})
    return true
  })
  const effect = f.call('generate'); await admitted.promise
  const readers = Array.from({length: 10}, () => f.call('other_read'))
  await setTimeout(20)
  assert.equal(f.observed.reads, 0, 'Reads cannot race an operation that may mutate session context')
  release.resolve(); await effect
  await until(() => held.length === 8)
  await setTimeout(20)
  assert.equal(held.length, 8, 'At most eight requests are in flight; the others wait in arrival order')
  for (const reply of held.splice(0)) reply()
  await until(() => held.length === 2)
  for (const reply of held.splice(0)) reply()
  const results = await Promise.all(readers)
  assert.ok(results.every(result => !result.isError && result.retry === undefined), JSON.stringify(results))
  assert.equal(f.observed.reads, 10); assert.equal(peak, 8)
})

test('resident stdio activation uses Services, validates foreign schemas and restores without agent calls', {timeout: 30000}, async t => {
  const f = await stdioMCP(t), binding = await f.start(), original = operation(binding, 'echo')
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\n')
  const records = await f.services.list() as any[]
  assert.equal(records.length, 1); assert.equal(records[0]!.desired, 'running')
  assert.equal(records[0]!.temporary, undefined, 'A configured connection is a permanent service')
  const result = await original.tool.execute({value: 12}, {id: 'first', signal: t.signal})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(payload(result), {value: 12})
  const denied = (binding as {tool: Tool}).tool.catalog!.list().find(entry => entry.name.endsWith('/forbidden'))
  assert.equal(denied, undefined)
  await f.reopen()
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\nonce\n')
  const restored = new Bindings([f.mcp.scope('resource', ['local'])]).get(original.target)!
  assert.ok(restored && 'tool' in restored.implementation)
  const next = await restored.implementation.tool.execute({value: 15}, {id: 'after-restart', signal: t.signal})
  assert.equal(next.isError, false, JSON.stringify(next))
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\necho\n')
})

test('stdio list_changed invalidates exact contracts; crash restoration never replays an uncertain operation', {timeout: 30000}, async t => {
  const f = await stdioMCP(t), binding = await f.start(), echo = operation(binding, 'echo')
  const change = operation(binding, 'change')
  assert.equal((await change.tool.execute({}, {id: 'change', signal: t.signal})).isError, false)
  assert.equal((await echo.tool.execute({value: 12}, {id: 'stale', signal: t.signal})).isError, true)
  const uncertain = operation(binding, 'uncertain'), call = {id: 'uncertain', signal: t.signal}
  await assert.rejects(uncertain.tool.execute({}, call), /effects may have occurred/)
  await until(async () => (await readFile(join(f.root, 'launches'), 'utf8')).split('\n').length === 3)
  await until(() => f.mcp.resources[0]?.catalog !== undefined)
  await assert.rejects(uncertain.tool.recover!({}, call), /effects may have occurred/)
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'change\nuncertain\n')
  assert.equal((await f.services.list() as any[])[0]!.restarts, 1)
})

test('catalog refresh has identical semantics through management and Tool; stdio replacement is explicit', async t => {
  const f = await stdioMCP(t)
  await f.start()
  await f.mcp.refresh('local')
  assert.equal((await f.mcp.tool.execute({action: 'refresh', server: 'local'}, {id: 'refresh', signal: t.signal})).isError, false)
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\n', 'Refreshing metadata never relaunches the process')
  await f.mcp.reconnect('local')
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\nonce\n')
  assert.ok(f.mcp.resources[0]?.catalog)
})

test('MCP releases exact uses after Services shutdown without issuing a second management stop', async t => {
  const f = await stdioMCP(t)
  await f.start()
  const connected = await f.mcp.tool.execute({action: 'connect', configuration: {id: 'temporary', transport: 'stdio',
    command: process.execPath, args: [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))], tools: ['echo']}}, {id: 'temporary', signal: t.signal})
  assert.equal(connected.isError, false)
  await f.services.close()
  await f.mcp.close()
  const records = await f.services.list()
  assert.equal(records.filter(service => isObject(service) && service.temporary !== true).length, 1, 'Only the configured connection is a service; the one opened by a call is temporary')
  assert.ok(records.every(service => isObject(service) && service.status === 'stopped'))
})
