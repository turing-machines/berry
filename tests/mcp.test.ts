import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout} from 'node:timers/promises'
import {httpMCP, stdioMCP, operation, payload, originalSchema} from './fixtures/mcp.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {toolSchema} from '../adapters/models/format.ts'
import {Memory, reference, references} from '../machine/memory/memory.ts'
import {toolReader} from '../native/tool-reader.ts'
import type {Tool} from '../machine/control/tool.ts'
import {isObject} from '../utils/object.ts'
import {address, encode} from '../machine/memory/value.ts'
import {contentTools, readInterfaces} from '../native/content.ts'
import {Content} from '../machine/content.ts'
import {targetOf} from '../machine/control/step.ts'

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 10000
  while (!await check()) {if (Date.now() > end) throw new Error('Observation deadline'); await setTimeout(10)}
}

test('activation warms one complete catalog; selection and calls reuse original schemas without discovery choreography', async t => {
  const f = await httpMCP(t), owner = new Bindings([f.binding])
  assert.deepEqual(f.observed, {initializations: 1, lists: 1, effects: 0, reads: 0, session: '', changed: false})
  const reader = toolReader([f.binding], ['resource'], new Map())
  const call = {id: 'select', signal: t.signal, permissions: ['resource']}
  assert.ok('tool' in reader.binding)
  const page = await reader.binding.tool.execute({id: 'resource'}, call)
  assert.equal((page.content as any).value.operations.length, 3)
  const selected = await reader.binding.tool.execute({id: 'resource', operation: 'remote/generate'}, call)
  const entry = reader.selectors.get(reader.binding.id)!((selected.content as any).value)[0]!
  assert.equal(entry.target.definition.name, 'generate', 'The original MCP name is the Tool name')
  assert.match((selected.content as any).value.name, /^generate_[a-f0-9]{32}$/, 'Only the shared provider projection adds an exact Target discriminator')
  assert.deepEqual(toolSchema(entry.target.definition), originalSchema)
  assert.deepEqual(references(entry.target), [], 'Foreign schema references are not machine graph edges')
  assert.doesNotThrow(() => new Memory().put(entry.target))
  const resolved = owner.get(entry.target)!
  assert.ok('tool' in resolved.implementation)
  await assert.rejects(resolved.implementation.tool.execute({value: 'x'}, call), /fewer than 2|shorter than 2/)
  assert.equal(f.observed.effects, 0)
  const result = await resolved.implementation.tool.execute({value: 'valid'}, {...call, id: 'invoke'})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(payload(result).result.structuredContent, {value: 'valid'})
  assert.equal(f.observed.lists, 1)
  assert.equal(f.observed.effects, 1)
  const denied = await reader.binding.tool.execute({id: 'resource', operation: 'remote/generate'}, {...call, permissions: []})
  assert.equal(denied.isError, true)
  assert.equal(f.observed.lists, 1, 'Denied loading cannot perform IO')
  const control = await f.run(entry.target)
  assert.equal(control.result.status, 'completed', JSON.stringify(control.result))
  assert.equal(f.observed.effects, 2, 'Control admits the original contract under the existing provider grant')
})

test('retained MCP calls use their captured label without replacing the original operation or read', async t => {
  const f = await httpMCP(t), current = operation(f.binding, 'generate')
  const definition = {...current.target.definition, name: 'mcp_' + address(['remote', 'generate']).slice(7, 39)}
  const target = {...current.target, definition}, owner = new Bindings([f.binding])
  const reader = toolReader([f.binding], ['resource'], new Map())
  const name = 'resource_' + address(target).slice(7, 39)
  const value = {tool: target.id, version: target.version, name, async: false, definition: encode(definition), selection: target.selection!}
  const before = encode(value), root = address(value)
  const read = {reader: reader.binding.id, address: root, value}
  const dependencies = contentTools([reference(root)], {content: new Content(() => value, root), interfaces: reader.interfaces,
    readers: new Set([reader.binding.id]), selectors: reader.selectors}, ['resource'], [read])
  assert.equal(dependencies[0]!.name, name, 'A completed read keeps its original callable label')
  assert.deepEqual(dependencies[0]!.target, target)
  const resolved = owner.get(target)!
  assert.ok('tool' in resolved.implementation)
  const run = await f.run(target, {value: 'original operation'})
  assert.equal(run.result.status, 'completed')
  assert.equal(payload({isError: false, content: run.result.content}).tool, 'generate')
  assert.equal(f.observed.effects, 1)
  const recorded = run.view.calls.find(call => call.target?.id === target.id)!
  assert.deepEqual(recorded.target, target)
  assert.equal(readInterfaces([{...recorded, target: targetOf(reader.binding), outcome: {status: 'completed',
    content: {address: root, value, retain: true}}}], reader.selectors)[0]!.name, name)
  await f.reopen()
  const observation = await f.machine.queries.observe(run.id, {signal: t.signal, details: false})
  const call = observation.calls.find(call => call.name === definition.name)!
  assert.equal(call.title, 'generate', 'Activity reads the original title after restart without renaming History')
  assert.deepEqual(f.machine.inspect(run.id).calls.find(call => call.target?.id === target.id)!.target, target)
  assert.equal(encode(value), before, 'No stored read or Target is rewritten')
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
  const reader = toolReader([f.binding], ['resource'], new Map())
  assert.ok('tool' in reader.binding)
  const seen = new Set<string>(); let after = 0
  for (;;) {
    const result = await reader.binding.tool.execute({id: 'resource', after}, {id: 'local-page-' + after, signal: t.signal, permissions: ['resource']})
    const page = (result.content as any).value
    assert.ok(page.operations.length <= 16)
    for (const entry of page.operations) {assert.ok(!seen.has(entry.name)); seen.add(entry.name)}
    if (page.after === undefined) break
    after = page.after
  }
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

test('effects form barriers with session reads and request admission is bounded', async t => {
  const f = await httpMCP(t), admitted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  f.intercept((message, response) => {
    if (message.method !== 'tools/call' || message.params.name !== 'generate') return false
    admitted.resolve()
    void release.promise.then(() => response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result: {content: []}})))
    return true
  })
  const effect = f.call('generate'); await admitted.promise
  const readers = Array.from({length: 7}, () => f.call('other_read'))
  await setTimeout(20)
  assert.equal(f.observed.reads, 0, 'Reads cannot race an operation that may mutate session context')
  assert.equal((await f.call('other_read')).retry?.kind, 'transient')
  release.resolve(); await effect
  assert.ok((await Promise.all(readers)).every(result => !result.isError))
  assert.equal(f.observed.reads, 7)
})

test('resident stdio activation uses Services, validates foreign schemas and restores without agent calls', {timeout: 30000}, async t => {
  const f = await stdioMCP(t), binding = await f.start(), original = operation(binding, 'echo')
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\n')
  const records = await f.services.list() as any[]
  assert.equal(records.length, 1); assert.equal(records[0]!.desired, 'running')
  assert.equal(records[0]!.restore, true); assert.ok(records[0]!.restart)
  const result = await original.tool.execute({value: 12}, {id: 'first', signal: t.signal})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(payload(result).result.structuredContent, {value: 12})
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

test('the removed generic list/describe/call protocol is unavailable', async t => {
  const f = await httpMCP(t)
  for (const action of ['list', 'describe', 'call']) await assert.rejects(f.mcp.tool.execute({action, server: 'remote'}, {id: action, signal: t.signal}), /expected one of/)
  assert.equal(f.observed.effects, 0)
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
  assert.equal(records.filter(service => isObject(service) && service.restore === true).length, 1)
  assert.ok(records.every(service => isObject(service) && service.status === 'stopped'))
})
