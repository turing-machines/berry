import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {HttpServiceDriver} from '../composition/http-service.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compose } from '../composition/compose.ts'
import { Hosting } from '../composition/hosting.ts'
import { Host } from '../composition/host.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { serviceRoutine } from './fixtures/service-routine.ts'
import { program, FaultStore } from './helpers.ts'
import type { Store } from '../machine/history/store.ts'
import type { Json } from '../machine/memory/value.ts'
import type { Recipient } from '../machine/endpoint.ts'
import { Endpoint } from '../machine/endpoint.ts'
import { models } from '../composition/models.ts'
import { nativeClassification as classification, nativeOutput as answers } from './fixtures/classification.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { address } from '../machine/memory/value.ts'
import type {ProcessHandle} from '../machine/computer.ts'

const grants = ["machine.service.connect", "machine.service.write", "machine.service.start"]
const clock = new SystemClock()
const limits = () => ({calls: 128, steps: 256, concurrency: 1, deadline: Date.now() + 15000})
const storageCleanupFailure = (error: unknown): boolean => error instanceof AggregateError
  ? error.errors.length > 0 && error.errors.every(storageCleanupFailure)
  : error instanceof Error && /Service storage is unavailable|History is unavailable|Injected (persistence failure|lost acknowledgement)/.test(error.message)

async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 12000
  for (;;) {
    const value = await read()
    if (accept(value)) return value
    assert.ok(Date.now() < deadline, 'Service IO witness timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

async function fixture(t: TestContext, store: Store = new MemoryStore(), catalog = new ModelCatalog([]), existingDirectory?: string, serviceGrants?: readonly string[]) {
  const directory = existingDirectory ?? await mkdtemp(join(tmpdir(), 'berry-service-connections-')), code = new JavaScript(), workspace = new Workspace(directory)
  // The controlled peer is driven through its real process owner. It does not
  // impersonate a second consumer of the application protocol's service IO.
  const processes = new Map<string, ProcessHandle>()
  class PeerComputer extends LocalComputerResource {
    override async own(...args: Parameters<LocalComputerResource['own']>) {
      const process = await super.own(...args); processes.set(args[0], process); return process
    }
  }
  const computer = new PeerComputer('computer', {PATH: process.env.PATH ?? '',
    ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}, clock)
  let hosting!: Hosting
  const machine = await compose(store, machine => {
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), new ProcessServiceDriver(machine, clock, workspace, computer, serviceGrants)], serviceGrants)
    return [...hosting.bindings, ...catalog.bindings,
      {id: 'launcher', version: '1', definition: {name: 'launcher', description: 'Start a process with declared IO.', input: {type: 'object'}, output: {type: 'object'}},
        step: ({state, input, results}) => state === null ? {state: true, consume: [], calls: [{target: "machine.service.start", args: input!}]}
          : {state, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}},
      {id: 'connector', version: '1', definition: {name: 'connector', description: 'Connect an explicit source and recipient.', input: {type: 'object'}, output: {type: 'object'}},
        step: ({state, input, results}) => state === null ? {state: true, consume: [], calls: [{target: "machine.service.connect", args: input!}]}
          : {state, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}},
      program(() => ({state: null, consume: [], calls: [], result: {status: 'completed', content: ['READY']}}))]
  }, 1, {load: compositionLoader(catalog, [...grants, ...catalog.bindings.map(item => item.id)], code)})
  const host = new Host(machine, {token: 's'.repeat(32), entry: {target: 'main', permissions: []},
    limits: {calls: 128, steps: 256, concurrency: 1, timeout: 15000}}, clock, [hosting.resource, hosting.scheduleResource])
  await host.listen()
  let closedExplicitly = false
  const close = () => {closedExplicitly = true; return host.close()}
  t.after(async () => {
    try {if (!closedExplicitly) await host.close()}
    finally {
      try {await computer.close()}
      finally {try {await code.close()} finally {await workspace.close(); await rm(directory, {recursive: true, force: true})}}
    }
  })
  let calls = 0
  const start = async (source: string, restore = false) => {
    const binding = hosting.bindings.find(item => item.id === "machine.service.start")!
    assert.ok('tool' in binding)
    const result = await binding.tool.execute({name: 'Test source', command: process.execPath, args: ['-e', source], restore},
      {id: `launch-${++calls}`, signal: new AbortController().signal})
    assert.equal(result.isError, false, JSON.stringify(result))
    return (result.content as {id: string}).id
  }
  const prepare = (name = 'receiver', expression = 'input') => machine.prepare(buildComposition(serviceRoutine(name, expression), name, [], grants), grants)
  const connections = () => (hosting.connections.observations() as {connections: {connection: string; service: string; executionId: string}[]}).connections
  const connect = async (id: string, recipient: Recipient) => {
    const execution = await machine.start('connector', {id, recipient}, [...grants, ...catalog.bindings.map(item => item.id)], limits())
    const result = await machine.run(execution)
    assert.equal(result.status, 'completed', JSON.stringify(result))
    return result.content as {connection: string}
  }
  const replies = async () => {
    const bytes = await readFile(join(directory, 'replies'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    // appendFileSync can span several OS writes. A read racing a large append
    // must wait for its newline; complete malformed frames still fail loudly.
    return bytes.slice(0, bytes.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  return {directory, store, machine, hosting, host, close, start, prepare, connections, connect, replies,
    input: (service: string, chars: string) => processes.get(service)!.write(chars, false, t.signal),
    output: (service: string) => processes.get(service)!.read()}
}

test('the service witness waits for complete file frames without accepting malformed completed frames', async t => {
  const f = await fixture(t), path = join(f.directory, 'replies')
  await writeFile(path, '{"value"')
  assert.deepEqual(await f.replies(), [])
  await writeFile(path, '{"value":42}\n{"next"')
  assert.deepEqual(await f.replies(), [{value: 42}])
  await writeFile(path, '{"value":42}\n{\n')
  await assert.rejects(f.replies(), SyntaxError)
})

test('service-owned requests survive the creating execution and orderly restart with the same identities and bounded native work', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([{path: 'echo.md', content: `---
name: echo
description: Return a process message deterministically.
language: javascript
input: {type: string}
output: {type: string}
---
export default function(input) { return input.toUpperCase() }
`}], 'echo', [], []), [])
  const source = `
    const http = require('node:http'), fs = require('node:fs'), readline = require('node:readline')
    const pending = new Map()
    readline.createInterface({input: process.stdin}).on('line', line => {
      const reply = JSON.parse(line)
      if (reply.outcome) {pending.get(reply.id)?.end(JSON.stringify(reply)); pending.delete(reply.id)}
    })
    const server = http.createServer(async (req, res) => {
      let text = ''; for await (const part of req) text += part
      const message = JSON.parse(text); pending.set(message.id, res); process.stdout.write(text + '\\n')
    })
    server.listen(0, '127.0.0.1', () => fs.writeFileSync('endpoint', String(server.address().port)))
  `
  const launching = await f.machine.start('launcher', {name:'Application',command:process.execPath,args:['-e',source],restore:true,
    recipient:{root,entry:'echo',limits:{calls:0,steps:2,concurrency:1,timeout:5000}}}, grants, limits())
  const outcome = await f.machine.run(launching)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const id = (outcome.content as {id:string}).id
  await assert.rejects(f.hosting.services.io(id, t.signal), /IO is unavailable/, 'A configured endpoint does not lend its consumed stream')
  const declaration = await f.machine.state!.get('machine.services', 'entries')
  assert.ok(importBundle(await f.machine.export(address(declaration.value))).memory.has(root), 'Service intent retains the installed recipient through a content edge')
  const request = async (owner: typeof f, content: string, requestId: string) => {
    const port = await until(() => readFile(join(owner.directory,'endpoint'),'utf8').catch(() => ''), Boolean)
    const response = await fetch(`http://127.0.0.1:${port}`, {method:'POST',body:JSON.stringify({id:requestId,content}),signal:AbortSignal.timeout(8000)})
    return response.json() as Promise<any>
  }
  const first = await request(f, 'first', 'one')
  assert.deepEqual(first.outcome,{status:'completed',content:'FIRST'})
  assert.equal(f.machine.inspect(first.executionId).limits.calls, 0)
  assert.equal((await request(f,'first','one')).executionId, first.executionId)
  await f.host.close()
  await rm(join(f.directory, 'endpoint'))
  const restored = await fixture(t, new MemoryStore(await Array.fromAsync(f.store.read())), new ModelCatalog([]), f.directory)
  await restored.hosting.services.read(id)
  assert.equal(restored.connections()[0]?.service, id)
  const second = await request(restored,'second','two')
  assert.deepEqual(second.outcome,{status:'completed',content:'SECOND'})
  assert.equal((await request(restored,'first','one')).executionId, first.executionId, 'Restart never duplicates an accepted request')
  await restored.hosting.services.stop(id)
  await until(restored.connections, items => items.length === 0)
})

test('service-owned recipient authority is checked before process effects and cannot restore an execution port as fresh work', async t => {
  const f = await fixture(t)
  const root = await f.prepare()
  const denied = await f.machine.start('launcher', {name:'Denied',command:process.execPath,args:['-e','process.exit(99)'],restore:true,
    recipient:{root,entry:'receiver',limits:{calls:4,steps:8,concurrency:1,timeout:5000}}}, ["machine.service.start"], limits())
  const outcome = await f.machine.run(denied)
  assert.equal(outcome.status, 'failed')
  assert.match(JSON.stringify(outcome), /Recipient exceeds caller resource grants/)
  assert.deepEqual(await f.hosting.services.list(), [])
  const resident = await f.machine.invoke(root, 'receiver', {service:'absent',count:1}, limits())
  const invalid = await f.machine.start('launcher', {name:'Not a service-owned finite recipient',command:process.execPath,restore:true,
    recipient:{execution:resident}}, grants, limits())
  assert.equal((await f.machine.run(invalid)).status, 'failed')
  assert.deepEqual(await f.hosting.services.list(), [])
})

test('configured service authority uses only the export dependencies and is independent of the caller model and unused installation grants', async t => {
  const f = await fixture(t, new MemoryStore(), new ModelCatalog([]), undefined, [])
  const root = await f.machine.prepare(buildComposition([{path:'echo.md',content:`---
name: echo
description: Pure finite endpoint.
language: javascript
permissions: []
input: {type: string}
output: {type: string}
---
export default function(input) { return input }
`}], 'echo', [], []), grants)
  const id = await f.machine.start('launcher', {name:'Pure application',command:process.execPath,args:['-e','setInterval(()=>{},1000)'],
    recipient:{root,entry:'echo',limits:{calls:0,steps:2,concurrency:1,timeout:5000}}}, ["machine.service.start"], limits())
  assert.equal((await f.machine.run(id)).status, 'completed', 'Unused install grants must not prevent a permitted export')
  const requiresIO = await f.prepare()
  const denied = await f.machine.start('launcher', {name:'Denied application',command:process.execPath,
    recipient:{root:requiresIO,entry:'receiver',limits:{calls:8,steps:16,concurrency:1,timeout:5000}}}, grants, limits())
  assert.equal((await f.machine.run(denied)).status,'failed','Caller grants must not widen the configured service capability')
})

test('a web process wakes an installed code composition through its port and receives child results without inference', async t => {
  const f = await fixture(t)
  const service = await f.start(`
    const http = require('node:http'), fs = require('node:fs'), readline = require('node:readline')
    const pending = []
    readline.createInterface({input: process.stdin}).on('line', line => pending.shift()?.end(line))
    const server = http.createServer(async (req, res) => {
      let text = ''; for await (const part of req) text += part
      pending.push(res); process.stdout.write(text + '\\n')
    })
    server.listen(0, '127.0.0.1', () => fs.writeFileSync('endpoint', String(server.address().port)))
  `)
  const root = await f.prepare('receiver', 'String(input).toUpperCase()')
  const execution = await f.machine.invoke(root, 'receiver', {service, count: 2}, limits(), 'receive')
  await until(f.connections, items => items.length === 1)
  const before = f.machine.inspect(execution)
  assert.equal(before.calls.length, 1, 'Listening invokes no computation or polling Tools')
  const other = await f.machine.start('main', undefined, [], limits(), 'independent')
  assert.equal((await f.machine.run(other)).status, 'completed', 'Listening holds no concurrency slot')
  const port = await until(async () => readFile(join(f.directory, 'endpoint'), 'utf8').catch(() => ''), value => !!value)
  for (const value of ['ready', 'second']) {
    const response = await fetch(`http://127.0.0.1:${port}`, {method: 'POST', body: JSON.stringify(value)})
    assert.deepEqual(await response.json(), {result: value.toUpperCase()})
  }
  assert.deepEqual(await f.machine.run(execution), {status: 'completed', content: ['READY', 'SECOND']})
  await until(f.connections, items => !items.length)
  assert.equal((await f.hosting.services.list() as any[])[0].status, 'running', 'The computation does not own process lifetime')
  const input = await f.machine.read(execution)
  assert.ok(input.records.some(item => item.direction === 'input' && (item.content as any).output?.stdout.includes('ready')))
  const views = f.machine.queries.list({rootId: execution}).items
  assert.equal(views.length, 3, 'Each received request invokes an ordinary child execution')
})

test('one output consumer, execution ownership, cancellation and replacement compositions share the same service', async t => {
  const f = await fixture(t)
  const service = await f.start(`process.stdin.on('data', data => process.stdout.write(data)); setInterval(() => {}, 1000)`)
  const root = await f.prepare()
  const first = await f.machine.invoke(root, 'receiver', {service, count: 10}, limits())
  const connection = (await until(f.connections, items => items.length === 1))[0]!
  const second = await f.machine.invoke(root, 'receiver', {service, count: 10}, limits())
  assert.equal((await f.machine.run(second)).status, 'failed', 'A second consumer cannot steal process output')
  const source = {path: 'other.md', content: `---
name: other
description: Try an unrelated execution's connection.
language: javascript
output: {type: object}
tools: [machine.service.write]
---
export default async function(input, tools) { return tools['machine.service.write']({connection: ${JSON.stringify(connection.connection)}, chars: 'unauthorized'}) }`}
  const otherRoot = await f.machine.prepare(buildComposition([source], 'other', [], ["machine.service.write"]), ["machine.service.write"])
  const denied = await f.machine.invoke(otherRoot, 'other', undefined, limits())
  assert.equal((await f.machine.run(denied)).status, 'failed')
  await f.machine.cancel(first)
  await until(f.connections, items => !items.length)
  assert.equal((await f.hosting.services.list() as any[])[0].observation.state, 'running')
  const nextRoot = await f.prepare('calculator', 'Number(input) * 2')
  const next = await f.machine.invoke(nextRoot, 'calculator', {service, count: 1}, limits())
  await until(f.connections, items => items.length === 1)
  await assert.rejects(f.hosting.services.io(service, t.signal), /already has a consumer/)
  await f.input(service, '21\n')
  assert.deepEqual(await f.machine.run(next), {status: 'completed', content: [42]})
})

test('host reopening records disconnection and never replays a process launch or stdin write', async t => {
  const f = await fixture(t)
  const service = await f.start(`process.stdin.on('data', data => process.stdout.write(data)); setInterval(() => {}, 1000)`, true)
  const root = await f.prepare()
  const execution = await f.machine.invoke(root, 'receiver', {service, count: 10}, limits())
  await until(f.connections, items => items.length === 1)
  await until(() => f.machine.inspect(execution), view => view.calls[0]?.outcome?.status === 'completed')
  const crash = await Array.fromAsync(f.store.read())
  await f.host.close()
  const reopened = await fixture(t, new MemoryStore(crash))
  assert.deepEqual(reopened.connections(), [])
  assert.equal((await reopened.hosting.services.list() as any[])[0].status, 'unknown')
  assert.equal((await reopened.machine.run(execution)).status, 'failed')
  const page = await reopened.machine.read(execution)
  assert.equal(page.records.filter(item => (item.content as any).closed).length, 1)
  assert.equal(reopened.machine.inspect(execution).calls.length, 1)
})

test('acknowledged service output frees the buffer while unacknowledged bytes remain readable', async t => {
  const f = await fixture(t)
  const service = await f.start(`process.stdin.on('data', data => process.stdout.write(data)); setInterval(() => {}, 1000)`)
  const {io} = await f.hosting.services.io(service, t.signal), signal = AbortSignal.timeout(10000)
  const text = 'a'.repeat(60000)
  let total = 0, last = 0
  for (let index = 0; index < 22; index++) {
    await io.write(text, false, signal)
    let received = 0
    while (received < text.length) {
      const output = await io.read(signal), content = output.content as {stdout: string}
      assert.ok(output.cursor > last)
      const replay = await io.read(signal)
      assert.ok(replay.cursor >= output.cursor)
      assert.ok((replay.content as {stdout: string}).stdout.startsWith(content.stdout), 'Reading does not consume bytes')
      received += content.stdout.length
      total += content.stdout.length
      io.acknowledge(output.cursor)
      last = output.cursor
    }
  }
  assert.equal(total, 1320000)
  assert.equal((await f.hosting.services.list() as any[])[0].observation.state, 'running')
  await io.write('', true, signal)
})

const requestProcess = (messages: Json[]) => `
  const fs = require('node:fs'), readline = require('node:readline')
  readline.createInterface({input: process.stdin}).on('line', line => fs.appendFileSync('replies', line + '\\n'))
  const bytes = Buffer.from(${JSON.stringify(messages.map(message => JSON.stringify(message) + '\n').join(''))})
  // Split UTF-8 and JSON frames independently of message boundaries.
  let offset = 0
  const timer = setInterval(() => {
    process.stdout.write(bytes.subarray(offset, offset + 7)); offset += 7
    if (offset >= bytes.length) clearInterval(timer)
  }, 1)
`

test('invalid process envelopes receive precise rejections without closing the connection or starting work', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([serviceRoutine()[1]!], 'answer'), [])
  const service = await f.start(requestProcess([
    {id:1,content:'READY'}, {id:'',content:'READY'}, {id:'missing'},
    {id:'extra',content:'READY',method:'answer'}, null,
    {id:'1',content:'READY'},
  ]))
  await f.connect(service, {root,entry:'answer',limits:{calls:0,steps:2,concurrency:1,timeout:5000}})
  const replies = await until(f.replies, values => values.some(value => value.outcome))
  assert.deepEqual(replies.slice(0, 5).map(value => [value.id,value.error.code]),
    [[1,-32600],['',-32600],['missing',-32600],['extra',-32600],[null,-32600]])
  assert.match(replies[0].error.message, /id must be a non-empty string/)
  assert.match(replies[1].error.message, /id must be a non-empty string/)
  assert.match(replies[2].error.message, /expected exactly content, id/)
  assert.match(replies[2].error.message, /missing: content; unexpected: none/)
  assert.match(replies[3].error.message, /missing: none; unexpected: method/)
  assert.equal(replies.filter(value => value.accepted).length, 1)
  assert.equal(replies.at(-1).id, '1', 'The machine never coerces a rejected numeric identity')
  assert.equal(replies.at(-1).outcome.status, 'completed')
  assert.equal(f.machine.executions.filter(value => value.requestId?.startsWith('input:')).length, 1)
  assert.equal(f.connections().length, 1)
  assert.deepEqual((f.hosting.connections.observations() as {errors:Json[]}).errors, [])
})

test('a failed recipient is visible beside a running service and a corrected request clears the diagnostic', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([{path: 'worker.md', content: `---
name: worker
description: Report an explicit failure or a successful result.
language: javascript
input: {type: string}
output: {type: string}
---
export default function(input) { if(input === 'bad') throw new Error('Observed computation failure'); return 'READY' }
`}], 'worker'), [])
  const service = await f.start(`
    const fs = require('node:fs'), readline = require('node:readline')
    readline.createInterface({input:process.stdin}).on('line', line => {
      if (line === 'retry') process.stdout.write(JSON.stringify({id:'next',content:'good'}) + '\\n')
      else fs.appendFileSync('replies',line + '\\n')
    })
    process.stdout.write(JSON.stringify({id:'first',content:'bad'}) + '\\n')
  `)
  await f.connect(service, {root,entry:'worker',limits:{calls:0,steps:2,concurrency:1,timeout:5000}})
  const first = (await until(f.replies, values => values.some(value => value.outcome))).find(value => value.outcome)
  assert.equal(first.outcome.status, 'failed')
  const start = f.hosting.bindings.find(binding => binding.id === "machine.service.start")!
  assert.ok('tool' in start)
  const observed = start.tool.observe!('launch-1') as any
  assert.equal(observed.status, 'running', 'Process lifetime differs from its recipient outcome')
  assert.equal(observed.io.connected, true)
  assert.match(observed.io.last_error, /Observed computation failure/)
  assert.ok(observed.io.last_error.includes(first.executionId))
  await f.input(service, 'retry\n')
  const replies = await until(f.replies, values => values.filter(value => value.outcome).length === 2)
  assert.equal(replies.at(-1).outcome.status, 'completed')
  assert.deepEqual((start.tool.observe!('launch-1') as any).io, {connected: true})
  assert.equal(f.machine.inspect(first.executionId).outcome!.status, 'failed', 'Recovery cannot rewrite the failed invocation')
})

test('invalid invocation arguments receive a correlated rejection and the same process can submit corrected work', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([{path:'echo.md',content:`---
name: echo
description: Echo structured input.
language: javascript
input: {type: object, properties: {text: {type: string}}, required: [text], additionalProperties: false}
output: {type: object}
---
export default function(input) { return input }
`}], 'echo'), [])
  const service = await f.start(requestProcess([
    {id:'one',content:JSON.stringify({text:'READY'})},
    {id:'missing',content:{}},
    {id:'one',content:{text:'READY'}},
    {id:'two',content:{text:'NEXT'}},
  ]))
  await f.connect(service, {root,entry:'echo',limits:{calls:0,steps:2,concurrency:1,timeout:5000}})
  const replies = await until(f.replies, values => values.filter(value => value.outcome).length === 2)
  assert.deepEqual(replies[0], {id:'one',error:{code:-32602,message:'Input of echo: $: expected object; received string. Values are not coerced: use the declared JSON type, not a string containing its representation.'}})
  assert.deepEqual(replies[1], {id:'missing',error:{code:-32602,message:'Input of echo: $: missing text (expected string). Supply this required field in the same object.'}})
  assert.deepEqual(replies.filter(value => value.outcome).map(value => value.outcome), [
    {status:'completed',content:{text:'READY'}}, {status:'completed',content:{text:'NEXT'}},
  ])
  assert.equal(replies.filter(value => value.accepted).length, 2)
  assert.equal(f.machine.executions.filter(value => value.requestId?.startsWith('input:')).length, 2, 'Rejected inputs admit no executions')
  assert.equal(f.connections().length, 1)
  assert.deepEqual((f.hosting.connections.observations() as {errors:Json[]}).errors, [])
})

test('uncertain finite admission produces neither a rejection nor a receipt and retains the process request bytes', async t => {
  for (const after of [false, true]) {
    const store = new FaultStore(), f = await fixture(t, store)
    const root = await f.machine.prepare(buildComposition([serviceRoutine()[1]!], 'answer'), [])
    const service = await f.start(`
      const fs = require('node:fs'), readline = require('node:readline')
      readline.createInterface({input:process.stdin}).on('line', line => {
        if (line === 'go') process.stdout.write(JSON.stringify({id:'one',content:'READY'}) + '\\n')
        else fs.appendFileSync('replies', line + '\\n')
      })
    `)
    await f.connect(service, {root,entry:'answer',limits:{calls:8,steps:16,concurrency:1,timeout:5000}})
    store.after = after; store.failAt = f.machine.revision
    await f.input(service, 'go\n')
    await until(() => f.machine.available, value => !value)
    await until(f.connections, values => !values.length)
    assert.deepEqual(await f.replies(), [])
    assert.match((await f.output(service)).stdout, /READY/)
    const records = await Array.fromAsync(store.read())
    assert.equal(records.some(record => JSON.parse(record).commit.events.some((event: any) =>
      event.type === 'execution.started' && event.requestId?.startsWith('input:'))), after)
    await assert.rejects(f.close(), storageCleanupFailure)
  }
})

test('direct process requests invoke fresh generation and classification routines without an authored intermediary', async t => {
  const requests: any[] = []
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture-key'}, async (url, init) => {
    const request = new Request(url, init), body = await request.json()
    requests.push(body)
    if (request.url.endsWith('/systemone')) return Response.json(classification)
    return Response.json({id: 'generated', choices: [{index: 0, finish_reason: 'stop', message: {role: 'assistant', content: 'READY'}}], usage: {total_tokens: 12}})
  })
  const f = await fixture(t, new MemoryStore(), catalog)
  const source = {path: 'generate.md', content: `---
name: generate
description: Return the requested word.
model: {provider: openrouter, id: deepseek/deepseek-v4-flash}
---
Return exactly READY.
`}
  const root = await f.machine.prepare(buildComposition([source], 'generate'), ['openrouter-deepseek-flash'])
  const service = await f.start(requestProcess([{id: 'one', content: 'first 🌍'}, {id: 'two', content: 'second'}, {id: 'one', content: 'first 🌍'}]))
  await f.connect(service, {root, entry: 'generate', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}})
  const replies = await until(f.replies, values => values.filter(value => value.outcome).length === 3)
  const results = replies.filter(value => value.outcome)
  assert.equal(requests.length, 2, 'Same-ID redelivery observes the original result without a second model call')
  assert.notEqual(results[0].executionId, results[1].executionId)
  assert.equal(results[0].executionId, results[2].executionId)
  for (const result of results) assert.deepEqual(result.outcome, {status: 'completed', content: 'READY'})
  assert.ok(!JSON.stringify(requests[1]).includes('first 🌍'), 'Fresh invocation does not inherit prior context')
  const reconnected = new Endpoint(f.machine, clock, service, {root, entry: 'generate', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}})
  assert.equal((await reconnected.accept({id: 'one', content: 'first 🌍'})).executionId, results[0].executionId, 'Rebinding the same source preserves request identity')
  await assert.rejects(reconnected.accept({id: 'one', content: 'changed'}), /Conflicting/)
  assert.equal(requests.length, 2)
  await f.hosting.services.stop(service)
  const classify = {path: 'classify.md', content: readFileSync(new URL('../bundles/classify/classify.md', import.meta.url), 'utf8')}
  const classified = await f.machine.prepare(buildComposition([classify], 'classify-text'), ['openrouter-jev'])
  const next = await f.start(requestProcess([{id: 'decision', content: 'A duplicate charge needs attention now.'}]))
  await f.connect(next, {root: classified, entry: 'classify-text', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}})
  const decision = (await until(f.replies, values => values.some(value => value.id === 'decision' && value.outcome))).find(value => value.id === 'decision' && value.outcome)
  assert.deepEqual(decision.outcome, {status: 'completed', content: answers})
  assert.equal(requests.length, 3)
  const denied = await f.machine.start('connector', {id: next, recipient: {root: classified, entry: 'classify-text', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}}}, grants, limits())
  assert.equal((await f.machine.run(denied)).status, 'failed', 'A connection cannot expand model grants')
  assert.equal(requests.length, 3)
  await f.hosting.services.stop(next)

  const residentSource = {...source, content: source.content.replace('description: Return the requested word.', 'description: Answer while retaining prior exchanges.\nconversation: true\nport: {input: true, output: true, limits: {messages: 128, bytes: 65536, pending: 16}}')}
  const residentRoot = await f.machine.prepare(buildComposition([residentSource], 'generate'), ['openrouter-deepseek-flash'])
  const resident = await f.machine.invoke(residentRoot, 'generate', undefined, limits())
  const live = await f.start(`
    const fs = require('node:fs'), readline = require('node:readline')
    let replied = false
    readline.createInterface({input: process.stdin}).on('line', line => {
      fs.appendFileSync('replies', line + '\\n')
      const value = JSON.parse(line)
      if (value.kind === 'message' && !replied) {
        replied = true; process.stdout.write(JSON.stringify({id: 'followup', content: 'Use the retained first input.'}) + '\\n')
      }
    })
    process.stdout.write(JSON.stringify({id: 'initial', content: 'Retain MARKER-987.'}) + '\\n')
  `)
  await f.connect(live, {execution: resident})
  await until(f.replies, values => values.filter(value => value.executionId === resident && value.kind === 'message').length === 2)
  assert.equal(requests.length, 5)
  assert.ok(JSON.stringify(requests[4]).includes('MARKER-987'), 'Stateful generation retains prior input')
  assert.ok(JSON.stringify(requests[4]).includes('Use the retained first input.'))
  await f.machine.cancel(resident)
  await until(f.connections, values => values.length === 0)
})

test('a resident code composition retains state across process and other-source input, including binary content', async t => {
  const f = await fixture(t)
  const source = {path: 'resident.md', content: `---
name: resident
description: Retain received content and publish accumulated state.
language: javascript
port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 16}}
---
export default async function(input, tools, context) { const values=[]; for(;;) {values.push((await context.receive()).content); context.emit(values)} }`}
  const root = await f.machine.prepare(buildComposition([source], 'resident'), [])
  const execution = await f.machine.invoke(root, 'resident', undefined, limits())
  await until(() => f.machine.inspect(execution), view => view.waitingInput)
  const media = {parts: [{text: 'Binary input'}, {mediaType: 'application/octet-stream', raw: Buffer.from([0, 255, 128, 10, 13, 42]).toString('base64')}]}
  const service = await f.start(requestProcess([{id: 'one', content: 'first'}, {id: 'two', content: media}]))
  await f.connect(service, {execution})
  await until(f.replies, values => values.some(value => Array.isArray(value.content) && value.content.length === 2))
  const otherSource = new Endpoint(f.machine, clock, 'independent-source', {execution})
  const receipt = await otherSource.accept({id: 'one', content: 'third'})
  assert.equal(receipt.executionId, execution)
  const values = await until(f.replies, replies => replies.some(value => value.content?.length === 3))
  const output = values.find(value => value.content?.length === 3)
  assert.deepEqual(output.content, ['first', media, 'third'])
  assert.deepEqual(Buffer.from(output.content[1].parts[1].raw, 'base64'), Buffer.from([0, 255, 128, 10, 13, 42]))
  assert.equal(f.machine.inspect(execution).calls.length, 0, 'Resident waiting and deterministic processing require no inference')
  await f.hosting.services.stop(service)
  await until(f.connections, values => values.length === 0)
  assert.deepEqual((f.hosting.connections.observations() as {errors: Json[]}).errors, [], 'An explicit source stop is not an IO failure')
  await otherSource.accept({id: 'after-stop', content: 'fourth'})
  const continued = await until(() => f.machine.read(execution), value => value.records.some(record => Array.isArray(record.content) && record.content.length === 4))
  assert.deepEqual(continued.records.at(-1)!.content, ['first', media, 'third', 'fourth'])
  await f.machine.cancel(execution)
  await until(f.connections, values => values.length === 0)
  await assert.rejects(otherSource.accept({id: 'late', content: 'late'}))
})

test('unacknowledged port admission never releases source output, including a lost storage acknowledgement', async t => {
  for (const after of [false, true]) {
    const store = new FaultStore(), f = await fixture(t, store)
    const service = await f.start(`process.stdin.on('data', data => process.stdout.write(data)); setInterval(() => {}, 1000)`)
    const root = await f.prepare(), execution = await f.machine.invoke(root, 'receiver', {service, count: 10}, limits())
    await until(() => f.machine.inspect(execution), view => view.waitingInput && view.calls[0]?.outcome?.status === 'completed')
    const before = f.machine.revision
    store.after = after; store.failAt = before
    await f.input(service, '"retained"\n')
    await until(() => f.machine.available, value => !value)
    const page = await f.output(service)
    assert.ok(page.stdout.includes('retained'), 'Source bytes stay retained without a durable receipt')
    const records = await Array.fromAsync(store.read())
    assert.equal(records.slice(before).some(record => JSON.parse(record).commit.events.some((event: any) =>
      event.type === 'port.message' && event.executionId === execution && event.message.direction === 'input')), after)
    await assert.rejects(f.close(), storageCleanupFailure)
  }
})

test('fresh input receipts survive machine reopening without repeating completed work', async t => {
  const first = await fixture(t)
  const root = await first.machine.prepare(buildComposition([serviceRoutine()[1]!], 'answer'), [])
  const recipient = {root, entry: 'answer', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}}
  const input = {id: 'webhook-event', content: 'READY'}
  const endpoint = new Endpoint(first.machine, clock, 'retained-source', recipient)
  const receipt = await endpoint.accept(input)
  const outcome = await first.machine.run(receipt.executionId)
  assert.deepEqual(outcome, {status: 'completed', content: 'READY'})
  await first.host.close()
  const reopened = await fixture(t, new MemoryStore(await Array.fromAsync(first.store.read())))
  const recovered = new Endpoint(reopened.machine, clock, 'retained-source', recipient)
  const revision = reopened.machine.revision
  assert.deepEqual(await recovered.accept(input), receipt)
  assert.equal(reopened.machine.revision, revision, 'Returning an existing receipt admits no new work')
  assert.equal(reopened.machine.executions.length, 1)
  await assert.rejects(recovered.accept({...input, content: 'changed'}), /Conflicting start request identity/)
  assert.equal(reopened.machine.revision, revision)
  assert.deepEqual(await Array.fromAsync(recovered.observe(receipt.executionId, AbortSignal.timeout(2000))), [{executionId: receipt.executionId, outcome}])
})

test('finite endpoint observation releases its listener before yielding a terminal result to a stalled transport', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([serviceRoutine()[1]!], 'answer'), [])
  const endpoint = new Endpoint(f.machine, clock, 'source', {root, entry: 'answer', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}})
  const receipt = await endpoint.accept({id: 'one', content: 'READY'})
  assert.equal((await f.machine.run(receipt.executionId)).status, 'completed')
  const output = endpoint.observe(receipt.executionId, new AbortController().signal)
  assert.deepEqual((await output.next()).value, {executionId: receipt.executionId, outcome: {status: 'completed', content: 'READY'}})
  await f.host.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await output.next()).done, true)
})

test('malformed, incomplete and oversized process frames end observation without admitting work or releasing bytes', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([serviceRoutine()[1]!], 'answer'), [])
  for (const [source, reason] of [
    [JSON.stringify('{"id":'), /incomplete/],
    [JSON.stringify('{"id": nope}\n'), /JSON|Unexpected/],
    ["JSON.stringify({id:'large',content:'x'.repeat(1048576)}) + '\\n'", /1048576 bytes/],
  ] as const) {
    const service = await f.start(`process.stdin.once('data', () => process.stdout.write(${source}, () => process.exit(0)))`)
    await f.connect(service, {root, entry: 'answer', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}})
    await f.input(service, 'go')
    await until(f.connections, values => !values.length)
    const errors = (f.hosting.connections.observations() as {errors: {service: string; error: string}[]}).errors
    assert.match(errors.find(value => value.service === service)!.error, reason)
    assert.ok((await f.output(service)).cursor > 0, 'Unadmitted source bytes remain observable')
    assert.equal(f.machine.executions.filter(value => value.requestId?.startsWith('input:')).length, 0)
  }
})

test('a media message larger than a read page passes through a process, native routine and stdin with exact bytes', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([serviceRoutine()[1]!], 'answer'), [])
  const service = await f.start(`
    const fs = require('node:fs'), readline = require('node:readline')
    readline.createInterface({input: process.stdin}).on('line', line => fs.appendFileSync('replies', line + '\\n'))
    const content = {parts:[{mediaType:'application/octet-stream',raw:Buffer.alloc(576216, 173).toString('base64')}]}
    process.stderr.write('Diagnostic survives acknowledged output\\n')
    process.stdout.write(JSON.stringify({id:'photo-sized',content}) + '\\n')
  `)
  await f.connect(service, {root, entry: 'answer', limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}})
  const replies = await until(f.replies, values => values.some(value => value.outcome))
  const result = replies.find(value => value.outcome)
  assert.equal(result.outcome.status, 'completed')
  assert.equal(result.id, 'photo-sized')
  assert.deepEqual(Buffer.from(result.outcome.content.parts[0].raw, 'base64'), Buffer.alloc(576216, 173))
  assert.deepEqual((f.hosting.connections.observations() as {errors: Json[]}).errors, [])
  assert.match((await f.hosting.services.list() as any[])[0].observation.stderr, /Diagnostic survives acknowledged output/)
})

test('a photo-sized process input can cross a code composition and model call with retained step state', async t => {
  const requests: any[] = []
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter:'fixture-key'}, async (_, init) => {
    requests.push(JSON.parse(String(init!.body)))
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'READY'}}]})
  })
  const f = await fixture(t, new MemoryStore(), catalog)
  const root = await f.machine.prepare(buildComposition([
    {path:'forward.md',content:`---
name: forward
description: Retain input while a child interprets its media.
language: javascript
input: {type: object}
tools: [vision]
---
export default async function(input, tools) { return tools['vision'](input) }`},
    {path:'vision.md',content:`---
name: vision
description: Interpret the original photo.
input: {type: object}
model: {provider: openrouter, id: minimax/minimax-m3}
---
Read the image.
`},
  ], 'forward'), ['openrouter-minimax-m3'])
  const service = await f.start(`
    const fs = require('node:fs'), readline = require('node:readline')
    readline.createInterface({input:process.stdin}).on('line',line=>fs.appendFileSync('replies',line+'\\n'))
    const content={parts:[{mediaType:'image/jpeg',raw:Buffer.alloc(750000,173).toString('base64')}]}
    process.stdout.write(JSON.stringify({id:'photo',content})+'\\n')
  `)
  await f.connect(service, {root,entry:'forward',limits:{calls:8,steps:16,concurrency:1,timeout:10000}})
  const replies = await until(f.replies, values => values.some(value => value.outcome))
  assert.deepEqual(replies.find(value => value.outcome).outcome, {status:'completed',content:'READY'})
  assert.equal(requests.length, 1)
  const media = requests[0].messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : [])
    .find((part: any) => part.type === 'image_url')
  assert.deepEqual(Buffer.from(media.image_url.url.split(',')[1], 'base64'), Buffer.alloc(750000,173))
})
