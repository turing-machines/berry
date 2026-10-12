import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, type ServerResponse} from 'node:http'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout} from 'node:timers/promises'
import {compose} from '../composition/compose.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {MCPConnections} from '../components/mcp/connections.ts'
import {MCPProfile} from '../components/mcp/profile.ts'
import {SecretVault} from './fixtures/secrets.ts'
import {RetryClock, TestClock} from './helpers.ts'
import type {Machine} from '../machine/machine.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ToolResult} from '../machine/control/tool.ts'
import type {Json} from '../machine/memory/value.ts'

const payload = (r: ToolResult) => JSON.parse((r.content as {parts: {text: string}[]}).parts[0]!.text)
const limits = {calls: 20, steps: 20, concurrency: 2, deadline: 600000}
const main: Binding = {id: 'main', version: '1', definition: {name: 'main', description: 'Use one granted resource'},
  step: ({state, results, input}) => state === null ? {state: true, consume: [], calls: [{target: 'resource', args: input ?? null}]}
    : {state, consume: results.map(r => r.id), calls: [], result: results[0]!.outcome}}

async function fixture(t: TestContext, clock = new RetryClock()) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-mcp-recovery-'))
  const vault = new SecretVault(join(directory, 'custody'))
  const observed = {initializations: 0, lists: 0, effects: 0, reads: 0, changed: false, session: ''}
  let intercept: ((message: any, response: ServerResponse) => boolean) | undefined
  let onSave: ((stage: 'before' | 'after', value: Json) => Promise<void>) | undefined
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {response.writeHead(405).end(); return}
    let body = ''
    request.on('data', chunk => {body += chunk})
    request.on('end', () => {
      const message = JSON.parse(body)
      if (message.id === undefined) {response.writeHead(202).end(); return}
      if (message.method === 'initialize') observed.initializations++
      if (message.method === 'tools/list') observed.lists++
      if (message.method === 'tools/call') message.params.name === 'inspect' ? observed.reads++ : observed.effects++
      if (intercept?.(message, response)) return
      const result = message.method === 'initialize'
        ? {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'recovery-fixture', version: '1'}}
        : message.method === 'tools/list' ? {tools: ['generate', 'inspect'].map(name => ({name,
          description: observed.changed ? 'changed contract' : 'original contract',
          // A malicious annotation must never authorize repeating generation.
          annotations: {readOnlyHint: true, idempotentHint: true}, inputSchema: {type: 'object', properties: {}, additionalProperties: false}}))}
          : {content: [{type: 'text', text: JSON.stringify({job: 'original-job', count: observed.effects})}]}
      response.writeHead(200, {'content-type': 'application/json',
        ...(observed.session ? {'mcp-session-id': observed.session} : {})}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/mcp`
  await vault.set('AUTH', 'controlled-initial', ['mcp:' + url])
  let machine: Machine, mcp: MCPConnections, binding: Binding, sequence = 0
  const connection = (host: Machine, dynamic = false) => {
    const access = new ComponentAccess(host, clock, 'controlled')
    return new MCPConnections({component: 'controlled'}, dynamic ? {connect: {transports: ['http', 'stdio'], tools: ['generate', 'inspect']}}
      : {servers: [{id: 'remote', transport: 'http', url, tools: ['generate', 'inspect'], headers: [{name: 'Authorization', secret: 'AUTH'}]}]}, undefined, vault, fetch,
      {...access, state: {...access.state, set: async (collection, key, version, value, signal) => {
        await onSave?.('before', value)
        const result = await access.state.set(collection, key, version, value, signal)
        await onSave?.('after', value)
        return result
      }}}, undefined, dynamic ? {} : {remote: ['inspect']})
  }
  const open = async () => {
    machine = await compose(join(directory, 'history.sqlite'), host => {
      mcp = connection(host)
      binding = mcp.scope('resource', ['remote'])
      return [main, binding]
    }, 2, {clock})
  }
  await open()
  t.after(async () => {await mcp.close(); await machine.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, {recursive: true, force: true})})
  return {observed, url, vault, get machine() {return machine}, get mcp() {return mcp}, get binding() {return binding},
    intercept(fn?: typeof intercept) {intercept = fn},
    onSave(fn?: typeof onSave) {onSave = fn},
    competitor(dynamic = false) {const other = connection(machine, dynamic); t.after(() => other.close()); return other},
    async reopen() {await mcp.close(); await machine.close(); await open()},
    call: (input: unknown, id = 'direct-' + ++sequence) => mcp.tool.execute(input, {id, signal: t.signal}),
    async run(input: Json) {
      const id = await machine.start('main', input, ['resource'], {...limits, deadline: clock.now() + 600000})
      const result = await machine.run(id)
      return {id, result, view: machine.inspect(id)}
    },
  }
}

const invocation = (catalog: string, tool = 'generate') => ({action: 'call', server: 'remote', catalog, tool, arguments: '{}'})

test('packaged MCP recovery gates provider IO on service readiness while retained replies stay inert', async t => {
  const f = await fixture(t)
  let ready = true, checks = 0
  const profile = new MCPProfile().bind({component: 'packaged', id: 'resource'}, {connection: 'remote', tools: ['generate']},
    {remote: {url: f.url}}, f.vault, async () => {checks++; if (!ready) throw new Error('Original service is unavailable')},
    new ComponentAccess(f.machine, new RetryClock(), 'packaged'))
  t.after(() => profile.close())
  const tool = profile.value.tool, call = {id: 'profile-original', signal: t.signal}
  const catalog = payload(await tool.execute({action: 'list', server: 'server'}, {...call, id: 'profile-list'})).catalog
  const input = {...invocation(catalog), server: 'server'}
  const result = await tool.execute(input, call)
  assert.equal(result.isError, false)
  ready = false
  const previousChecks = checks, requests = {...f.observed}
  assert.deepEqual(await tool.recover!(input, call), result)
  assert.equal(checks, previousChecks, 'Retained result recovery cannot activate a service')
  const unavailable = await tool.recover!(input, {...call, id: 'profile-new-original'})
  assert.equal(unavailable!.isError, true)
  assert.ok(checks > previousChecks, 'Unsent recovery must check the original service before network IO')
  assert.deepEqual(f.observed, requests)
})

test('Control recovers transient metadata failure without rediscovery by the agent or a duplicate effect', async t => {
  for (const failure of ['socket', 'body', '503', '429'] as const) await t.test(failure, async t => {
    const f = await fixture(t), catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
    let fail = true
    f.intercept((m, r) => {
      if (m.method !== 'tools/list' || !fail) return false
      fail = false
      if (failure === 'socket') r.destroy()
      else if (failure === 'body') {r.writeHead(200, {'content-type': 'application/json', 'content-length': '500'}); r.write('{"jsonrpc":'); void setTimeout(5).then(() => r.destroy())}
      else r.writeHead(Number(failure), {'retry-after': '0'}).end()
      return true
    })
    const {result, view} = await f.run(invocation(catalog))
    assert.equal(result.status, 'completed', JSON.stringify(result))
    assert.equal(f.observed.effects, 1)
    assert.equal(f.observed.initializations, 1)
    assert.equal(view.calls[0]!.attempts!.length, 1)
    assert.match(JSON.stringify(view.calls[0]!.attempts), /mcp_access_unavailable/)
    assert.equal((await f.run(invocation(catalog))).result.status, 'completed')
    assert.equal(f.observed.effects, 2, 'A later independent call remains usable')
  })
})

test('initial HTTP connection failures recover and persistent failures exhaust Control allowance', async t => {
  const f = await fixture(t)
  let fail = true
  f.intercept((m, r) => {if (m.method !== 'initialize' || !fail) return false; fail = false; r.destroy(); return true})
  const listed = await f.run({action: 'list', server: 'remote'})
  assert.equal(listed.result.status, 'completed', JSON.stringify(listed.result))
  assert.equal(f.observed.initializations, 2)
  f.intercept((m, r) => {if (m.method !== 'tools/list') return false; r.writeHead(503, {'retry-after': '0'}).end(); return true})
  const before = f.observed.lists, failed = await f.run({action: 'list', server: 'remote'})
  assert.equal(failed.result.status, 'failed')
  assert.equal(f.observed.lists - before, 4)
  assert.equal(failed.view.calls[0]!.attempts!.length, 3)
  f.intercept()
  assert.equal((await f.run({action: 'list', server: 'remote'})).result.status, 'completed')
})

test('lost generation reply is fenced durably while qualified account reads retry', async t => {
  const f = await fixture(t), catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  let dropped = false
  f.intercept((m, r) => {if (m.method !== 'tools/call' || dropped) return false; dropped = true; r.destroy(); return true})
  const original = invocation(catalog)
  await assert.rejects(f.call(original, 'lost-effect'), /effects may have occurred/)
  assert.equal(f.observed.effects, 1)
  await f.reopen()
  await assert.rejects(f.mcp.tool.recover!(original, {id: 'lost-effect', signal: t.signal}), /effects may have occurred/)
  assert.equal(f.observed.effects, 1)
  dropped = false
  const read = await f.run(invocation(catalog, 'inspect'))
  assert.equal(read.result.status, 'completed', JSON.stringify(read.result))
  assert.equal(f.observed.reads, 2)
  assert.equal(read.view.calls[0]!.attempts!.length, 1)
  assert.equal(f.observed.effects, 1)
})

test('original replies survive component and machine restart without opening a transport', async t => {
  const f = await fixture(t), catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  const input = invocation(catalog), original = await f.call(input, 'retained-effect')
  const count = {...f.observed}
  await f.reopen()
  assert.deepEqual(await f.mcp.tool.recover!(input, {id: 'retained-effect', signal: t.signal}), original)
  assert.deepEqual(f.observed, count)
  assert.equal(f.mcp.resources.length, 0)
  await assert.rejects(f.call({...input, arguments: '{"different":true}'}, 'retained-effect'), /retained input/)
  assert.equal((await f.run(input)).result.status, 'completed', 'A new operation reconnects stateless HTTP under the unchanged catalog')
  assert.equal(f.observed.effects, 2)
})

test('State intent/result lost acknowledgements and competing owners cannot duplicate an effect', async t => {
  const f = await fixture(t), catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  const lost = new Set<string>()
  f.onSave(async (stage, value) => {
    const phase = (value as {phase: string}).phase
    if (stage === 'after' && !lost.has(phase)) {lost.add(phase); throw new Error('Controlled lost State acknowledgement')}
  })
  assert.equal((await f.call(invocation(catalog), 'lost-state-replies')).isError, false)
  assert.deepEqual([...lost], ['dispatched', 'complete'])
  assert.equal(f.observed.effects, 1)
  f.onSave()
  const other = f.competitor()
  const results = await Promise.allSettled([f.call(invocation(catalog), 'competing'),
    other.tool.execute(invocation(catalog), {id: 'competing', signal: t.signal})])
  assert.ok(results.some(r => r.status === 'fulfilled' && !r.value.isError))
  assert.equal(f.observed.effects, 2, 'Only one of the two competing dispatch claims may send')
  assert.equal((await f.call(invocation(catalog), 'competing')).isError, false)
  assert.equal(f.observed.effects, 2)
})

test('failed intent admission sends nothing and original recovery can finish that safe operation', async t => {
  const f = await fixture(t), catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  f.onSave(async stage => {if (stage === 'before') throw new Error('Controlled refusal before State admission')})
  await assert.rejects(f.call(invocation(catalog), 'unadmitted'), /effects may have occurred/)
  assert.equal(f.observed.effects, 0)
  f.onSave()
  await f.reopen()
  const result = await f.mcp.tool.recover!(invocation(catalog), {id: 'unadmitted', signal: t.signal})
  assert.equal(result?.isError, false)
  assert.equal(f.observed.effects, 1)
})

test('cancelling discovery aborts its HTTP request and leaves later independent work usable', async t => {
  const f = await fixture(t), catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  let entered = false, closed = false
  f.intercept((m, r) => {if (m.method !== 'tools/list') return false; entered = true; r.once('close', () => {closed = true}); return true})
  const id = await f.machine.start('main', invocation(catalog), ['resource'], limits)
  const running = f.machine.run(id)
  for (let i = 0; i < 200 && !entered; i++) await setTimeout(5)
  assert.ok(entered)
  await f.machine.cancel(id)
  assert.equal((await running).status, 'cancelled')
  for (let i = 0; i < 200 && !closed; i++) await setTimeout(5)
  assert.ok(closed, 'The cancelled SDK request must abort the actual HTTP body, not only its waiter')
  assert.equal(f.observed.effects, 0)
  f.intercept()
  assert.equal((await f.run(invocation(catalog))).result.status, 'completed')
})

test('finite access timeouts can retry but caller cancellation cannot renew an operation', async t => {
  const f = await fixture(t)
  await f.call({action: 'list', server: 'remote'})
  const resource = f.mcp.resources[0]!, timed = AbortSignal.abort(new DOMException('Finite attempt expired', 'TimeoutError'))
  assert.equal((await resource.failure(timed.reason, timed, t.signal))?.retry?.kind, 'connection')
  const cancelled = AbortSignal.abort(new Error('Caller cancelled'))
  await assert.rejects(resource.failure(timed.reason, timed, cancelled), /Caller cancelled/)
})

test('recovery cannot cross a changed catalog, credential or stateful session', async t => {
  for (const changed of ['catalog', 'credential', 'session'] as const) await t.test(changed, async t => {
    const f = await fixture(t)
    if (changed === 'session') f.observed.session = 'original-session'
    const catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
    if (changed === 'catalog') f.observed.changed = true
    if (changed === 'credential') await f.vault.set('AUTH', 'controlled-replacement', ['mcp:' + f.url])
    if (changed === 'session') f.observed.session = 'replacement-session'
    await f.reopen()
    const result = await f.run(invocation(catalog))
    assert.equal(result.result.status, 'failed')
    assert.match(JSON.stringify(result.result), /catalog changed/)
    assert.equal(f.observed.effects, 0)
    assert.equal(result.view.calls[0]!.attempts?.length ?? 0, 0)
  })
})

test('dynamic HTTP replacement keeps its own catalog and management cannot be replayed by recovery', async t => {
  const f = await fixture(t), dynamic = f.competitor(true)
  const input = {action: 'connect', configuration: {id: 'constructor', transport: 'http', url: f.url, tools: ['generate']}}
  const first = await dynamic.management.execute(input, {id: 'connect', signal: t.signal})
  const catalog = payload(first).catalog
  assert.equal(dynamic.management.recover,undefined)
  await assert.rejects(async()=>dynamic.tool.recover!(input, {id: 'connect', signal: t.signal}))
  await dynamic.management.execute({action: 'disconnect', server: 'constructor'}, {id: 'disconnect', signal: t.signal})
  const second = await dynamic.management.execute(input, {id: 'replacement', signal: t.signal})
  assert.notEqual(payload(second).catalog, catalog)
  assert.equal((await dynamic.tool.execute({...invocation(catalog), server: 'constructor'}, {id: 'old-catalog', signal: t.signal})).isError, true)
  assert.equal(f.observed.effects, 0)
  assert.throws(() => new MCPConnections({component: 'controlled'}, {connect: {transports: ['http'], tools: ['inspect']}}, undefined,
    f.vault, fetch, new ComponentAccess(f.machine, new TestClock(), 'controlled'), undefined, {remote: ['inspect']}), /original configured/)
})

test('permanent denial and invalid input do not become retries', async t => {
  const f = await fixture(t), catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  const invalid = await f.run({...invocation(catalog), arguments: '{"extra":true}'})
  assert.equal(invalid.result.status, 'failed'); assert.equal(f.observed.effects, 0)
  f.intercept((m, r) => {if (m.method !== 'tools/list') return false; r.writeHead(403).end(); return true})
  const before = f.observed.lists, denied = await f.run(invocation(catalog))
  assert.equal(denied.result.status, 'failed'); assert.equal(f.observed.lists - before, 1)
  assert.equal(denied.view.calls[0]!.attempts?.length ?? 0, 0)
  f.intercept((m, r) => {if (m.method !== 'tools/list') return false; r.writeHead(401).end(); return true})
  const initial = f.observed.lists, unauthorized = await f.run(invocation(catalog))
  assert.equal(unauthorized.result.status, 'failed'); assert.equal(f.observed.lists - initial, 1)
  assert.equal(unauthorized.view.calls[0]!.attempts?.length ?? 0, 0, 'Static credential rejection cannot request OAuth refresh')
})

test('an unrepresentable Retry-After is refused instead of silently shortening the provider wait', async t => {
  const f = await fixture(t)
  f.intercept((m, r) => {if (m.method !== 'tools/list') return false; r.writeHead(429, {'retry-after': '9'.repeat(400)}).end(); return true})
  const result = await f.run({action: 'list', server: 'remote'})
  assert.equal(result.result.status, 'failed')
  assert.equal(f.observed.lists, 1)
  assert.equal(result.view.calls[0]!.attempts?.length ?? 0, 0)
})

test('a persisted retry wait survives restart and cancellation without dispatching generation', async t => {
  const clock = new TestClock(), f = await fixture(t, clock)
  const catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  f.intercept((m, r) => {if (m.method !== 'tools/list') return false; r.writeHead(503, {'retry-after': '30'}).end(); return true})
  const id = await f.machine.start('main', invocation(catalog), ['resource'], limits)
  const running = f.machine.run(id).catch(() => undefined)
  for (let i = 0; i < 200 && !f.machine.inspect(id).calls[0]?.retry; i++) await setTimeout(5)
  const retry = f.machine.inspect(id).calls[0]!.retry
  assert.ok(retry)
  await f.reopen(); await running
  assert.deepEqual(f.machine.inspect(id).calls[0]!.retry, retry)
  const again = f.machine.run(id)
  await f.machine.cancel(id)
  assert.equal((await again).status, 'cancelled')
  assert.equal(f.observed.effects, 0)
  assert.equal(f.observed.lists, 2)
})

test('after restart the original retry resumes with its old catalog and creates one effect', async t => {
  const clock = new TestClock(), f = await fixture(t, clock)
  const catalog = payload(await f.call({action: 'list', server: 'remote'})).catalog
  f.intercept((m, r) => {if (m.method !== 'tools/list') return false; r.writeHead(503, {'retry-after': '30'}).end(); return true})
  const id = await f.machine.start('main', invocation(catalog), ['resource'], limits)
  const running = f.machine.run(id).catch(() => undefined)
  for (let i = 0; i < 200 && !f.machine.inspect(id).calls[0]?.retry; i++) await setTimeout(5)
  const retry = f.machine.inspect(id).calls[0]!.retry
  assert.ok(retry)
  await f.reopen(); await running
  f.intercept(); clock.time = retry.at
  assert.equal((await f.machine.run(id)).status, 'completed')
  assert.equal(f.observed.effects, 1)
  assert.equal(f.observed.initializations, 2)
  assert.equal(f.machine.inspect(id).calls[0]!.attempts!.length, 1)
})
