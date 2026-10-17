import {LocalComputerResource} from '../components/computer/resource.ts'
import {HttpServiceDriver} from '../composition/http-service.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compose } from '../composition/compose.ts'
import { Hosting } from '../composition/hosting.ts'
import type { HostedServiceDriver } from '../machine/service-driver.ts'
import { Host } from '../composition/host.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { stateTools } from '../machine/state.ts'
import type { Json } from '../machine/memory/value.ts'
import { address } from '../machine/memory/value.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { program } from './helpers.ts'
import { Development } from '../composition/development.ts'
import { developmentAccess } from '../composition/development.ts'
import { buildFixture } from './fixtures/build.ts'

const files = [
  {uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from('<!doctype html><title>Tracker</title><link rel="stylesheet" href="style.css"><h1>Tracker</h1><script src="app.js"></script>').toString('base64')},
  {uri: 'file:///style.css', mimeType: 'text/css', blob: Buffer.from('h1 {color: green}').toString('base64')},
  {uri: 'file:///app.js', mimeType: 'text/javascript', blob: Buffer.from('document.title = "Ready"').toString('base64')},
]
const clock = new SystemClock()
async function fixture(t: TestContext, store = new MemoryStore(), native = false) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-hosting-')), code = new JavaScript()
  const workspace = native ? new Workspace(directory) : undefined
  let hosting!: Hosting
  const machine = await compose(store, machine => {
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), ...(workspace ? [new ProcessServiceDriver(machine, clock, workspace, new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock))] : [])])
    return [...hosting.bindings, ...stateTools(machine.state!, 'user'), program(() => ({state: null, consume: [], calls: [], result: {status: 'completed', content: []}})),
      {id: 'publish', version: '1', definition: {name: 'publish', description: 'Explicitly publish a site under reviewed permissions'},
        step: ({input, calls, results}) => calls.length
          ? {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}
          : {state: null, consume: [], calls: [{target: "machine.service.serve", args: input!}]}},
      {id: 'replace', version: '1', definition: {name: 'replace', description: 'Explicitly replace a site under reviewed permissions'},
        step: ({input, calls, results}) => calls.length
          ? {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}
          : {state: null, consume: [], calls: [{target: "machine.service.replace", args: input!}]}}]
  }, 2, {load: compositionLoader(new ModelCatalog([]), ["machine.state.read", "machine.state.write"], code)})
  const host = new Host(machine, {token: 'x'.repeat(32), entry: {target: 'main', permissions: []}, limits: {calls: 64, steps: 192, concurrency: 2, timeout: 300000}}, clock, [hosting.resource, hosting.scheduleResource])
  await host.listen()
  t.after(async () => { await host.close(); await code.close(); await workspace?.close(); await rm(directory, {recursive: true, force: true}) })
  let sequence = 0
  const call = (name: string, input: Json) => {
    const binding = hosting.bindings.find(item => item.id === name)!
    if (!('tool' in binding)) throw new Error('Missing hosting tool')
    return binding.tool.execute(input, {id: `call-${++sequence}`, signal: new AbortController().signal})
  }
  const serve = async (root: string) => {
    const id = await machine.start('publish', {name: 'Tracker', root, index: 'file:///index.html'}, ["machine.service.serve", "machine.state.read", "machine.state.write"],
      {calls: 4, steps: 8, concurrency: 2, deadline: clock.now() + 10000})
    const result = await machine.run(id)
    assert.equal(result.status, 'completed', JSON.stringify(result))
    const record = result.content as {id: string}
    const item = (await hosting.services.list()).find(item => (item as {id: string}).id === record.id) as {observation: {url: string}}
    return {id: record.id, url: item.observation.url}
  }
  return {machine, hosting, host, code, call, serve, store}
}

test('serve rejects workspace paths and missing installations without admitting a service', async t => {
  const f = await fixture(t)
  for (const [root, error] of [['blade-runner-site', 'Invalid content reference'], [address('missing installation'), 'Unknown site installation']] as const) {
    assert.deepEqual(await f.call("machine.service.serve", {name: 'Site', root, index: 'file:///index.html'}),
      {isError: true, content: {error}})
  }
  assert.deepEqual(await f.hosting.services.list(), [])
})

test('an unknown service stop is a known refusal without changing existing service intent', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([], null, [], [], [], files), [])
  const live = await f.serve(root)
  const before = await f.machine.state!.get('machine.services', 'entries')
  const rejected = await f.call("machine.service.stop", {id: 'service:invented'})
  assert.equal(rejected.isError, true)
  assert.match(JSON.stringify(rejected.content), /No stop was performed.*exact id/)
  assert.deepEqual(await f.machine.state!.get('machine.services', 'entries'), before)
  assert.equal((await fetch(live.url)).status, 200)
  assert.equal((await f.call("machine.service.stop", {id: live.id})).isError, false)
})

test('invalid native URL is a known rejection before any process or service exists', async t => {
  const f = await fixture(t, new MemoryStore(), true)
  const rejected = await f.call("machine.service.start", {name: 'Invalid URL', command: process.execPath,
    args: ['-e', 'process.stdout.write("must not launch")'], url: 'http://localhost:8080'})
  assert.deepEqual(rejected, {isError: true, content: {error: 'Service UI must use a loopback HTTP URL'}})
  assert.deepEqual(await f.hosting.services.list(), [])
})

test('static resource-only installations serve normal HTTP with isolated origins and no executions', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([], null, [], [], [], files), [])
  const first = await f.serve(root), second = await f.serve(root)
  const declarations = await f.machine.state!.get('machine.services', 'entries')
  const closure = importBundle(await f.machine.export(address(declarations.value)))
  assert.ok(closure.memory.has(root), 'Service intent retains its installation through an explicit content edge')
  assert.notEqual(new URL(first.url).origin, new URL(second.url).origin)
  const html = await fetch(first.url)
  assert.equal(html.status, 200); assert.match(await html.text(), /Tracker/)
  assert.equal(html.headers.get('content-security-policy'), 'frame-ancestors http://127.0.0.1:* http://localhost:*')
  assert.equal((await fetch(first.url + 'style.css')).headers.get('content-type'), 'text/css')
  assert.equal(await (await fetch(first.url + 'app.js')).text(), 'document.title = "Ready"')
  assert.equal(await (await fetch(first.url, {method: 'HEAD'})).text(), '')
  assert.equal((await fetch(new URL(first.url).origin)).status, 404)
  const favicon = await fetch(new URL('/favicon.ico', first.url))
  assert.equal(favicon.status, 204)
  assert.equal(await favicon.text(), '')
  assert.equal((await fetch(new URL('/favicon.ico', first.url), {method: 'POST'})).status, 404)
  assert.equal((await fetch(new URL('/favicon.ico', first.url), {headers: {Origin: new URL(second.url).origin}})).status, 403)
  assert.equal((await fetch(first.url, {headers: {Origin: new URL(second.url).origin}})).status, 403)
  assert.equal((await fetch(first.url + '%2e%2e%2fsecret')).status, 400)
  assert.equal((await fetch(first.url + 'api/calls/absent', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{"requestId":"test"}'})).status, 409)
  assert.equal(f.machine.executions.length, 2, 'Only the two explicit publication calls ran; serving and viewing start no program')
  await f.hosting.services.stop(first.id)
  await assert.rejects(fetch(first.url))
  assert.equal((await fetch(second.url)).status, 200, 'Stopping one site leaves another available')
})

test('development packages parameterized MIME resources and serves exact types and bytes over HTTP', async t => {
  const f = await fixture(t)
  const author = buildFixture()
  const tools = new Development(developmentAccess(f.machine), [], {calls: 10, steps: 20, concurrency: 2, timeout: 20000}, new SystemClock(), [], author.files).bindings
  const build = tools.find(binding => binding.id === "machine.package.build")!
  assert.ok('tool' in build)
  const resources = files.map((file, index) => ({uri: file.uri, text: Buffer.from(file.blob, 'base64').toString('utf8'),
    mimeType: index === 0 ? 'Text/HTML; Charset="UTF-8"' : file.mimeType + '; charset=utf-8'}))
  const result = await build.tool.execute(author.capture({sources: [], resources}), {id: 'build', signal: new AbortController().signal})
  assert.equal(result.isError, false, JSON.stringify(result.content))
  const root = (result.content as {root: string}).root
  const bytes = await f.machine.export(root)
  const installation = await f.machine.prepare(bytes, [])
  const site = await f.serve(installation)
  for (const resource of resources) {
    const response = await fetch(site.url + (resource.uri.endsWith('index.html') ? '' : new URL(resource.uri).pathname.slice(1)))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), resource.mimeType)
    assert.equal(await response.text(), resource.text)
  }
  assert.deepEqual(await f.machine.export(root), bytes, 'Interpretation cannot rewrite accepted bundle content')
  // Manifest resources retain file bytes. Charset is metadata, not a request
  // to convert UTF-8 text: only malformed MIME parameters are refused here.
  for (const [mimeType, expected] of [['text/plain; charset', /resources\[0\]\.mimeType.*parameter/],
    ['text/plain; charset=utf-8; charset=latin1', /duplicate MIME parameter/]] as const) {
    const failed = await build.tool.execute(author.capture({sources: [], resources: [{uri: 'file:///index.html', mimeType, text: 'é'}]}),
      {id: 'refuse', signal: new AbortController().signal})
    assert.equal(failed.isError, true)
    assert.match((failed.content as {error: string}).error, expected)
  }
})

test('scoped HTTP calls use real Control receipts and shared data, excluding other services and private exports', async t => {
  const f = await fixture(t)
  const source = {path: 'save.md', content: `---
name: save
description: Store the submitted value.
language: javascript
input: {type: string}
output: {type: object}
tools: [machine.state.write]
---
export default async function(input, tools) { return tools['machine.state.write']({key:'tracker',version:0,value:input}) }`}
  const root = await f.machine.prepare(buildComposition([source], 'save', [], ["machine.state.write"], [], files), ["machine.state.write"])
  const first = await f.serve(root), second = await f.serve(root)
  const post = (input: string, requestId = 'one') => fetch(first.url + 'api/calls/save', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({requestId, input})})
  const response = await post('READY'), receipt = await response.json() as {executionId: string}
  assert.equal(response.status, 202, JSON.stringify(receipt))
  assert.deepEqual(await (await post('READY')).json(), receipt)
  assert.equal((await post('different')).status, 409)
  assert.equal((await f.machine.run(receipt.executionId)).status, 'completed')
  const status = await fetch(first.url + 'api/executions/' + encodeURIComponent(receipt.executionId))
  assert.equal(status.status, 200); assert.equal((await status.json() as any).outcome.status, 'completed')
  assert.equal((await fetch(second.url + 'api/executions/' + encodeURIComponent(receipt.executionId))).status, 409)
  assert.equal((await f.machine.state!.get('user', 'tracker')).value, 'READY')
  assert.equal(f.machine.executions.length, 3, 'Two explicit publications and one HTTP invocation')
  const inspect = (grants: string[]) => {
    const binding = new Development(developmentAccess(f.machine), grants, {calls: 10, steps: 20, concurrency: 2, timeout: 20000}, clock).bindings
      .find(binding => binding.id === "machine.execution.observe")!
    assert.ok('tool' in binding)
    return binding.tool.execute({execution: receipt.executionId}, {id: 'review-site', signal: new AbortController().signal})
  }
  const review = await inspect(["machine.state.write"])
  assert.equal(review.isError, false, JSON.stringify(review))
  assert.equal((review.content as any).root, root)
  assert.equal((review.content as any).outcome.status, 'completed')
  assert.equal((await inspect([])).isError, true, 'A site receipt cannot widen the reviewer grants')
  await f.host.close()
  const reopened = await fixture(t, new MemoryStore(await Array.fromAsync(f.store.read())))
  assert.equal((await reopened.machine.state!.get('user', 'tracker')).value, 'READY')
  const sites = await reopened.hosting.services.list() as any[]
  assert.equal(sites.length, 2)
  assert.equal((await fetch(sites[0].observation.url)).status, 200)
  assert.equal(reopened.machine.executions.length, 3, 'Restoration does not issue native or model calls')
})

test('a native service owns a real process beyond its initiating call and joins explicit stop', async t => {
  const f = await fixture(t, new MemoryStore(), true)
  const result = await f.call("machine.service.start", {name: 'Background monitor', command: process.execPath,
    args: ['-e', 'process.stdout.write("READY"); setInterval(() => {}, 1000)']})
  assert.equal(result.isError, false)
  const id = (result.content as {id: string}).id
  let observation: any
  for (let attempt = 0; attempt < 100; attempt++) {
    observation = (await f.hosting.services.list() as any[])[0].observation
    if (observation.stdout === 'READY') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(observation.stdout, 'READY'); assert.equal(observation.state, 'running')
  assert.equal((await f.hosting.services.stop(id)).status, 'stopped')
  assert.equal((await f.hosting.services.list() as any[])[0].observation, undefined)
})

test('a declared service URL is probed before the receipt and its readiness is reported, not assumed', async t => {
  const f = await fixture(t, new MemoryStore(), true)
  const port = 18000 + Math.floor(Math.random() * 20000)
  // The server starts listening 700 milliseconds after the process is spawned.
  const started = Date.now()
  const result = await f.call("machine.service.start", {name: 'Late listener', command: process.execPath, url: `http://127.0.0.1:${port}/`,
    args: ['-e', `setTimeout(() => require('http').createServer((_, res) => res.end('ok')).listen(${port}, '127.0.0.1'), 700); setInterval(() => {}, 1000)`]})
  assert.equal(result.isError, false, JSON.stringify(result.content))
  assert.equal((result.content as {ready: boolean}).ready, true, 'The receipt reports a listening interface')
  assert.ok(Date.now() - started >= 600, 'The start waited for the listener instead of returning at spawn')
  const item = (await f.hosting.services.list() as any[]).find(item => item.id === (result.content as {id: string}).id)
  assert.deepEqual({url: item.observation.url, ready: item.observation.ready}, {url: `http://127.0.0.1:${port}/`, ready: true})
  await f.hosting.services.stop(item.id)
  // A process that never listens and exits is reported without a listening interface.
  const gone = await f.call("machine.service.start", {name: 'No listener', command: process.execPath, url: `http://127.0.0.1:${port + 1}/`, args: ['-e', 'setTimeout(() => process.exit(0), 100)']})
  assert.equal((gone.content as {ready?: boolean}).ready, false)
})

test('a program root that is no retained directory is refused with the root it needs', async t => {
  const f = await fixture(t, new MemoryStore(), true)
  const refused = await f.call("machine.service.start", {name: 'Wrong root', program: {root: 'sha256:' + 'a'.repeat(64), entry: 'server.mjs'}})
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /No retained directory at sha256:a+\. program\.root is the retained directory root for the program's files.*Nothing was started/)
  assert.equal((await f.hosting.services.list()).length, 0)
})

test('a service whose process exits by itself is started again after a delay', async t => {
  const f = await fixture(t, new MemoryStore(), true)
  const result = await f.call("machine.service.start", {name: 'Finite resident', command: process.execPath, args: ['-e', 'process.stdout.write("DONE")']})
  assert.equal(result.isError, false)
  let record: any
  for (let attempt = 0; attempt < 100; attempt++) {
    record = (await f.hosting.services.list())[0]
    if (record.status === 'completed') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(record.status, 'completed'); assert.equal(record.observation.stdout, 'DONE')
  assert.equal(record.reason, 'The service exited on its own. Services restarts it in 1 s')
  for (let attempt = 0; attempt < 400 && !((await f.hosting.services.record(record.id))!.incarnation! >= 1); attempt++) await new Promise(resolve => setTimeout(resolve, 10))
  const restarted = (await f.hosting.services.record(record.id))!
  assert.deepEqual([restarted.desired, restarted.incarnation, restarted.restarts], ['running', 1, 1])
})

test('nonzero native exit is a service failure that is restarted after a delay, not successful completion', async t => {
  const f = await fixture(t, new MemoryStore(), true)
  await f.call("machine.service.start", {name: 'Broken service', command: process.execPath, args: ['-e', 'process.exitCode = 7']})
  let record: any
  for (let attempt = 0; attempt < 100; attempt++) {
    record = (await f.hosting.services.list())[0]
    if (record.status === 'failed') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(record.status, 'failed'); assert.equal(record.observation.exitCode, 7)
  assert.equal(record.reason, 'Service exited with 7. Services restarts it in 1 s')
  assert.equal(record.desired, 'running')
})

test('concurrent HTTP requests cannot race past the site execution limit', async t => {
  const store = new class extends MemoryStore {
    override async append(sequence: number, record: string): Promise<void> {
      await new Promise(resolve => setTimeout(resolve, 5))
      await super.append(sequence, record)
    }
  }()
  const f = await fixture(t, store)
  const root = await f.machine.prepare(buildComposition([{path: 'hold.md', content: `---
name: hold
description: Await explicit input.
language: javascript
port: {input: true, output: false, limits: {messages: 16, bytes: 1024, pending: 8}}
---
export default async function(input, tools, context) { return (await context.receive()).content }
`}], 'hold', [], [], [], files), [])
  const site = await f.serve(root)
  const post = (requestId: string) => fetch(site.url + 'api/calls/hold', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({requestId})})
  for (let i = 0; i < 7; i++) assert.equal((await post(String(i))).status, 202)
  const batch = await Promise.all(Array.from({length: 4}, (_, i) => post(`race-${i}`)))
  assert.equal(batch.filter(response => response.status === 202).length, 1)
  assert.equal(f.machine.executions.filter(execution => execution.requestId?.startsWith('site:')).length, 8)
  assert.equal((await post('0')).status, 202, 'A full site can still return an accepted receipt')
})

test('the running host delivers finite scheduled work without a conversation and preserves its data on reopen', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([{path: 'monitor.md', content: `---
name: monitor
description: Count observed background occurrences.
language: javascript
output: {type: object}
tools: [machine.state.read, machine.state.write]
---
export default async function(input, tools) { const value=await tools["machine.state.read"]({key:'ticks'}); return tools["machine.state.write"]({key:'ticks',version:value.version,value:(value.value ?? 0)+1}) }
`}], 'monitor', [], ["machine.state.read", "machine.state.write"]), ["machine.state.read", "machine.state.write"])
  await f.hosting.schedules.create({name: 'Counter', root, entry: 'monitor', start: Date.now() + 100,
    interval: 1000, until: Date.now() + 15000, maxRuns: 2, missed: 'latest', limits: {calls: 2, steps: 8, concurrency: 1, timeout: 5000}},
    'host-counter', {kind: 'host', permissions: ["machine.state.read", "machine.state.write"]})
  let status = ''
  for (let attempt = 0; attempt < 160; attempt++) {
    status = (await f.hosting.schedules.read() as any).items[0].status
    if (status === 'completed' && f.machine.executions.every(execution => execution.outcome)) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(status, 'completed')
  assert.equal((await f.machine.state!.get('user', 'ticks')).value, 2)
  assert.equal(f.machine.executions.length, 2)
  assert.ok(f.machine.executions.every(execution => execution.outcome?.status === 'completed'), JSON.stringify(f.machine.executions.map(execution => execution.outcome)))
  await f.host.close()
  const reopened = await fixture(t, new MemoryStore(await Array.fromAsync(f.store.read())))
  await reopened.hosting.schedules.tick()
  assert.equal(reopened.machine.executions.length, 2)
  assert.equal((await reopened.machine.state!.get('user', 'ticks')).value, 2)
})

test('the replacement Tool identity does not depend on driver activation order', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-hosting-order-')), workspace = new Workspace(directory)
  const replacement = async (order: (drivers: readonly HostedServiceDriver[]) => readonly HostedServiceDriver[]) => {
    const machine = await compose(new MemoryStore(), [], 1)
    t.after(() => machine.close())
    const hosting = new Hosting(machine, clock, order([new HttpServiceDriver(machine, clock),
      new ProcessServiceDriver(machine, clock, workspace, new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock))]))
    t.after(() => hosting.resource.close?.())
    return hosting.bindings.find(binding => binding.id === 'machine.service.replace')!.version
  }
  t.after(async () => {await workspace.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(await replacement(drivers => drivers), await replacement(drivers => drivers.toReversed()))
})

test('a replacement takes the configuration inspection shows, and an invalid one is refused before any effect', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([], null, [], [], [], files), [])
  const first = await f.serve(root)
  const shown = ((await f.hosting.services.list()).find(item => (item as {id: string}).id === first.id) as {configuration: Record<string, Json>}).configuration
  assert.ok('authority' in shown, 'Inspection shows what the driver derived')
  const strings = (value: Json): Json => Array.isArray(value) ? value.map(strings) : value && typeof value === 'object'
    ? typeof (value as {$ref?: unknown}).$ref === 'string' ? (value as {$ref: string}).$ref : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strings(item)])) : value
  const replace = async (configuration: Json) => {
    const id = await f.machine.start('replace', {id: first.id, configuration}, ["machine.service.replace", "machine.state.read", "machine.state.write"],
      {calls: 4, steps: 8, concurrency: 2, deadline: clock.now() + 10000})
    return f.machine.run(id)
  }
  const replaced = await replace(strings(shown))
  assert.equal(replaced.status, 'completed', JSON.stringify(replaced))
  const current = replaced.content as {id: string}
  assert.notEqual(current.id, first.id)
  const item = (await f.hosting.services.list()).find(item => (item as {id: string}).id === current.id) as {observation: {url: string}}
  assert.match(await (await fetch(item.observation.url)).text(), /Tracker/)
  const refused = await replace({name: 'Tracker', index: 'file:///index.html'})
  assert.equal(refused.status, 'failed', 'A configuration the start Tool refuses is a refusal, not an unknown effect')
  assert.deepEqual(f.machine.unresolvedCalls, [])
})
