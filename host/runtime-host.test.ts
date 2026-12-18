import {unavailableTool} from '../runtime/models/tool-result.ts'
import type {InvocationContext} from '../runtime/control/executor.ts'
import {JsRunner} from '../adapters/runners/js.ts'
import {generationBinding} from '../tests/fixtures/generation-binding.ts'
import assert from 'node:assert/strict'
import {chmod, mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {Listener} from '../server/listener.ts'
import {LocalModels, runtimeModelDestinations} from './local-models.ts'
import {OperatorCredentials} from './operator-credentials.ts'
import {packageLimits} from './package-limits.ts'
import {RuntimeHost} from './runtime-host.ts'
import {runtimeServer} from './runtime-server.ts'

async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o700).catch(() => {})
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => [])
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await makeWritable(full)
    else await chmod(full, 0o600).catch(() => {})
  }
}

async function withTempDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'berry-runtime-host-'))
  try {await run(dir)}
  finally {
    await makeWritable(dir)
    await rm(dir, {recursive: true, force: true})
  }
}

test('a package start returns before input and replay observes the same completed session', {timeout: 10000}, async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({id: 'launch', stateDir, database: join(stateDir, 'history.sqlite')}, t.signal)
    t.after(() => host.close())
    const pkg = join(dir, 'worker')
    await mkdir(pkg)
    await writeFile(join(pkg, 'berry.json'), JSON.stringify({name: 'worker', main: 'main.mjs#read'}))
    await writeFile(join(pkg, 'main.mjs'), 'export async function read(_, ctx) {return (await ctx.io.read()).value}')
    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    try {
      const source = {kind: 'dir', path: pkg} as const
      await assert.rejects(host.startPackageSession(source, null, {entry: 'main.mjs#read', signal: t.signal}), /has no entry/)
      const start = () => host.startPackageSession(source, null, {persist: true, requestId: 'launch', signal: t.signal})
      const run = await start()
      await assert.rejects(run.wait(AbortSignal.abort()), {name: 'AbortError'})
      const pin = (await host.host.runtime.sessionEntry(run.sessionId, t.signal))?.body
      assert.match((pin as {package: string}).package, /^sha256:/)
      await client.writeSessionInput(run.sessionId, {value: 'sent after start', requestId: 'input'}, t.signal)
      const outcome = await run.wait()
      assert.deepEqual(outcome, {status: 'completed', value: 'sent after start'})
      const replay = await start()
      assert.equal(replay.sessionId, run.sessionId)
      assert.deepEqual(await replay.wait(), outcome)
    } finally {client.dispose()}
  })
})

test('RuntimeHost runs direct folders, multi-package dependencies, deploy v1->v2->rollback->gc, and writes zero installation rows to session History', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-1',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      sessions: 8,
      generation: generationBinding(async (req) => {
        const last = req.turns.at(-1)
        if (last) {
          return {content: 'FINAL:' + JSON.stringify(last.results.map(r => r.outcome?.value)), state: null, usage: null, calls: []}
        }
        return {content: '', state: null, usage: null, calls: [{id: 't1', binding: 'skill_list', input: {}}]}
      }),
    }, t.signal)
    t.after(() => host.close())

    // 1. Install tool package acme/tools into PackageRegistry (separate from session History)
    const toolsV1 = join(dir, 'tools-v1')
    await mkdir(toolsV1)
    await writeFile(join(toolsV1, 'berry.json'), JSON.stringify({
      name: 'acme/tools',
      entries: {skill_list: 'skills.mjs#skill_list'},
    }))
    await writeFile(join(toolsV1, 'skills.mjs'), `
      export const skill_list = {
        description: 'List v1 skills',
        input: {type: 'object'},
        run() { return ['v1-skill'] }
      }
    `)
    const describe = t.mock.method(JsRunner.prototype, 'describe')
    const depV1 = await host.deploy('acme/tools', toolsV1, t.signal)

    // 2. Direct folder execution (zero build, zero install) consuming installed acme/tools via "*"
    const appDir = join(dir, 'my-agent')
    await mkdir(appDir)
    await writeFile(join(appDir, 'berry.json'), JSON.stringify({
      name: 'acme/app',
      main: 'agent.md',
      dependencies: {'acme/tools': '*'},
    }))
    await writeFile(join(appDir, 'agent.md'), `---
name: app
tools:
  - acme/tools
---
List skills.
`)
    const out1 = await (await host.startPackageSession({kind: 'dir', path: appDir}, 'hi', {signal: t.signal})).wait()
    assert.deepEqual(out1, {status: 'completed', value: 'FINAL:[["v1-skill"]]'})

    assert.equal(describe.mock.callCount(), 1)

    // 3. Upgrade acme/tools to v2 -> new run sees v2; durable pin on v1 still opens v1 from PackageStore
    const toolsV2 = join(dir, 'tools-v2')
    await mkdir(toolsV2)
    await writeFile(join(toolsV2, 'berry.json'), JSON.stringify({
      name: 'acme/tools',
      entries: {skill_list: 'skills.mjs#skill_list'},
    }))
    await writeFile(join(toolsV2, 'skills.mjs'), `
      export const skill_list = {
        description: 'List v2 skills',
        input: {type: 'object'},
        run() { return ['v2-skill'] }
      }
    `)
    const depV2 = await host.deploy('acme/tools', toolsV2, t.signal)
    assert.notEqual(depV2.digest, depV1.digest)

    const out2 = await (await host.startPackageSession({kind: 'dir', path: appDir}, 'hi', {signal: t.signal})).wait()
    assert.deepEqual(out2, {status: 'completed', value: 'FINAL:[["v2-skill"]]'})

    // Pinned v1 still executes exact v1 code directly from PackageStore
    const pinnedV1 = await (await host.startPackageSession({kind: 'digest', sha256: depV1.digest}, {}, {entry: 'skill_list', signal: t.signal})).wait()
    assert.deepEqual(pinnedV1, {status: 'completed', value: ['v1-skill']})

    // 4. Rollback acme/tools back to deployment #1 -> atomic pointer swap, immediate effect
    await host.rollback('acme/tools', depV1.id, t.signal)
    const out3 = await (await host.startPackageSession({kind: 'dir', path: appDir}, 'hi', {signal: t.signal})).wait()
    assert.deepEqual(out3, {status: 'completed', value: 'FINAL:[["v1-skill"]]'})

    assert.equal(describe.mock.callCount(), 2) // Rolling back reuses the original immutable tool contract.

    // 5. Durable session started via Control pins sha256 in History and writes zero 'installations' rows
    const durableRun = await host.startPackageSession({kind: 'dir', path: appDir}, 'durable-hi', {persist: true, signal: t.signal})
    assert.deepEqual(await durableRun.wait(), {status: 'completed', value: 'FINAL:[["v1-skill"]]'})
    const observed = await host.host.runtime.catalog.read('operator', durableRun.sessionId, t.signal)
    assert.equal(observed.persist, true)
    assert.equal(observed.call.binding, 'acme/app')

    // 6. Control-registered host bindings (e.g. package_list) are bridged automatically into .md tools via Control
    const inspectorDir = join(dir, 'inspector')
    await mkdir(inspectorDir)
    await writeFile(join(inspectorDir, 'berry.json'), JSON.stringify({name: 'acme/inspector', main: 'inspect.md'}))
    await writeFile(join(inspectorDir, 'inspect.md'), '---\nname: inspect\ntools:\n  - package_list\n---\nList packages.\n')
    const host2 = await RuntimeHost.open({
      id: 'rt-bridge',
      stateDir,
      database: join(stateDir, 'history2.sqlite'),
      generation: generationBinding(async (req) => {
        const last = req.turns.at(-1)
        if (last) return {content: JSON.stringify(last.results[0]!.outcome?.value), state: null, usage: null, calls: []}
        assert.ok(req.tools.some(t => t.id === 'package_list'))
        return {content: '', state: null, usage: null, calls: [{id: 'p1', binding: 'package_list', input: {}}]}
      }),
    }, t.signal)
    t.after(() => host2.close())
    const bridgeOut = await (await host2.startPackageSession({kind: 'dir', path: inspectorDir}, 'list', {signal: t.signal})).wait()
    assert.equal(bridgeOut.status, 'completed')
    const parsedList = JSON.parse(bridgeOut.value as string) as {items: {name: string}[]}
    assert.deepEqual(parsedList.items, [{name: 'acme/tools'}])

    // Use the returned deployment identity directly, including after a rollback.
    await writeFile(join(inspectorDir, 'berry.json'), JSON.stringify({name: 'acme/inspector', main: 'inspect.mjs#main'}))
    await writeFile(join(inspectorDir, 'inspect.mjs'), `
      export async function main(source, ctx) {
        const name = 'acme/tools'
        const call = async (id, args = {}) => {
          const result = await (await ctx.call(id, {name, ...args})).wait()
          if (result.status !== 'completed') throw new Error(JSON.stringify(result))
          return result.value
        }
        const original = await call('package_read')
        const deployed = await call('package_deploy', {source})
        const {items: [latest, previous]} = await call('package_history', {limit: 2})
        const restored = await call('package_rollback', {deploymentId: previous.deploymentId})
        const current = await call('package_read')
        return [original, deployed, latest, restored, current, await call('package_remove'), await call('package_remove')]
      }`)
    const changes = await (await host2.startPackageSession({kind: 'dir', path: inspectorDir}, depV2.digest, {signal: t.signal})).wait()
    assert.equal(changes.status, 'completed', JSON.stringify(changes.value))
    const [original, deployed, latest, restored, current, first, second] = changes.value as Record<string, unknown>[]
    assert.deepEqual(original, {digest: depV1.digest, entries: {skill_list: {type: 'object'}}})
    assert.deepEqual(deployed, {deploymentId: latest!.deploymentId, digest: depV2.digest})
    assert.equal(latest!.active, true)
    assert.equal(restored!.digest, depV1.digest)
    assert.deepEqual(current, original)
    assert.deepEqual([first, second], [{removed: true}, {removed: false}])
  })
})

test('runtimeServer exposes clean /packages HTTP endpoints over PackageRegistry + PackageStore', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-http',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
    }, t.signal)
    const lifetime = new AbortController()
    const server = runtimeServer(host, {
      runtime: 'rt-http',
      scope: 'operator',
      token: 'session-tok',
      managementToken: 'mgmt-tok',
    }, packageLimits, lifetime.signal)
    const listener = new Listener(server.handle, 'loopback', 0, server.upgrade)
    t.after(async () => {
      lifetime.abort()
      await listener.close()
      await host.close()
    })
    const url = await listener.listen()
    const headers = {authorization: 'Bearer mgmt-tok'}

    // Unknown operations have no execution authority to check.
    const unknown = await fetch(`${url}/packages/echo/unknown`, {headers})
    assert.equal(unknown.status, 404)
    assert.match(await unknown.text(), /Unknown session operation/)
    const sessions = await fetch(`${url}/sessions/list`, {method: 'POST', headers})
    assert.equal(sessions.status, 401)

    // Pack v1 and v2 canonical archives
    const v1Dir = join(dir, 'v1')
    const v2Dir = join(dir, 'v2')
    await mkdir(v1Dir); await mkdir(v2Dir)
    await writeFile(join(v1Dir, 'berry.json'), JSON.stringify({name: 'acme/echo', main: 'index.mjs'}))
    await writeFile(join(v1Dir, 'index.mjs'), 'export default (x) => "v1:" + x\n')
    await writeFile(join(v2Dir, 'berry.json'), JSON.stringify({name: 'acme/echo', main: 'index.mjs'}))
    await writeFile(join(v2Dir, 'index.mjs'), 'export default (x) => "v2:" + x\n')
    const p1 = await host.store.packDirectory(v1Dir, t.signal)
    const p2 = await host.store.packDirectory(v2Dir, t.signal)

    // PUT /packages/acme%2Fecho (v1)
    const r1 = await fetch(`${url}/packages/${encodeURIComponent('acme/echo')}`, {
      method: 'PUT',
      headers: {...headers, 'content-type': 'application/gzip'},
      body: Buffer.from(p1.bytes),
    })
    assert.equal(r1.status, 200)
    const d1 = await r1.json() as {id: number; digest: string}
    assert.equal(d1.digest, p1.sha256)

    // PUT v2, GET list, GET deployments, POST rollback -> v1, DELETE
    const r2 = await fetch(`${url}/packages/${encodeURIComponent('acme/echo')}`, {
      method: 'PUT',
      headers: {...headers, 'content-type': 'application/gzip'},
      body: Buffer.from(p2.bytes),
    })
    assert.equal(r2.status, 200)

    const listRes = await fetch(`${url}/packages`, {headers})
    assert.equal(listRes.status, 200)
    const list = await listRes.json() as {items: {name: string; activeDigest: string}[]}
    assert.equal(list.items.length, 1)
    assert.equal(list.items[0]!.activeDigest, p2.sha256)

    const rbRes = await fetch(`${url}/packages/${encodeURIComponent('acme/echo')}/rollback`, {
      method: 'POST',
      headers: {...headers, 'content-type': 'application/json'},
      body: JSON.stringify({deploymentId: d1.id}),
    })
    assert.equal(rbRes.status, 200)
    const rbDep = await rbRes.json() as {id: number; digest: string}
    assert.equal(host.registry.resolve('acme/echo'), p1.sha256)

    // Active deployment deletion is refused (409); inactive deployment deletion succeeds (200).
    const delActive = await fetch(`${url}/packages/${encodeURIComponent('acme/echo')}/deployments/${rbDep.id}`, {method: 'DELETE', headers})
    assert.equal(delActive.status, 409)
    const delOld = await fetch(`${url}/packages/${encodeURIComponent('acme/echo')}/deployments/${d1.id}`, {method: 'DELETE', headers})
    assert.equal(delOld.status, 200)
    assert.deepEqual(await delOld.json(), {name: 'acme/echo', deploymentId: d1.id, deleted: true})

    const delRes = await fetch(`${url}/packages/${encodeURIComponent('acme/echo')}`, {method: 'DELETE', headers})
    assert.equal(delRes.status, 200)
    assert.equal(host.registry.resolve('acme/echo'), undefined)
    const delLast = await fetch(`${url}/packages/${encodeURIComponent('acme/echo')}/deployments/${rbDep.id}`, {method: 'DELETE', headers})
    assert.equal(delLast.status, 200)
    assert.equal((await delLast.json() as {deleted: boolean}).deleted, true)

    // Closure deploy over HTTP: POST /packages stores unnamed dependency blobs, PUT /packages/:name registers only root.
    const libDir = join(dir, 'http-lib')
    const rootDir = join(dir, 'http-root')
    await mkdir(libDir); await mkdir(rootDir)
    await writeFile(join(libDir, 'berry.json'), JSON.stringify({name: 'acme/lib', entries: {ping: 'lib.mjs#ping'}}))
    await writeFile(join(libDir, 'lib.mjs'), 'export const ping = () => "pong"\n')
    await writeFile(join(rootDir, 'berry.json'), JSON.stringify({name: 'acme/consumer', main: 'main.mjs#main', dependencies: {'acme/lib': '../http-lib'}}))
    await writeFile(join(rootDir, 'main.mjs'), 'export async function main(_, ctx) { return (await (await ctx.call("acme/lib/ping", {})).wait()).value }\n')
    const closure = await host.store.packClosure(rootDir, t.signal)
    assert.equal(closure.length, 2)

    // Deploying root before uploading its dependency blob fails cleanly with 400.
    const missingDep = await fetch(`${url}/packages/${encodeURIComponent('acme/consumer')}`, {
      method: 'PUT',
      headers: {...headers, 'content-type': 'application/gzip'},
      body: Buffer.from(closure[1]!.bytes),
    })
    assert.equal(missingDep.status, 400)

    const blobRes = await fetch(`${url}/packages`, {
      method: 'POST',
      headers: {...headers, 'content-type': 'application/gzip'},
      body: Buffer.from(closure[0]!.bytes),
    })
    assert.equal(blobRes.status, 200)
    assert.deepEqual(await blobRes.json(), {sha256: closure[0]!.sha256})

    const rootRes = await fetch(`${url}/packages/${encodeURIComponent('acme/consumer')}`, {
      method: 'PUT',
      headers: {...headers, 'content-type': 'application/gzip'},
      body: Buffer.from(closure[1]!.bytes),
    })
    assert.equal(rootRes.status, 200)

    const afterClosure = await (await fetch(`${url}/packages`, {headers})).json() as {items: {name: string}[]}
    assert.deepEqual(afterClosure.items.map(i => i.name), ['acme/consumer'])
    assert.deepEqual(await (await host.startPackageSession('acme/consumer', {}, {signal: t.signal})).wait(), {status: 'completed', value: 'pong'})
  })
})

test('RuntimeHost isolates per-app dependency versions, resolves diamond dependencies, and blocks phantom dependencies', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({
      id: 'rt-closure-isolation',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      sessions: 8,
      generation: generationBinding(async () => ({content: 'ok', state: null, usage: null, calls: []})),
    }, t.signal)
    t.after(() => host.close())

    const utilV1 = join(dir, 'util-v1')
    const utilV2 = join(dir, 'util-v2')
    const appA = join(dir, 'app-a')
    const appB = join(dir, 'app-b')
    const libX = join(dir, 'lib-x')
    const libY = join(dir, 'lib-y')
    const diamond = join(dir, 'diamond')
    const phantom = join(dir, 'phantom')
    for (const d of [utilV1, utilV2, appA, appB, libX, libY, diamond, phantom]) await mkdir(d)

    await writeFile(join(utilV1, 'berry.json'), JSON.stringify({name: 'shared.util', entries: {ver: 'u.mjs#ver'}}))
    await writeFile(join(utilV1, 'u.mjs'), 'export const ver = () => "v1"\n')
    await writeFile(join(utilV2, 'berry.json'), JSON.stringify({name: 'shared.util', entries: {ver: 'u.mjs#ver'}}))
    await writeFile(join(utilV2, 'u.mjs'), 'export const ver = () => "v2"\n')

    const callUtil = 'export async function main(_, ctx) { return (await (await ctx.call("shared.util/ver", {})).wait()).value }\n'
    await writeFile(join(appA, 'berry.json'), JSON.stringify({name: 'acme/app-a', main: 'm.mjs#main', dependencies: {'shared.util': '../util-v1'}}))
    await writeFile(join(appA, 'm.mjs'), callUtil)
    await writeFile(join(appB, 'berry.json'), JSON.stringify({name: 'acme/app-b', main: 'm.mjs#main', dependencies: {'shared.util': '../util-v2'}}))
    await writeFile(join(appB, 'm.mjs'), callUtil)

    const depA1 = await host.deploy('acme/app-a', appA, t.signal)
    await host.deploy('acme/app-b', appB, t.signal)
    // Only explicitly deployed apps appear in PackageRegistry; shared.util is never registered globally.
    assert.deepEqual(host.listPackages().items.map(p => p.name), ['acme/app-a', 'acme/app-b'])

    // Deleting source directories on disk does not affect hermetically stored deployments.
    await rm(utilV1, {recursive: true, force: true})
    assert.deepEqual(await (await host.startPackageSession('acme/app-a', {}, {signal: t.signal})).wait(), {status: 'completed', value: 'v1'})
    assert.deepEqual(await (await host.startPackageSession('acme/app-b', {}, {signal: t.signal})).wait(), {status: 'completed', value: 'v2'})

    // Upgrading app-a to util-v2 and rolling back atomically restores util-v1.
    await writeFile(join(appA, 'berry.json'), JSON.stringify({name: 'acme/app-a', main: 'm.mjs#main', dependencies: {'shared.util': '../util-v2'}}))
    await host.deploy('acme/app-a', appA, t.signal)
    assert.deepEqual(await (await host.startPackageSession('acme/app-a', {}, {signal: t.signal})).wait(), {status: 'completed', value: 'v2'})
    await host.rollback('acme/app-a', depA1.id, t.signal)
    assert.deepEqual(await (await host.startPackageSession('acme/app-a', {}, {signal: t.signal})).wait(), {status: 'completed', value: 'v1'})

    // Diamond dependency inside a single session: lib-x -> util@v1, lib-y -> util@v2.
    await mkdir(utilV1)
    await writeFile(join(utilV1, 'berry.json'), JSON.stringify({name: 'shared.util', entries: {ver: 'u.mjs#ver'}}))
    await writeFile(join(utilV1, 'u.mjs'), 'export const ver = () => "v1"\n')
    await writeFile(join(libX, 'berry.json'), JSON.stringify({name: 'acme/lib-x', entries: {get: 'x.mjs#get'}, dependencies: {'shared.util': '../util-v1'}}))
    await writeFile(join(libX, 'x.mjs'), 'export async function get(_, ctx) { return "x:" + (await (await ctx.call("shared.util/ver", {})).wait()).value }\n')
    await writeFile(join(libY, 'berry.json'), JSON.stringify({name: 'acme/lib-y', entries: {get: 'y.mjs#get'}, dependencies: {'shared.util': '../util-v2'}}))
    await writeFile(join(libY, 'y.mjs'), 'export async function get(_, ctx) { return "y:" + (await (await ctx.call("shared.util/ver", {})).wait()).value }\n')
    await writeFile(join(diamond, 'berry.json'), JSON.stringify({
      name: 'acme/diamond',
      main: 'main.mjs#main',
      dependencies: {'acme/lib-x': '../lib-x', 'acme/lib-y': '../lib-y'},
    }))
    await writeFile(join(diamond, 'main.mjs'), `
      export async function main(_, ctx) {
        const a = (await (await ctx.call('acme/lib-x/get', {})).wait()).value
        const b = (await (await ctx.call('acme/lib-y/get', {})).wait()).value
        return [a, b]
      }
    `)
    await host.deploy('acme/diamond', diamond, t.signal)
    assert.deepEqual(await (await host.startPackageSession('acme/diamond', {}, {signal: t.signal})).wait(), {status: 'completed', value: ['x:v1', 'y:v2']})

    // Strict lexical visibility: undeclared installed packages cannot be resolved as phantom tools.
    await host.deploy('shared.util', utilV2, t.signal)
    await writeFile(join(phantom, 'berry.json'), JSON.stringify({name: 'acme/phantom', main: 'agent.md'}))
    await writeFile(join(phantom, 'agent.md'), '---\nname: phantom\ntools:\n  - shared.util\n---\nCall util.\n')
    await assert.rejects(() => host.startPackageSession({kind: 'dir', path: phantom}, 'go', {signal: t.signal}), /Unknown tool or package target: shared\.util/)
  })
})

function multiProviderMockFetch(calls: {provider: string; model: string; effort?: unknown; maxTokens?: unknown}[]) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    if (['https://openrouter.ai/api/v1/key',
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1'].includes(url)) return Response.json({})
    if (url === 'https://api.anthropic.com/v1/models?limit=100') {
      return Response.json({data: [
        {id: 'claude-fable-5-2', max_input_tokens: 1000000, max_tokens: 128000, capabilities: {
          effort: {supported: true, low: {supported: true}, medium: {supported: true}, high: {supported: true}, xhigh: {supported: true}, max: {supported: true}},
        }},
        {id: 'claude-haiku-4-5-20251001', max_input_tokens: 200000, max_tokens: 64000, capabilities: {effort: {supported: false}}},
      ]})
    }
    if (url === 'https://openrouter.ai/api/v1/systemone') {
      assert.deepEqual(body.state, {instructions: 'Route the request.', input: 'go'})
      assert.deepEqual(Object.keys(body.questions.$.criteria).sort(), ['billing', 'technical'])
      calls.push({provider: 'openrouter', model: body.model})
      return Response.json({id: 'decision', model: body.model, usage: {input_tokens: 8, output_tokens: 1},
        answers: {$: {type: 'choice', choice: 'billing', probabilities: {billing: 1, technical: 0}, confidence: 1}}})
    }
    if (url.startsWith('https://openrouter.ai/api/v1/chat/completions')) {
      const model = String(body.model)
      const effort = body.reasoning?.effort
      calls.push({provider: 'openrouter', model, effort, maxTokens: body.max_tokens})
      const payload = `data: ${JSON.stringify({
        id: 'or-' + calls.length,
        model,
        choices: [{index: 0, delta: {content: `openrouter:${model}:effort=${effort ?? 'none'}:max=${body.max_tokens}`}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15},
      })}\n\ndata: [DONE]\n\n`
      return new Response(payload, {status: 200, headers: {'content-type': 'text/event-stream'}})
    }
    if (url === 'https://api.anthropic.com/v1/messages') {
      const model = String(body.model)
      const effort = body.output_config?.effort
      calls.push({provider: 'anthropic', model, effort, maxTokens: body.max_tokens})
      const text = `anthropic:${model}:effort=${effort ?? 'none'}:max=${body.max_tokens}`
      const payload = [
        `event: message_start\ndata: ${JSON.stringify({type: 'message_start', message: {id: 'ant-' + calls.length, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: {input_tokens: 10, output_tokens: 0}}})}`,
        `event: content_block_start\ndata: ${JSON.stringify({type: 'content_block_start', index: 0, content_block: {type: 'text', text}})}`,
        `event: content_block_stop\ndata: ${JSON.stringify({type: 'content_block_stop', index: 0})}`,
        `event: message_delta\ndata: ${JSON.stringify({type: 'message_delta', delta: {stop_reason: 'end_turn'}, usage: {output_tokens: 5}})}`,
        `event: message_stop\ndata: ${JSON.stringify({type: 'message_stop'})}`,
      ].join('\n\n') + '\n\n'
      return new Response(payload, {status: 200, headers: {'content-type': 'text/event-stream'}})
    }
    if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/')) {
      const m = /\/models\/([^:]+):streamGenerateContent/.exec(url)
      const model = m?.[1] ?? 'unknown'
      const maxTokens = body.generationConfig?.maxOutputTokens
      const thinking = body.generationConfig?.thinkingConfig?.thinkingLevel
      calls.push({provider: 'gemini', model, effort: thinking, maxTokens})
      const text = `gemini:${model}${thinking ? ':effort=' + String(thinking).toLowerCase() : ''}:max=${maxTokens}`
      const payload = `data: ${JSON.stringify({
        modelVersion: model === 'gemini-3.5-flash' ? 'gemini-3.6-flash' : model,
        candidates: [{index: 0, content: {role: 'model', parts: [{text}]}, finishReason: 'STOP'}],
        usageMetadata: {promptTokenCount: 10, totalTokenCount: 15},
      })}\n\n`
      return new Response(payload, {status: 200, headers: {'content-type': 'text/event-stream'}})
    }
    throw new Error('Unexpected fetch URL: ' + url)
  }) as typeof fetch
}

test('3-level model resolution enforces slot precedence, multi-provider pins, targeted rebind, config reconciliation, reset, and recovery', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const dbPath = join(stateDir, 'history.sqlite')
    const calls: {provider: string; model: string; effort?: unknown; maxTokens?: unknown}[] = []
    const send = multiProviderMockFetch(calls)
    const env: Record<string, string> = {
      OPENROUTER_API_KEY: 'or-test-key',
      ANTHROPIC_API_KEY: 'ant-test-key',
      GEMINI_API_KEY: 'gem-test-key',
    }
    const openHost = async () => {
      const models = new LocalModels({provider: 'openrouter', model: 'openai/gpt-6-luna'}, undefined, stateDir, env, {
        funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}),
        send,
      })
      return RuntimeHost.open({id: 'rt-slots', stateDir, database: dbPath, sessions: 8, models}, t.signal)
    }

    const host = await openHost()
    t.after(() => host.close().catch(() => {}))

    // Deploy a multi-model coding-agent-style package with:
    // - slot "main": runtime default + package config {max_output_tokens: 2048}, routine config {effort: medium}
    // - slot "fast": agent default (gemini/gemini-3.5-flash)
    // - deeply nested pinned routine: exact anthropic/claude-haiku-4-5-20251001 pin
    const pkgDir = join(dir, 'coder')
    const nested = 'p'.repeat(100)
    const pinned = nested + '/' + 'a'.repeat(85) + '.md'
    await mkdir(join(pkgDir, nested), {recursive: true})
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({
      name: 'acme/coder',
      entries: {pinned},
      main: 'coord.mjs#main',
      models: {
        main: {description: 'Primary coding model', config: {max_output_tokens: 2048}},
        fast: {provider: 'gemini', model: 'gemini-3.5-flash', description: 'Quick helper'},
      },
    }))
    await writeFile(join(pkgDir, 'main.md'), '---\nname: main\nmodelSlot: main\n---\nMain coding routine.\n')
    await writeFile(join(pkgDir, 'classify.md'), '---\nkind: classification\noutputSchema:\n  enum: [billing, technical]\n---\nRoute the request.\n')
    await writeFile(join(pkgDir, 'fast.md'), '---\nname: fast\nmodelSlot: fast\n---\nFast helper routine.\n')
    await writeFile(join(pkgDir, pinned), '---\nname: pinned\nprovider: anthropic\nmodel: claude-haiku-4-5-20251001\n---\nPinned audit routine.\n')
    await writeFile(join(pkgDir, 'coord.mjs'), `
      export function main() {
        return {resume: onInput, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}
      }
      export function onInput(step) {
        if (step.outcome.status !== 'completed') throw step.outcome
        const msg = step.outcome.value
        if (msg.done || msg.value === 'stop') return 'done'
        const req = msg.value
        const target = req === 'main-delegated' ? 'main' : req
        const access = req === 'main-delegated' ? {config: {effort: 'low'}} : undefined
        return {resume: onChild, state: req, wait: {operation: 'call', binding: target, input: 'go', ...(access && {access})}}
      }
      export async function onChild(step, ctx) {
        await ctx.io.write({req: step.state, status: step.outcome.status, value: step.outcome.value})
        return {resume: onInput, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}
      }
    `)
    await host.deploy('acme/coder', pkgDir, t.signal)

    // Undeclared modelSlot is refused fail-fast at link time.
    const badSlotDir = join(dir, 'bad-slot')
    await mkdir(badSlotDir)
    await writeFile(join(badSlotDir, 'berry.json'), JSON.stringify({name: 'acme/bad', main: 'bad.md', models: {main: {}}}))
    await writeFile(join(badSlotDir, 'bad.md'), '---\nmodelSlot: nonexistent\n---\nOops.\n')
    await assert.rejects(() => host.startPackageSession({kind: 'dir', path: badSlotDir}, 'hi', {signal: t.signal}), /undeclared modelSlot "nonexistent"/)

    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())

    // Unknown slot override in startSession is refused fail-fast.
    await assert.rejects(
      () => client.startSession({binding: 'acme/coder', input: null, requestId: 'bad-start', models: {typo: {model: 'openai/gpt-6-luna'}}}, t.signal),
      /Unknown model slot "typo"/,
    )

    // Helper to send a request to coord and wait for the next output message.
    const roundtrip = async (c: ReturnType<RuntimeHost['connect']>, sessionId: string, req: string, after?: string) => {
      await c.writeSessionInput(sessionId, {value: req, requestId: 'req-' + req + '-' + Math.random()}, t.signal)
      for await (const ev of await c.streamSessionEvents(sessionId, after ? {after} : {tail: 0}, t.signal)) {
        if (ev.type === 'output') return {value: ev.value as {req: string; status: string; value: unknown}, position: ev.position!}
      }
      throw new Error('Stream ended without output')
    }

    // 1. Default 3-provider session: main=runtime(openrouter), fast=agent(gemini), pinned=agent(anthropic)
    const s1 = await client.startSession({binding: 'acme/coder', input: null, requestId: 's1', persist: true}, t.signal)
    const view1 = await client.listSessionModels(s1.sessionId, t.signal)
    assert.equal(view1.slots?.main?.provider, 'openrouter')
    assert.equal(view1.slots?.main?.model, 'openai/gpt-6-luna')
    assert.equal(view1.slots?.main?.source, 'runtime')
    assert.equal(view1.slots?.main?.pinned, false)
    assert.ok(view1.slots?.main?.settings?.effort?.includes('high'))
    assert.equal(view1.slots?.fast?.provider, 'gemini')
    assert.equal(view1.slots?.fast?.model, 'gemini-3.5-flash')
    assert.equal(view1.slots?.fast?.source, 'agent')
    assert.deepEqual(view1.slots?.fast?.settings?.effort, ['minimal', 'low', 'medium', 'high'])
    const pinnedSlotId = Object.keys(view1.slots ?? {}).find(k => k.startsWith('pin:'))!
    assert.ok(pinnedSlotId.length > 256)
    assert.equal(view1.slots?.[pinnedSlotId]?.provider, 'anthropic')
    assert.equal(view1.slots?.[pinnedSlotId]?.model, 'claude-haiku-4-5-20251001')
    assert.equal(view1.slots?.[pinnedSlotId]?.pinned, true)
    assert.equal(view1.slots?.[pinnedSlotId]?.source, 'agent')
    assert.equal(view1.slots?.[pinnedSlotId]?.settings?.effort, undefined)
    // Catalog and discovered models carry canonical contract-derived effort specs.
    const deepseekOffer = view1.models.find(m => m.model === 'deepseek/deepseek-v4.1-flash')
    assert.deepEqual(deepseekOffer?.settings?.effort, ['none', 'low', 'high', 'max'])
    const astraOffer = view1.models.find(m => m.model === 'openai/gpt-6.2-astra')
    assert.deepEqual(astraOffer?.settings?.effort, ['low', 'medium', 'high', 'xhigh', 'max'])
    const fableOffer = view1.models.find(m => m.provider === 'anthropic' && m.model === 'claude-fable-5-2')
    assert.deepEqual(fableOffer?.settings?.effort, ['low', 'medium', 'high', 'xhigh', 'max'])
    const geminiOffer = view1.models.find(m => m.provider === 'gemini' && m.model === 'gemini-3.5-flash')
    assert.deepEqual(geminiOffer?.settings?.effort, ['minimal', 'low', 'medium', 'high'])

    let r = await roundtrip(client, s1.sessionId, 'main')
    assert.equal(r.value.value, 'openrouter:openai/gpt-6-luna:effort=medium:max=2048')
    r = await roundtrip(client, s1.sessionId, 'fast', r.position)
    assert.equal(r.value.value, 'gemini:gemini-3.5-flash:max=32768')
    r = await roundtrip(client, s1.sessionId, 'pinned', r.position)
    assert.equal(r.value.value, 'anthropic:claude-haiku-4-5-20251001:effort=none:max=32768')

    // 2. Targeted live rebind of slot "main" leaves "fast" and "pinned" completely untouched!
    const cfg1 = await client.configureSession(s1.sessionId, {
      slot: 'main',
      model: {provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash'},
    }, t.signal)
    assert.equal(cfg1.slots?.main?.model, 'deepseek/deepseek-v4.1-flash')
    assert.equal(cfg1.slots?.main?.source, 'session')
    assert.equal(cfg1.slots?.fast?.provider, 'gemini')
    assert.equal(cfg1.slots?.fast?.source, 'agent')
    assert.equal(cfg1.slots?.[pinnedSlotId]?.provider, 'anthropic')

    // Fail-fast schema check: deepseek-v4.1-flash rejects unsupported effort 'xhigh', accepts 'high'.
    await assert.rejects(
      () => client.configureSession(s1.sessionId, {slot: 'main', config: {effort: 'xhigh'}}, t.signal),
      /Invalid call input/,
    )
    const cfg2 = await client.configureSession(s1.sessionId, {slot: 'main', config: {effort: 'high'}}, t.signal)
    assert.deepEqual(cfg2.slots?.main?.config, {effort: 'high'})

    // Session config (effort: high) applies to main, while explicit call-site config (effort: low) overrides lexically!
    r = await roundtrip(client, s1.sessionId, 'main', r.position)
    assert.equal(r.value.value, 'openrouter:deepseek/deepseek-v4.1-flash:effort=high:max=2048')
    r = await roundtrip(client, s1.sessionId, 'main-delegated', r.position)
    assert.equal(r.value.value, 'openrouter:deepseek/deepseek-v4.1-flash:effort=low:max=2048')
    // Gemini effort sends thinkingConfig.thinkingLevel on the wire.
    await client.configureSession(s1.sessionId, {slot: 'fast', config: {effort: 'high'}}, t.signal)
    r = await roundtrip(client, s1.sessionId, 'fast', r.position)
    assert.equal(r.value.value, 'gemini:gemini-3.5-flash:effort=high:max=32768')
    await client.configureSession(s1.sessionId, {slot: 'fast', config: {effort: null}}, t.signal)
    // pinned still uses its original model!
    r = await roundtrip(client, s1.sessionId, 'pinned', r.position)
    assert.equal(r.value.value, 'anthropic:claude-haiku-4-5-20251001:effort=none:max=32768')

    // 3. Switching "main" to a no-effort model (claude-haiku-4-5-20251001) prunes incompatible session effort:'high' automatically!
    const cfg3 = await client.configureSession(s1.sessionId, {
      slot: 'main',
      model: {provider: 'anthropic', model: 'claude-haiku-4-5-20251001'},
    }, t.signal)
    assert.equal(cfg3.slots?.main?.provider, 'anthropic')
    assert.equal(cfg3.slots?.main?.config, undefined)
    // Explicitly setting effort on a no-effort model is refused fail-fast.
    await assert.rejects(
      () => client.configureSession(s1.sessionId, {slot: 'main', config: {effort: 'high'}}, t.signal),
      /Invalid call input/,
    )

    // 4. Resetting slot "main" via model: null cleanly restores baseline #linkage!
    const cfg4 = await client.configureSession(s1.sessionId, {slot: 'main', model: null}, t.signal)
    assert.equal(cfg4.slots?.main?.provider, 'openrouter')
    assert.equal(cfg4.slots?.main?.model, 'openai/gpt-6-luna')
    assert.equal(cfg4.slots?.main?.source, 'runtime')

    // 5. Rebind main again + set effort, then close and reopen host to prove durable recovery!
    await client.configureSession(s1.sessionId, {
      slot: 'main',
      model: {provider: 'openrouter', model: 'anthropic/claude-opus-5.5'},
      config: {effort: 'max'},
    }, t.signal)

    // 6. Start a second session with startSession.models overrides active from turn 1!
    const s2 = await client.startSession({
      binding: 'acme/coder',
      input: null,
      requestId: 's2',
      models: {
        main: {provider: 'openrouter', model: 'anthropic/claude-opus-5.5', config: {effort: 'high'}},
        fast: {provider: 'anthropic', model: 'claude-haiku-4-5-20251001'},
      },
    }, t.signal)
    const r2a = await roundtrip(client, s2.sessionId, 'main')
    assert.equal(r2a.value.value, 'openrouter:anthropic/claude-opus-5.5:effort=high:max=2048')
    const r2b = await roundtrip(client, s2.sessionId, 'fast', r2a.position)
    assert.equal(r2b.value.value, 'anthropic:claude-haiku-4-5-20251001:effort=none:max=32768')
    await client.stopSession(s2.sessionId)

    // Close host and reopen from SQLite to verify durable recovery of active rebound slots + slotConfigs!
    const beforeRestart = await client.listSessionModels(s1.sessionId, t.signal)
    client.dispose()
    await host.close()

    const host2 = await openHost()
    t.after(() => host2.close())
    const client2 = host2.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client2.dispose())
    const recoveredView = await client2.listSessionModels(s1.sessionId, t.signal)
    assert.deepEqual(recoveredView.current, beforeRestart.current)
    assert.deepEqual(recoveredView.config, beforeRestart.config)
    assert.equal(recoveredView.slots?.main?.model, 'anthropic/claude-opus-5.5')
    assert.equal(recoveredView.slots?.main?.source, 'session')
    assert.deepEqual(recoveredView.slots?.main?.config, {effort: 'max'})
    assert.equal(recoveredView.slots?.fast?.provider, 'gemini')
    const rAfter = await roundtrip(client2, s1.sessionId, 'main', r.position)
    assert.equal(rAfter.value.value, 'openrouter:anthropic/claude-opus-5.5:effort=max:max=2048')
    const classifier = recoveredView.slots?.classification
    assert.equal(classifier?.kind, 'classification')
    assert.equal(classifier?.model, 'typesafe/jev-1.14')
    assert.ok(recoveredView.models.some(m => m.kind === 'classification' && m.model === 'typesafe/jev-1.13'))
    const firstDecision = await roundtrip(client2, s1.sessionId, 'classify', rAfter.position)
    assert.deepEqual(firstDecision.value, {req: 'classify', status: 'completed', value: 'billing'})
    assert.deepEqual(calls.at(-1), {provider: 'openrouter', model: 'typesafe/jev-1.14'})
    await assert.rejects(() => client2.configureSession(s1.sessionId, {slot: 'classification',
      model: {provider: 'openrouter', model: 'openai/gpt-6-luna'}}, t.signal), /unavailable/)
    await Promise.all([
      client2.configureSession(s1.sessionId, {slot: 'classification', model: {provider: 'openrouter', model: 'typesafe/jev-1.13'}}, t.signal),
      client2.configureSession(s1.sessionId, {slot: 'main', config: {effort: 'high'}}, t.signal),
    ])
    const concurrent = await client2.listSessionModels(s1.sessionId, t.signal)
    assert.deepEqual(concurrent.slots?.main?.config, {effort: 'high'})
    assert.equal(concurrent.slots?.classification?.model, 'typesafe/jev-1.13')
    const secondDecision = await roundtrip(client2, s1.sessionId, 'classify', firstDecision.position)
    assert.deepEqual(secondDecision.value, firstDecision.value)
    assert.deepEqual(calls.at(-1), {provider: 'openrouter', model: 'typesafe/jev-1.13'})
    const reset = await client2.configureSession(s1.sessionId, {slot: 'classification', model: null}, t.signal)
    assert.equal(reset.slots?.classification?.model, classifier.model)
    await client2.stopSession(s1.sessionId)

    // 7. No silent fallback: pinned routine referencing unconfigured provider refuses admission!
    t.mock.method(globalThis, 'fetch', multiProviderMockFetch(calls))
    const onlyOrModels = new LocalModels({provider: 'openrouter', model: 'openai/gpt-6-luna'}, undefined, undefined, {OPENROUTER_API_KEY: 'or-only'})
    const host3 = await RuntimeHost.open({id: 'rt-strict', stateDir: join(dir, 'state3'), database: join(dir, 'state3', 'h.sqlite'), models: onlyOrModels}, t.signal)
    t.after(() => host3.close())
    await assert.rejects(
      () => host3.startPackageSession({kind: 'dir', path: pkgDir}, null, {signal: t.signal}),
      /GEMINI_API_KEY|ANTHROPIC_API_KEY/,
    )
  })
})

test('runtimeServer reloads provider keys live and retains the selected model during connection loss', async t => {
  await withTempDir(async dir => {
    const custody = join(dir, 'custody')
    const stateDir = join(dir, 'state')
    const baseEnv: Record<string, string | undefined> = {
      OPENROUTER_API_KEY: 'or-initial',
      ANTHROPIC_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
    }
    const vault = new OperatorCredentials(custody, baseEnv)
    const initialSource = await vault.open(t.signal, runtimeModelDestinations)
    const send = globalThis.fetch
    let acceptedKey = true
    t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === 'https://api.anthropic.com/v1/models?limit=100') {
        return Promise.resolve(acceptedKey
          ? Response.json({data: [{id: 'claude-haiku-4-5-20251001', max_input_tokens: 200000, max_tokens: 64000, capabilities: {effort: {supported: false}}}]})
          : new Response(null, {status: 401}))
      }
      return send(input, init)
    })
    const models = new LocalModels(undefined, undefined, custody, initialSource)
    const host = await RuntimeHost.open({id: 'rt-provider', stateDir, database: join(stateDir, 'h.sqlite'), models}, t.signal)
    const refreshModels = async (sig: AbortSignal) => {
      const nextSource = await vault.open(sig, runtimeModelDestinations)
      await models.refresh(nextSource)
    }
    const lifetime = new AbortController()
    const server = runtimeServer(host, {
      runtime: 'rt-provider', scope: 'operator', token: 'sess-tok', managementToken: 'mgmt-tok',
    }, packageLimits, lifetime.signal, undefined, vault, {onCredentialsChanged: refreshModels, models})
    const listener = new Listener(server.handle, 'loopback', 0, server.upgrade)
    t.after(async () => {
      lifetime.abort()
      await listener.close()
      await host.close()
    })
    const url = await listener.listen()
    const mgmt = {authorization: 'Bearer mgmt-tok', 'content-type': 'application/json'}
    const reqJson = async (method: string, path: string, payload?: unknown) => {
      const res = await fetch(url + path, {method, headers: mgmt, ...(payload !== undefined && {body: JSON.stringify(payload)})})
      const body = await res.json()
      assert.equal(res.status, 200, `${method} ${path} -> ${res.status}: ${JSON.stringify(body)}`)
      return body as any
    }

    const models0 = await reqJson('POST', '/models/list', {view: 'settings', kind: 'generation'})
    assert.equal(models0.providers.find((p: any) => p.provider === 'anthropic').connected, false)
    assert.equal(models0.providers.find((p: any) => p.provider === 'anthropic').credential, 'ANTHROPIC_API_KEY')

    const password = ' two words\tand a tab '
    await reqJson('PUT', '/secrets/SERVICE_PASSWORD', {value: password})
    await reqJson('PUT', '/secrets/SERVICE_TOKEN', {value: ' \tone-\r\ntwo '})
    assert.deepEqual({...await vault.environment(t.signal)}, {SERVICE_PASSWORD: password, SERVICE_TOKEN: 'one-two'})

    // 2. Saving ANTHROPIC_API_KEY immediately makes anthropic live without restarting runtime!
    await reqJson('PUT', '/secrets/ANTHROPIC_API_KEY', {value: 'ant-live-key'})
    const models1 = await reqJson('POST', '/models/list', {view: 'settings', kind: 'generation'})
    assert.equal(models1.providers.find((p: any) => p.provider === 'anthropic').connected, true)
    assert.ok(models1.models.some((m: any) => m.provider === 'anthropic' && m.model === 'claude-haiku-4-5-20251001'))

    const connections = '/providers/anthropic/connections'
    let roster = await reqJson('GET', connections)
    const change = async (action: string, fields: Record<string, string>) => {
      roster = await reqJson('POST', connections, {revision: roster.revision, action, ...fields})
    }
    const active = () => roster.items.find((item: {active: boolean}) => item.active).id
    const previous = active()
    const stale = roster.revision
    await change('add', {label: 'Work', value: '  indepen\tdent-\r\nkey  '})
    const saved = roster.revision
    await change('add', {label: 'Duplicate', value: 'independent-key'})
    assert.equal(roster.revision, saved)
    await assert.rejects(vault.setEnvironment('ANTHROPIC_API_KEY', 'independent-key', t.signal, 'model:anthropic'), /already saved/)
    assert.equal(active(), previous)
    const added = roster.items.find((item: {label: string}) => item.label === 'Work').id
    const refused = await fetch(url + connections, {method: 'POST', headers: mgmt,
      body: JSON.stringify({revision: stale, action: 'remove', id: previous})})
    assert.equal(refused.status, 409)
    await change('activate', {id: added})
    assert.equal(active(), added)
    const source = async () => {
      const selected = (await vault.open(t.signal, runtimeModelDestinations)).ANTHROPIC_API_KEY
      assert.equal(typeof selected, 'object')
      if (typeof selected !== 'object') throw new Error('Expected vault connection')
      return selected
    }
    const invalid = await fetch(url + connections, {method: 'POST', headers: mgmt,
      body: JSON.stringify({revision: roster.revision, action: 'replace', id: added, value: 'clipboard text (no key!)'})})
    assert.equal(invalid.status, 409)
    assert.equal((await reqJson('GET', connections)).revision, roster.revision)
    const pinned = await source()
    assert.equal(await pinned.read('model:anthropic', t.signal), 'independent-key')
    await change('replace', {id: added, value: '\treplacement- key\n'})
    await assert.rejects(pinned.read('model:anthropic', t.signal), /unavailable/)
    await change('rename', {id: added, label: 'Office'})
    assert.equal(await (await source()).read('model:anthropic', t.signal), 'replacement-key')
    assert.ok(!JSON.stringify(roster).includes('replacement-key'))
    await change('remove', {id: added})
    assert.equal(roster.items.length, 1)
    assert.equal(active(), previous)
    assert.equal(await (await source()).read('model:anthropic', t.signal), 'ant-live-key')

    const haiku = {kind: 'generation', provider: 'anthropic', model: 'claude-haiku-4-5-20251001'}
    await reqJson('PUT', '/models/default', {kind: 'generation', model: haiku.model})
    const defaults = () => reqJson('POST', '/models/list', {view: 'settings'})
    acceptedKey = false
    const offline = await defaults()
    assert.equal(offline.providers.find((row: any) => row.provider === 'anthropic').connected, false)
    assert.deepEqual(offline.models.find((row: any) => row.kind === 'generation'), {...haiku, selected: true, unavailable: true})
    const candidates = await reqJson('POST', '/models/list', {kind: 'generation'})
    assert.ok(candidates.every((row: any) => row.provider !== 'anthropic'))
    acceptedKey = true
    assert.deepEqual((await defaults()).models.find((row: any) => row.kind === 'generation'), {...haiku, selected: true})
  })
})

test('UI packages defer unconfigured runtime-default model binding while headless packages still require model access', async t => {
  await withTempDir(async dir => {
    let providerCalls = 0
    const seenEfforts: (string | undefined)[] = []
    const send = globalThis.fetch
    t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://api.anthropic.com/v1/models')) {
        return Promise.resolve(new Response(JSON.stringify({data: [
          {id: 'claude-fable-5-2', max_input_tokens: 1000000, max_tokens: 128000, capabilities: {
            effort: {supported: true, low: {supported: true}, medium: {supported: true}, high: {supported: true}, xhigh: {supported: true}, max: {supported: true}},
          }},
          {id: 'claude-haiku-4-5-20251001', max_input_tokens: 200000, max_tokens: 64000, capabilities: {effort: {supported: false}}},
        ]}), {
          status: 200,
          headers: {'content-type': 'application/json'},
        }))
      }
      if (url.startsWith('https://api.anthropic.com/v1/messages')) {
        providerCalls++
        const parsed = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
        seenEfforts.push(parsed.output_config?.effort)
        const model = parsed.model ?? 'claude-haiku-4-5-20251001'
        const sse = [
          'event: message_start\ndata: ' + JSON.stringify({type: 'message_start', message: {id: 'msg_test_' + providerCalls, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 10, output_tokens: 0}}}),
          'event: content_block_start\ndata: ' + JSON.stringify({type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}}),
          'event: content_block_delta\ndata: ' + JSON.stringify({type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: 'configured-reply-' + providerCalls}}),
          'event: content_block_stop\ndata: ' + JSON.stringify({type: 'content_block_stop', index: 0}),
          'event: message_delta\ndata: ' + JSON.stringify({type: 'message_delta', delta: {stop_reason: 'end_turn', stop_sequence: null}, usage: {output_tokens: 5}}),
          'event: message_stop\ndata: ' + JSON.stringify({type: 'message_stop'}),
        ].join('\n\n') + '\n\n'
        return Promise.resolve(new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}}))
      }
      return send(input, init)
    })

    const stateDir = join(dir, 'state')
    const custody = join(dir, 'custody')
    const baseEnv: Record<string, string | undefined> = {
      ANTHROPIC_API_KEY: undefined,
      OPENAI_API_KEY: undefined,
      OPENROUTER_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      BERRY_MODEL_PROVIDER: undefined,
      BERRY_MODEL: undefined,
    }
    const emptyCreds = await new OperatorCredentials(custody, baseEnv).open(t.signal, runtimeModelDestinations)
    const models = new LocalModels(undefined, undefined, custody, emptyCreds)
    const host = await RuntimeHost.open({
      id: 'rt-defer',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      models,
    }, t.signal)
    t.after(() => host.close())

    const headlessDir = join(dir, 'headless')
    await mkdir(headlessDir)
    await writeFile(join(headlessDir, 'berry.json'), JSON.stringify({name: 'acme/headless', main: 'main.mjs#main'}))
    await writeFile(join(headlessDir, 'chat.md'), '---\n---\nReply briefly.\n')
    await writeFile(join(headlessDir, 'main.mjs'), 'export async function main(_input, ctx) {return ctx.call("./chat.md", "hi")}\n')

    const uiDir = join(dir, 'ui-app')
    await mkdir(join(uiDir, 'ui'), {recursive: true})
    await writeFile(join(uiDir, 'berry.json'), JSON.stringify({name: 'acme/ui-app', main: 'main.mjs#main', ui: './ui'}))
    await writeFile(join(uiDir, 'chat.md'), '---\n---\nReply briefly.\n')
    await writeFile(join(uiDir, 'main.mjs'), `
      export function main() {return {resume: turn, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}}
      export function turn(step) {
        if (step.outcome.status !== 'completed' || step.outcome.value?.done) return 'done'
        return {resume: reply, state: null, wait: {operation: 'call', binding: './chat.md', input: step.outcome.value.value}}
      }
      export async function reply(step, ctx) {
        await ctx.io.write(step.outcome)
        return {resume: turn, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}
      }
    `)
    await writeFile(join(uiDir, 'ui', 'terminal.mjs'), 'export {}\n')

    await host.deploy('acme/headless', headlessDir, t.signal)
    await host.deploy('acme/ui-app', uiDir, t.signal)

    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())

    // Headless package without UI still fails at session admission when no model is configured.
    await assert.rejects(
      () => client.startSession({binding: 'acme/headless', input: null, requestId: 'headless-1'}, t.signal),
      /berry runtime models/,
    )

    // UI package admits immediately with deferred binding and no fake active model.
    const admitted = await client.startSession({binding: 'acme/ui-app', input: null, requestId: 'ui-1'}, t.signal)
    const before = await client.listSessionModels(admitted.sessionId, t.signal)
    assert.equal(before.current, undefined)
    assert.equal(before.slots, undefined)

    // Calling the model while still unconfigured fails cleanly with model_not_configured.
    const roundtrip = async (value: string, requestId: string, after?: string) => {
      await client.writeSessionInput(admitted.sessionId, {value, requestId}, t.signal)
      for await (const ev of await client.streamSessionEvents(admitted.sessionId, after ? {after} : {tail: 0}, t.signal)) {
        if (ev.type === 'output') return {value: ev.value as any, position: ev.position!}
      }
      throw new Error('Event stream closed without output')
    }
    const first = await roundtrip('hello before setup', 'in-1')
    assert.equal(first.value?.status, 'failed')
    assert.equal(first.value?.value?.error, 'model_not_configured')

    // Once a provider is connected, the deferred slot immediately reflects the live default model and its effort levels!
    const connectedCreds = await new OperatorCredentials(custody, {...baseEnv, ANTHROPIC_API_KEY: 'test-anthropic-key'}).open(t.signal, runtimeModelDestinations)
    await models.refresh(connectedCreds)
    await host.modelSettings(t.signal, {choice: {kind: 'generation', provider: 'anthropic', model: 'claude-fable-5-2'}})

    const afterDefault = await client.listSessionModels(admitted.sessionId, t.signal)
    assert.deepEqual(afterDefault.current, {provider: 'anthropic', model: 'claude-fable-5-2'})
    assert.equal(afterDefault.slots?.default?.source, 'runtime')
    assert.deepEqual(afterDefault.slots?.default?.settings?.effort, ['low', 'medium', 'high', 'xhigh', 'max'])

    // Setting /effort on the deferred slot validates fail-fast against the live default model without pinning the model!
    await assert.rejects(
      () => client.configureSession(admitted.sessionId, {config: {effort: 'minimal'}}, t.signal),
      /Invalid call input/,
    )
    const withEffort = await client.configureSession(admitted.sessionId, {config: {effort: 'xhigh'}}, t.signal)
    assert.deepEqual(withEffort.config, {effort: 'xhigh'})

    const second = await roundtrip('hello via live default', 'in-2', first.position)
    assert.equal(second.value?.status, 'completed')
    assert.equal(second.value?.value, 'configured-reply-1')
    assert.equal(seenEfforts[0], 'xhigh')

    // Switching global runtime default to a no-effort model prunes stale effort cleanly at execution time!
    await host.modelSettings(t.signal, {choice: {kind: 'generation', provider: 'anthropic', model: 'claude-haiku-4-5-20251001'}})
    const third = await roundtrip('hello after switching default to no-effort', 'in-3', second.position)
    assert.equal(third.value?.status, 'completed')
    assert.equal(third.value?.value, 'configured-reply-2')
    assert.equal(seenEfforts[1], undefined)

    // configureSession also rebinds the deferred slot cleanly and publishes slot telemetry!
    const configured = await client.configureSession(admitted.sessionId, {
      model: {provider: 'anthropic', model: 'claude-haiku-4-5-20251001'},
    }, t.signal)
    assert.equal(configured.slots?.default?.provider, 'anthropic')
    assert.equal(configured.slots?.default?.model, 'claude-haiku-4-5-20251001')

    await client.stopSession(admitted.sessionId)
  })
})

test('static tools preserve KV-cache prefix, mid-turn effort changes preserve execution, and isolated slots prune incompatible routine config', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const observed: {model: string; effort?: unknown; toolNames: string[]; instructions: string}[] = []
    let step = 0
    const toolTriggered = Promise.withResolvers<void>()
    const allowToolFinish = Promise.withResolvers<void>()
    const send = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === 'https://openrouter.ai/api/v1/key') return Response.json({})
      if (url === 'https://api.anthropic.com/v1/models?limit=100') {
        return Response.json({data: [
          {id: 'claude-haiku-4-5-20251001', max_input_tokens: 200000, max_tokens: 64000, capabilities: {effort: {supported: false}}},
        ]})
      }
      if (url === 'https://api.anthropic.com/v1/messages') {
        const body = JSON.parse(String(init?.body))
        assert.deepEqual(body.cache_control, {type: 'ephemeral'})
        observed.push({model: body.model, effort: body.output_config?.effort, toolNames: (body.tools ?? []).map((x: {name: string}) => x.name), instructions: String(body.system ?? '')})
        const sse = [
          `event: message_start\ndata: ${JSON.stringify({type: 'message_start', message: {id: 'a-1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: {input_tokens: 10, output_tokens: 0}}})}`,
          `event: content_block_start\ndata: ${JSON.stringify({type: 'content_block_start', index: 0, content_block: {type: 'text', text: 'Title OK'}})}`,
          `event: content_block_stop\ndata: ${JSON.stringify({type: 'content_block_stop', index: 0})}`,
          `event: message_delta\ndata: ${JSON.stringify({type: 'message_delta', delta: {stop_reason: 'end_turn'}, usage: {output_tokens: 4}})}`,
          `event: message_stop\ndata: ${JSON.stringify({type: 'message_stop'})}`,
        ].join('\n\n') + '\n\n'
        return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      if (url.startsWith('https://openrouter.ai/api/v1/chat/completions')) {
        const body = JSON.parse(String(init?.body))
        const toolNames = (body.tools ?? []).map((x: {function: {name: string}}) => x.function.name)
        const sys = String(body.messages?.[0]?.content ?? '')
        observed.push({model: body.model, effort: body.reasoning?.effort, toolNames, instructions: sys})
        let delta: Record<string, unknown>
        let finish = 'stop'
        if (!toolNames.length) {
          delta = {content: 'Title Low OK'}
        } else {
          step++
          if (step === 1) {
            finish = 'tool_calls'
            delta = {tool_calls: [{index: 0, id: 'tc_extra', type: 'function', function: {name: 'extra', arguments: JSON.stringify({value: 'ping'})}}]}
          } else {
            delta = {content: `done:${body.reasoning?.effort ?? 'none'}`}
          }
        }
        const payload = `data: ${JSON.stringify({
          id: 'or-' + step,
          model: body.model,
          choices: [{index: 0, delta, finish_reason: finish}],
          usage: {prompt_tokens: 20, completion_tokens: 5, total_tokens: 25},
        })}\n\ndata: [DONE]\n\n`
        return new Response(payload, {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      throw new Error('Unexpected fetch: ' + url)
    }) as typeof fetch

    const models = new LocalModels({provider: 'openrouter', model: 'openai/gpt-6-luna'}, undefined, stateDir,
      {OPENROUTER_API_KEY: 'or-key', ANTHROPIC_API_KEY: 'ant-key'}, {
        funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}),
        send,
      })
    const extraTool: import('../runtime/linking/binding.ts').BindingDefinition = {
      id: 'extra',
      description: 'Specialized deferred tool for testing on-demand loading.',
      input: {type: 'object', additionalProperties: false, required: ['value'], properties: {value: {type: 'string'}}},
      output: {type: 'string'},
      body: null,
      executor: {async execute(ctx) {
        toolTriggered.resolve()
        await allowToolFinish.promise
        return {status: 'completed', value: 'extra:' + String((ctx.input as {value: string}).value)}
      }},
    }
    const host = await RuntimeHost.open({
      id: 'rt-opt',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      models,
      bindings: [extraTool],
    }, t.signal)
    t.after(() => host.close().catch(() => {}))

    const pkgDir = join(dir, 'opt-pkg')
    await mkdir(pkgDir)
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({
      name: 'acme/opt',
      main: 'main.mjs#main',
    }))
    await writeFile(join(pkgDir, 'work.md'), '---\nname: work\ntools:\n  - extra\n---\nWork.\n')
    await writeFile(join(pkgDir, 'title.md'), '---\nname: title\nconfig:\n  effort: low\n---\nTitle.\n')
    await writeFile(join(pkgDir, 'main.mjs'), `
      export async function main(input, ctx) {
        const handle = await ctx.call(input === 'title' ? './title.md' : './work.md', input === 'title' ? 'make title' : 'run')
        const out = await handle.wait()
        if (out.status !== 'completed') throw out
        return out.value
      }
    `)
    await host.deploy('acme/opt', pkgDir, t.signal)
    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())

    // 1a. Auxiliary routine with lexical config {effort: low} prunes incompatible effort on a no-effort model!
    const titleStart = await client.startSession({
      binding: 'acme/opt', input: 'title', requestId: 'opt-title', persist: true,
      models: {default: {provider: 'anthropic', model: 'claude-haiku-4-5-20251001'}},
    }, t.signal)
    const titleDone = await host.host.runtime.waitSession('operator', titleStart.sessionId, undefined, t.signal)
    assert.equal(titleDone.status, 'completed', JSON.stringify(titleDone))
    assert.equal(titleDone.outcome?.value, 'Title OK')
    assert.equal(observed[0]!.effort, undefined)

    // 1b. On a reasoning model with session config {effort: xhigh}, lexical routine config keeps {effort: low}!
    const titleLowStart = await client.startSession({
      binding: 'acme/opt', input: 'title', requestId: 'opt-title-low', persist: true,
      models: {default: {provider: 'openrouter', model: 'openai/gpt-6-luna', config: {effort: 'xhigh'}}},
    }, t.signal)
    const titleLowDone = await host.host.runtime.waitSession('operator', titleLowStart.sessionId, undefined, t.signal)
    assert.equal(titleLowDone.status, 'completed', JSON.stringify(titleLowDone))
    assert.equal(observed[1]!.effort, 'low')
    step = 0

    // 2. Tools and instructions stay strictly static across turns AND changing /effort mid-turn never throws Foreign or edited provider state!
    const workStart = await client.startSession({binding: 'acme/opt', input: 'work', requestId: 'opt-work', persist: true}, t.signal)
    await toolTriggered.promise
    // Change effort on default slot WHILE step 1's tool call is running!
    await client.configureSession(workStart.sessionId, {slot: 'default', config: {effort: 'high'}}, t.signal)
    allowToolFinish.resolve()
    const workDone = await host.host.runtime.waitSession('operator', workStart.sessionId, undefined, t.signal)
    assert.equal(workDone.status, 'completed', JSON.stringify(workDone))
    assert.equal(workDone.outcome?.value, 'done:high')

    const workCalls = observed.slice(2)
    assert.equal(workCalls.length, 2)
    assert.deepEqual(workCalls[0]!.toolNames, ['extra'])
    assert.deepEqual(workCalls[1]!.toolNames, workCalls[0]!.toolNames)
    assert.equal(workCalls[1]!.instructions, workCalls[0]!.instructions)
    assert.equal(workCalls[1]!.effort, 'high')
  })
})

test('md-v1 two-stage epoch compaction prunes bulky outputs with zero LLM calls and preserves directives and ledger across epochs', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const bulky = 'A'.repeat(7500)
    const inspectTool = {
      id: 'inspect',
      description: 'Inspect one artifact item',
      input: {type: 'object', additionalProperties: false, required: ['item'], properties: {item: {type: 'string'}}},
      output: {type: 'object'},
      body: null,
      executor: {
        async execute(ctx: {input: unknown}) {
          const item = (ctx.input as {item: string}).item
          return {status: 'completed' as const, value: item.startsWith('big-') ? {item, data: bulky} : {item, ok: true}}
        },
      },
    }

    const requests: {messages: {role: string; content: string}[]; structured: boolean; effort: unknown; maxTokens: unknown}[] = []
    let workTurn = 0
    const sse = (chunk: Record<string, unknown>) =>
      new Response(`data: ${JSON.stringify({id: 'or-' + requests.length, model: 'openai/gpt-6-luna', ...chunk})}\n\ndata: [DONE]\n\n`,
        {status: 200, headers: {'content-type': 'text/event-stream'}})
    const send = (async (rawUrl: unknown, init?: RequestInit) => {
      const url = typeof rawUrl === 'string' ? rawUrl : rawUrl instanceof URL ? rawUrl.href : (rawUrl as Request).url
      if (!url.includes('/chat/completions')) return new Response(JSON.stringify({data: []}), {status: 200, headers: {'content-type': 'application/json'}})
      const body = JSON.parse(String(init?.body ?? '{}'))
      const structured = Boolean(body.response_format?.type === 'json_schema')
      requests.push({messages: body.messages, structured, effort: body.reasoning?.effort, maxTokens: body.max_tokens})
      if (structured) {
        const handoff = {
          goal: 'Audit workspace artifacts safely',
          decisions: [{decision: 'Keep epoch boundary clean', rationale: 'Avoids KV cache churn'}],
          open: ['Finalize report'],
          rejected: ['Rolling observation masking'],
          next: 'Return final confirmation',
        }
        return sse({choices: [{index: 0, delta: {content: JSON.stringify({result: handoff})}, finish_reason: 'stop'}],
          usage: {prompt_tokens: 1500, completion_tokens: 120, total_tokens: 1620}})
      }
      workTurn++
      if (workTurn === 1) {
        return sse({choices: [{index: 0, delta: {content: 'inspecting big-1', tool_calls: [{index: 0, id: 'c1', type: 'function',
          function: {name: 'inspect', arguments: JSON.stringify({item: 'big-1'})}}]}, finish_reason: 'tool_calls'}],
          usage: {prompt_tokens: 4000, completion_tokens: 40, total_tokens: 4040}})
      }
      if (workTurn === 2) {
        return sse({choices: [{index: 0, delta: {content: 'inspecting big-2', tool_calls: [{index: 0, id: 'c2', type: 'function',
          function: {name: 'inspect', arguments: JSON.stringify({item: 'big-2'})}}]}, finish_reason: 'tool_calls'}],
          usage: {prompt_tokens: 8000, completion_tokens: 40, total_tokens: 8040}})
      }
      if (workTurn === 3) {
        return sse({choices: [{index: 0, delta: {content: 'inspecting big-3', tool_calls: [{index: 0, id: 'c3', type: 'function',
          function: {name: 'inspect', arguments: JSON.stringify({item: 'big-3'})}}]}, finish_reason: 'tool_calls'}],
          usage: {prompt_tokens: 10000, completion_tokens: 40, total_tokens: 10040}})
      }
      if (workTurn === 4) {
        // Crosses 65% of 16K (10.4K) with ~3.6K reclaimable from big-1 + big-2 (>= 3.2K hysteresis) -> Stage 1 batch prune fires with 0 LLM calls!
        return sse({choices: [{index: 0, delta: {content: 'inspecting tail-1', tool_calls: [{index: 0, id: 'c4', type: 'function',
          function: {name: 'inspect', arguments: JSON.stringify({item: 'tail-1'})}}]}, finish_reason: 'tool_calls'}],
          usage: {prompt_tokens: 11000, completion_tokens: 40, total_tokens: 11040}})
      }
      if (workTurn === 5) {
        // Crosses 85% of 16K (13.6K) -> Stage 2 anchored epoch compaction fires!
        return sse({choices: [{index: 0, delta: {content: 'inspecting tail-2', tool_calls: [{index: 0, id: 'c5', type: 'function',
          function: {name: 'inspect', arguments: JSON.stringify({item: 'tail-2'})}}]}, finish_reason: 'tool_calls'}],
          usage: {prompt_tokens: 14500, completion_tokens: 40, total_tokens: 14540}})
      }
      return sse({choices: [{index: 0, delta: {content: 'compaction-verified'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 3000, completion_tokens: 20, total_tokens: 3020}})
    }) as typeof fetch

    const models = new LocalModels({provider: 'openrouter', model: 'openai/gpt-6-luna'}, undefined, stateDir,
      {OPENROUTER_API_KEY: 'or-key'}, {
        funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}),
        send,
      })
    const host = await RuntimeHost.open({
      id: 'rt-epoch',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      models,
      bindings: [inspectTool],
    }, t.signal)
    t.after(() => host.close().catch(() => {}))

    const cfg = await host.config.read(t.signal)
    await host.config.update(cfg.revision, {compaction: {pruneFraction: 0.65, compactFraction: 0.85, tailFraction: 0.15, maxTokens: 16_000}}, t.signal)

    const pkgDir = join(dir, 'epoch-pkg')
    await mkdir(pkgDir)
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/epoch', main: 'agent.md'}))
    await writeFile(join(pkgDir, 'agent.md'), '---\nname: agent\ntools:\n  - inspect\nconfig:\n  effort: xhigh\n---\nAudit.\n')
    await host.deploy('acme/epoch', pkgDir, t.signal)

    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())
    const started = await client.startSession({binding: 'acme/epoch', input: 'Audit workspace', requestId: 'epoch-1', persist: true}, t.signal)
    const done = await host.host.runtime.waitSession('operator', started.sessionId, undefined, t.signal)
    assert.equal(done.status, 'completed', JSON.stringify(done))
    assert.equal(done.outcome?.value, 'compaction-verified')

    // Exactly 1 structured LLM handoff call (Stage 1 pruned with 0 LLM calls!).
    const compactCalls = requests.filter(r => r.structured)
    assert.equal(compactCalls.length, 1)
    assert.notEqual(compactCalls[0]!.effort, 'xhigh', 'Stage 2 compaction must strip caller effort override')
    assert.ok(Number(compactCalls[0]!.maxTokens) <= 4096, 'Stage 2 compaction must cap output tokens')

    // Turn 5 (index 4) received Stage 1 pruned tool results natively as structured role='tool' messages (no epoch yet, no JSON blob).
    const postPruneMsgs = requests[4]!.messages
    const postPruneToolMsgs = postPruneMsgs.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
    assert.equal(postPruneToolMsgs.length, 4)
    assert.equal(postPruneToolMsgs[0].value.pruned, true)
    assert.equal(postPruneToolMsgs[1].value.pruned, true)
    assert.equal(postPruneToolMsgs[2].value.item, 'big-3')
    assert.equal(postPruneToolMsgs[3].value.item, 'tail-1')
    assert.ok(!postPruneMsgs.some(m => m.role === 'user' && m.content.includes('remainingCallsIncludingThisGeneration')),
      'Abundant call budget must not inject synthetic remainingCalls user notices on every turn')

    // Final turn (after Stage 2) received Epoch 1 structured handoff + deterministic artifactLedger.
    const postEpochPayload = JSON.parse(requests.at(-1)!.messages[2]!.content)
    assert.equal(postEpochPayload.epoch, 1)
    assert.ok(Array.isArray(postEpochPayload.artifactLedger))
    assert.deepEqual(postEpochPayload.artifactLedger[0], {
      call: postPruneToolMsgs[0].value.call, binding: 'inspect', ref: 'item=big-1', status: 'completed',
    })
    assert.equal(postEpochPayload.handoff.goal, 'Audit workspace artifacts safely')
    assert.equal(postEpochPayload.handoff.next, 'Return final confirmation')
    assert.equal('exchanges' in postEpochPayload, false)
  })
})

test('forking an exact md-v1 snapshot after changing session effort between turns transitions prior signed state to portable cleanly', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const seen: {effort: unknown; instructions: unknown; cacheKey: unknown; input: unknown[]}[] = []
    let failNextWith500 = false
    let failNextIncomplete = false
    const send = (async (rawUrl: unknown, init?: RequestInit) => {
      const url = typeof rawUrl === 'string' ? rawUrl : rawUrl instanceof URL ? rawUrl.href : (rawUrl as Request).url
      if (url.endsWith('/v1/models')) {
        return new Response(JSON.stringify({data: [{id: 'gpt-6.2-astra'}]}), {status: 200, headers: {'content-type': 'application/json'}})
      }
      if (!url.endsWith('/v1/responses')) throw new Error('Unexpected fetch: ' + url)
      if (failNextWith500) {
        failNextWith500 = false
        return new Response(JSON.stringify({error: {type: 'server_error', message: 'Transient backend error'}}),
          {status: 500, headers: {'content-type': 'application/json'}})
      }
      if (failNextIncomplete) {
        failNextIncomplete = false
        return new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"partial"}\n\n',
          {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      const body = JSON.parse(String(init?.body ?? '{}'))
      seen.push({effort: body.reasoning?.effort, instructions: body.instructions, cacheKey: body.prompt_cache_key, input: body.input})
      const reply = `reply-${seen.length}:${body.reasoning?.effort ?? 'default'}`
      const completed = {
        id: 'resp-' + seen.length,
        object: 'response',
        status: 'completed',
        model: body.model,
        output: [{id: 'msg-' + seen.length, type: 'message', role: 'assistant', status: 'completed',
          content: [{type: 'output_text', text: reply, annotations: []}]}],
        usage: {input_tokens: 100, output_tokens: 10, total_tokens: 110, input_tokens_details: {cached_tokens: 0}},
      }
      const sse = [
        `event: response.output_text.delta\ndata: ${JSON.stringify({type: 'response.output_text.delta', delta: reply})}`,
        `event: response.completed\ndata: ${JSON.stringify({type: 'response.completed', response: completed})}`,
      ].join('\n\n') + '\n\n'
      return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}})
    }) as typeof fetch

    const models = new LocalModels({provider: 'openai', model: 'gpt-6.2-astra'}, undefined, stateDir,
      {OPENAI_API_KEY: 'oa-key'}, {
        funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}),
        send,
      })
    const host = await RuntimeHost.open({
      id: 'rt-fork-effort',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      models,
    }, t.signal)
    t.after(() => host.close().catch(() => {}))

    const pkgDir = join(dir, 'fork-effort-pkg')
    await mkdir(pkgDir)
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/fork-effort', main: 'main.mjs#main'}))
    await writeFile(join(pkgDir, 'chat.md'), '---\nname: chat\nstream: true\n---\nChat.\n')
    await writeFile(join(pkgDir, 'main.mjs'), `
      export async function main(_input, ctx) {
        let lastCall
        for (;;) {
          const msg = await ctx.io.read()
          if (msg.done) return 'closed'
          const handle = await ctx.call('./chat.md', msg.value, lastCall ? {fork: {call: lastCall}} : undefined)
          const out = await handle.wait()
          if (out.status !== 'completed') throw out
          lastCall = handle.id
          await ctx.io.write(out.value)
        }
      }
    `)
    await host.deploy('acme/fork-effort', pkgDir, t.signal)
    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())

    const {sessionId} = await client.startSession({binding: 'acme/fork-effort', input: null, requestId: 'fe-1', persist: true}, t.signal)
    const nextReply = async (text: string, after?: string) => {
      await client.writeSessionInput(sessionId, {value: text, requestId: 'fe-' + text}, t.signal)
      for await (const ev of await client.streamSessionEvents(sessionId, after ? {after} : {tail: 0}, t.signal)) {
        if (ev.type === 'output') return {value: ev.value, pos: ev.position!}
      }
      throw new Error('Event stream closed without output')
    }

    // Turn 1 runs with default config ({}).
    const t1 = await nextReply('hello')
    assert.equal(t1.value, 'reply-1:default')

    // Operator changes /effort to xhigh BETWEEN turns, before Turn 2 forks Turn 1's snapshot.
    await client.configureSession(sessionId, {slot: 'default', config: {effort: 'xhigh'}}, t.signal)

    // Turn 2 also survives a transient HTTP 500 before succeeding cleanly without 'Foreign or edited provider state'.
    failNextWith500 = true
    const t2 = await nextReply('list packages', t1.pos)
    assert.equal(t2.value, 'reply-2:xhigh')

    // Turn 3 survives a truncated SSE stream before succeeding and reuses Turn 2's signed native state directly.
    failNextIncomplete = true
    const t3 = await nextReply('continue', t2.pos)
    assert.equal(t3.value, 'reply-3:xhigh')

    assert.equal(seen[0]!.effort, undefined)
    assert.equal(seen[1]!.effort, 'xhigh')
    assert.equal(seen[2]!.effort, 'xhigh')
    // OpenAI instructions are placed in the leading developer input item with a stable prompt_cache_key.
    for (const req of seen) {
      assert.equal(req.instructions, undefined, 'Top-level instructions must move into developer input[0] for prompt caching')
      assert.deepEqual(req.input[0], {role: 'developer', content: 'Chat.'})
      assert.equal(typeof req.cacheKey, 'string')
      assert.equal(req.cacheKey, seen[0]!.cacheKey)
    }
    // Turn 2 replayed Turn 1 natively as a structured assistant message (not a JSON exchanges blob).
    assert.deepEqual(seen[1]!.input[2], {type: 'message', role: 'assistant', content: 'reply-1:default', phase: 'final_answer'})
    // Turn 3 kept Turn 1 portable AND kept Turn 2 as its native signed provider output message (id: 'msg-2').
    assert.deepEqual(seen[2]!.input[2], {type: 'message', role: 'assistant', content: 'reply-1:default', phase: 'final_answer'})
    assert.equal((seen[2]!.input[4] as {id?: string}).id, 'msg-2', 'Turn 2 native state stays signed once config is unchanged')
  })
})

test('a UI session is admitted offline and uses its captured provider on the first message after restart', {timeout: 15000}, async t => {
  await withTempDir(async dir => {
    const requests: string[] = []
    const release = Promise.withResolvers<void>()
    t.signal.addEventListener('abort', () => release.resolve(), {once: true})
    const open = (preference: {model: string; provider: string}) => RuntimeHost.open({id: 'offline-chat', stateDir: dir,
      database: join(dir, 'history.sqlite'), models: new LocalModels(preference, undefined, dir,
        {OPENROUTER_API_KEY: 'fixture-or', OPENAI_API_KEY: 'fixture-oa'}, {
          funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}),
          async send(request) {
            requests.push(request instanceof Request ? request.url : String(request))
            await release.promise
            return new Response(null, {status: 503})
          },
        }),
    }, t.signal)
    const selected = {provider: 'openai', model: 'gpt-6.2-astra'}
    const host = await open(selected)
    const app = join(dir, 'app')
    await mkdir(join(app, 'ui'), {recursive: true})
    await writeFile(join(app, 'berry.json'), JSON.stringify({name: 'chat', main: 'main.mjs#main', ui: 'ui'}))
    await writeFile(join(app, 'reply.md'), 'Reply briefly.')
    await writeFile(join(app, 'main.mjs'), `export function main() {return {resume: turn, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}}
      export async function turn(step, ctx) {return (await (await ctx.call('reply', step.outcome.value.value)).wait())}`)
    let id: string
    try {
      await host.deploy('chat', app, t.signal)
      assert.deepEqual(await host.previewModel(t.signal, 'generation'), {configured: true, model: selected})
      const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
      try {
        id = (await client.startSession({binding: 'chat', input: null, persist: true, requestId: 'first'}, t.signal)).sessionId
        await t.waitFor(async () => assert.equal((await client.readSession(id, t.signal)).status, 'waiting-for-input'))
        assert.deepEqual(requests, [])
      } finally {client.dispose()}
    } finally {release.resolve(); await host.close()}
    const reopened = await open({provider: 'openrouter', model: 'minimax/minimax-m3'})
    const client = reopened.connect('operator', Number.MAX_SAFE_INTEGER)
    try {
      assert.deepEqual(requests, [])
      await client.writeSessionInput(id, {value: 'hello', requestId: 'msg'}, t.signal)
      await t.waitFor(async () => {
        const {call} = await client.readSession(id, t.signal)
        assert.match(JSON.stringify(call.outcome), /model_unavailable|Could not read the model catalog/)
      })
      assert.deepEqual(requests, ['https://api.openai.com/v1/models'])
    } finally {client.dispose(); await reopened.close()}
  })
})

test('terminal failure preserves completed md-v1 snapshot turns for subsequent forks and LocalModels.catalog caches per provider', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    let modelListFetches = 0
    let genCall = 0
    const seenInputs: unknown[][] = []
    const pingTool = {
      id: 'ping',
      description: 'Return a retained image',
      imports: {retain: 'content_retain'},
      input: {type: 'object', additionalProperties: false, properties: {tag: {type: 'string'}}},
      output: {type: 'object'},
      body: null,
      executor: {async execute(ctx: InvocationContext) {
        const part = await ctx.content.retain((async function* () {yield Buffer.from('retained')})(),
          {filename: 'step.png', mediaType: 'image/png'}, ctx.signal)
        return {status: 'completed' as const, value: {parts: [{data: ctx.input}, part]}}
      }},
    }
    const send = (async (rawUrl: unknown, init?: RequestInit) => {
      const url = typeof rawUrl === 'string' ? rawUrl : rawUrl instanceof URL ? rawUrl.href : (rawUrl as Request).url
      if (url.endsWith('/v1/models')) {
        modelListFetches++
        return new Response(JSON.stringify({data: [{id: 'gpt-6.2-astra'}]}), {status: 200, headers: {'content-type': 'application/json'}})
      }
      if (!url.endsWith('/v1/responses')) throw new Error('Unexpected fetch: ' + url)
      const body = JSON.parse(String(init?.body ?? '{}'))
      seenInputs.push(body.input)
      genCall++
      const sse = (output: unknown[]) => [
        `event: response.completed\ndata: ${JSON.stringify({type: 'response.completed', response: {
          id: 'resp-' + genCall, object: 'response', status: 'completed', model: body.model, output,
          usage: {input_tokens: 100, output_tokens: 10, total_tokens: 110, input_tokens_details: {cached_tokens: 0}},
        }})}`,
      ].join('\n\n') + '\n\n'
      // Turn 1 (first assistant call): finishes normally.
      if (genCall === 1) {
        return new Response(sse([{id: 'm1', type: 'message', role: 'assistant', status: 'completed',
          content: [{type: 'output_text', text: 'first-done', annotations: []}]}]),
          {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      // Turn 2 (second assistant call): executes one tool call, then fails terminally on its next model step!
      if (genCall === 2) {
        return new Response(sse([{id: 'fc1', type: 'function_call', call_id: 'call_p1', name: 'ping', arguments: JSON.stringify({tag: 'saved-step'})}]),
          {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      if (genCall === 3) {
        return new Response(JSON.stringify({error: {type: 'invalid_request_error', message: 'Terminal refusal'}}),
          {status: 400, headers: {'content-type': 'application/json'}})
      }
      // Turn 3 (third assistant call) forks the failed second call and must see the completed ping tool turn!
      return new Response(sse([{id: 'm3', type: 'message', role: 'assistant', status: 'completed',
        content: [{type: 'output_text', text: 'resumed-after-failure', annotations: []}]}]),
        {status: 200, headers: {'content-type': 'text/event-stream'}})
    }) as typeof fetch

    const models = new LocalModels({provider: 'openai', model: 'gpt-6.2-astra'}, undefined, stateDir,
      {OPENAI_API_KEY: 'oa-key'}, {
        funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}),
        send,
      })

    // Concurrent catalog() calls coalesce into one provider fetch; cached reads hit TTL cache; refresh() invalidates.
    const [c1, c2, c3] = await Promise.all([
      models.catalog(t.signal, 'generation'),
      models.catalog(t.signal, 'generation'),
      models.catalog(t.signal),
    ])
    assert.equal(c1.offers.length, 1)
    assert.equal(c2.offers.length, 1)
    assert.equal(c3.offers.length, 1)
    assert.equal(modelListFetches, 1, 'Concurrent catalog() calls must coalesce into one provider fetch')
    await models.catalog(t.signal, 'generation', undefined, {cached: true})
    assert.equal(modelListFetches, 1, 'Subsequent cached catalog() call within TTL must hit per-provider cache')
    await models.refresh({OPENAI_API_KEY: 'oa-key'})
    await models.catalog(t.signal, 'generation', undefined, {cached: true})
    assert.equal(modelListFetches, 2, 'refresh() must invalidate cached provider catalogs')

    const host = await RuntimeHost.open({
      id: 'rt-failed-snapshot',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      models,
      bindings: [pingTool],
    }, t.signal)
    t.after(() => host.close().catch(() => {}))

    const pkgDir = join(dir, 'snap-pkg')
    await mkdir(pkgDir)
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/snap', main: 'main.mjs#main'}))
    await writeFile(join(pkgDir, 'worker.md'), '---\nname: worker\ntools:\n  - ping\n---\nWork.\n')
    await writeFile(join(pkgDir, 'main.mjs'), `
      export async function main(_input, ctx) {
        const h1 = await ctx.call('./worker.md', 'turn-1')
        const o1 = await h1.wait()
        if (o1.status !== 'completed') throw o1
        const h2 = await ctx.call('./worker.md', 'turn-2', {fork: {call: h1.id}})
        const o2 = await h2.wait()
        if (o2.status !== 'failed') throw new Error('Expected turn 2 failure, got ' + o2.status)
        // Forking the failed h2 must retain its completed ping turn!
        const h3 = await ctx.call('./worker.md', 'turn-3', {fork: {call: h2.id}})
        const o3 = await h3.wait()
        if (o3.status !== 'completed') throw o3
        return o3.value
      }
    `)
    await host.deploy('acme/snap', pkgDir, t.signal)
    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())
    const started = await client.startSession({binding: 'acme/snap', input: null, requestId: 'snap-1', persist: true}, t.signal)
    const done = await host.host.runtime.waitSession('operator', started.sessionId, undefined, t.signal)
    assert.equal(done.status, 'completed', JSON.stringify(done))
    assert.equal(done.outcome?.value, 'resumed-after-failure')
    // Turn 3's OpenAI request contains the completed ping tool output from failed Turn 2!
    const serialized = JSON.stringify(seenInputs.at(-1))
    assert.ok(serialized.includes('saved-step'), 'Forking after terminal failure must preserve completed turns from the failed call')
    assert.ok(serialized.includes('data:image/png;base64,' + Buffer.from('retained').toString('base64')))
    assert.equal(genCall, 4, 'Both the refusal and the follow-up reached the provider')
  })
})

test('static tools preserve native OpenAI signed reasoning state across multi-turn tool execution and RuntimeConfiguration persists overrides only', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    let genCall = 0
    const seen: Array<{input: unknown[]; tools: string[]}> = []
    const extraTool = {
      id: 'extra_op',
      description: 'Extra operation',
      input: {type: 'object', additionalProperties: false, properties: {x: {type: 'string'}}},
      output: {type: 'object'},
      body: null,
      executor: {async execute({input}: {input: unknown}) {
        const {x} = input as {x: string}
        return x === 'uncertain' ? {status: 'unknown' as const, value: null} : {status: 'completed' as const, value: {got: x}}
      }},
    }
    const send = (async (rawUrl: unknown, init?: RequestInit) => {
      const url = typeof rawUrl === 'string' ? rawUrl : rawUrl instanceof URL ? rawUrl.href : (rawUrl as Request).url
      if (url.endsWith('/v1/models')) {
        return new Response(JSON.stringify({data: [{id: 'gpt-6.2-astra'}]}), {status: 200, headers: {'content-type': 'application/json'}})
      }
      if (!url.endsWith('/v1/responses')) throw new Error('Unexpected fetch: ' + url)
      const body = JSON.parse(String(init?.body ?? '{}'))
      seen.push({input: body.input, tools: (body.tools ?? []).map((item: {name: string}) => item.name)})
      genCall++
      const sse = (output: unknown[]) => `event: response.completed\ndata: ${JSON.stringify({type: 'response.completed', response: {
        id: 'resp-' + genCall, object: 'response', status: 'completed', model: body.model, output,
        usage: {input_tokens: 100, output_tokens: 10, total_tokens: 110, input_tokens_details: {cached_tokens: 0}},
      }})}\n\n`
      if (genCall === 1) {
        return new Response(sse([
          {id: 'rs_1', type: 'reasoning', encrypted_content: 'enc-turn-1', summary: []},
          {id: 'fc_1', type: 'function_call', call_id: 'call_extra_1', name: 'extra_op', arguments: JSON.stringify({x: 'one'})},
          {id: 'fc_absent', type: 'function_call', call_id: 'absent', name: 'absent_op', arguments: '{}'},
          {id: 'fc_1b', type: 'function_call', call_id: 'call_extra_1b', name: 'extra_op', arguments: JSON.stringify({x: 'uncertain'})},
        ]), {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      if (genCall === 2) {
        return new Response(sse([
          {id: 'rs_2', type: 'reasoning', encrypted_content: 'enc-turn-2', summary: []},
          {id: 'fc_2', type: 'function_call', call_id: 'call_extra_2', name: 'extra_op', arguments: JSON.stringify({x: 'two'})},
        ]), {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      return new Response(sse([
        {id: 'msg_3', type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text: 'all-native', annotations: []}]},
      ]), {status: 200, headers: {'content-type': 'text/event-stream'}})
    }) as typeof fetch

    const models = new LocalModels({provider: 'openai', model: 'gpt-6.2-astra'}, undefined, stateDir,
      {OPENAI_API_KEY: 'oa-key'}, {funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}), send})
    const host = await RuntimeHost.open({
      id: 'rt-static-native',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      models,
      bindings: [extraTool],
    }, t.signal)
    t.after(() => host.close().catch(() => {}))

    // Verify RuntimeConfiguration persists only explicit overrides (empty {} initially) so future defaults never drift.
    const cfgRow = await host.config.read(t.signal)
    assert.equal(cfgRow.revision, 1)
    assert.equal(cfgRow.config.compaction.resultBytes, 1024 * 1024)
    assert.equal(cfgRow.config.callsPerInput, 32768)
    const updatedCfg = await host.config.update(cfgRow.revision, {compaction: {maxTokens: 120000}}, t.signal)
    assert.equal(updatedCfg.config.compaction.maxTokens, 120000)
    assert.equal(updatedCfg.config.compaction.resultBytes, 1024 * 1024)

    const pkgDir = join(dir, 'static-pkg')
    await mkdir(pkgDir)
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/static', main: 'worker.md'}))
    await writeFile(join(pkgDir, 'worker.md'), '---\nname: worker\ntools:\n  - extra_op\n---\nWork.\n')
    await host.deploy('acme/static', pkgDir, t.signal)
    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())
    const started = await client.startSession({binding: 'acme/static', input: 'go', requestId: 'static-1', persist: true}, t.signal)
    const done = await host.host.runtime.waitSession('operator', started.sessionId, undefined, t.signal)
    assert.equal(done.status, 'completed', JSON.stringify(done))
    assert.equal(done.outcome?.value, 'all-native')
    assert.equal(seen.length, 3)
    assert.deepEqual(seen[0]!.tools, ['extra_op'])
    assert.deepEqual(seen[1]!.tools, ['extra_op'])
    assert.deepEqual(seen[2]!.tools, ['extra_op'])
    const receipts = seen[1]!.input.filter((item): item is {call_id: string; output: string} =>
      (item as {type?: string}).type === 'function_call_output')
    assert.deepEqual(receipts.map(item => [item.call_id, JSON.parse(item.output)]), [
      ['call_extra_1', {status: 'completed', value: {got: 'one'}}],
      ['absent', {status: 'failed', value: unavailableTool}],
      ['call_extra_1b', {status: 'unknown', value: null}],
    ])
    assert.ok(seen[1]!.input.some(item => (item as {encrypted_content?: string}).encrypted_content === 'enc-turn-1'))
    assert.ok(seen[2]!.input.some(item => (item as {encrypted_content?: string}).encrypted_content === 'enc-turn-1'))
    assert.ok(seen[2]!.input.some(item => (item as {encrypted_content?: string}).encrypted_content === 'enc-turn-2'))
  })
})

test('ModelDefaults persists default config across host restarts, inherits into new admissions, prunes on model switch, and enriches parked selected-model-v1 sessions', async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const dbPath = join(stateDir, 'history.sqlite')
    const observed: Array<{provider: string; model: string; effort?: unknown}> = []
    const send = (async (rawUrl: unknown, init?: RequestInit) => {
      const url = typeof rawUrl === 'string' ? rawUrl : rawUrl instanceof URL ? rawUrl.href : (rawUrl as Request).url
      if (url.includes('/v1/models') && url.includes('openai')) {
        return Response.json({data: [{id: 'gpt-6.2-astra'}]})
      }
      if (url.includes('/v1/models') && url.includes('anthropic')) {
        return Response.json({data: [
          {id: 'claude-opus-5-5', max_input_tokens: 200000, max_tokens: 32000, capabilities: {effort: {supported: true, low: {supported: true}, medium: {supported: true}, high: {supported: true}, xhigh: {supported: true}, max: {supported: true}}}},
          {id: 'claude-haiku-4-5-20251001', max_input_tokens: 200000, max_tokens: 64000, capabilities: {effort: {supported: false}}},
        ]})
      }
      if (url.endsWith('/v1/responses')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        observed.push({provider: 'openai', model: body.model, effort: body.reasoning?.effort})
        const text = `openai:${body.model}:effort=${body.reasoning?.effort ?? 'default'}`
        const sse = `event: response.completed\ndata: ${JSON.stringify({type: 'response.completed', response: {
          id: 'resp-' + observed.length, object: 'response', status: 'completed', model: body.model,
          output: [{id: 'msg', type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text, annotations: []}]}],
          usage: {input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: {cached_tokens: 0}},
        }})}\n\n`
        return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      if (url.endsWith('/v1/messages')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        observed.push({provider: 'anthropic', model: body.model, effort: body.output_config?.effort})
        const text = `anthropic:${body.model}:effort=${body.output_config?.effort ?? 'default'}`
        const sse = `event: message_start\ndata: ${JSON.stringify({type: 'message_start', message: {id: 'm1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 10, output_tokens: 0}}})}\n\n`
          + `event: content_block_start\ndata: ${JSON.stringify({type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}})}\n\n`
          + `event: content_block_delta\ndata: ${JSON.stringify({type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text}})}\n\n`
          + `event: content_block_stop\ndata: ${JSON.stringify({type: 'content_block_stop', index: 0})}\n\n`
          + `event: message_delta\ndata: ${JSON.stringify({type: 'message_delta', delta: {stop_reason: 'end_turn', stop_sequence: null}, usage: {output_tokens: 5}})}\n\n`
          + `event: message_stop\ndata: ${JSON.stringify({type: 'message_stop'})}\n\n`
        return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      throw new Error('Unexpected fetch: ' + url)
    }) as typeof fetch

    const openHost = async (key: string) => {
      const models = new LocalModels({provider: 'openai', model: 'gpt-6.2-astra'}, undefined, stateDir,
        {OPENAI_API_KEY: key, ANTHROPIC_API_KEY: 'an-key'},
        {funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}), send})
      return RuntimeHost.open({
        id: 'rt-default-config',
        stateDir,
        database: dbPath,
        models,
      }, t.signal)
    }

    const pkgDir = join(dir, 'ui-pkg')
    await mkdir(join(pkgDir, 'ui'), {recursive: true})
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/ui', main: 'main.mjs#main', ui: 'ui'}))
    await writeFile(join(pkgDir, 'worker.md'), '---\nname: worker\n---\nReply.\n')
    await writeFile(join(pkgDir, 'title.md'), '---\nname: title\nconfig:\n  effort: low\n---\nTitle.\n')
    await writeFile(join(pkgDir, 'main.mjs'), `
      export async function main(_input, ctx) {
        for (;;) {
          const msg = await ctx.io.read()
          if (msg.done) return 'bye'
          const target = msg.value === 'title' ? './title.md' : './worker.md'
          const out = await (await ctx.call(target, msg.value)).wait()
          if (out.status !== 'completed') throw out
          await ctx.io.write(out.value)
        }
      }
    `)

    // 1. Set runtime default model + effort config, verify fail-fast validation, start a UI session, suspend, and restart host.
    const host1 = await openHost('initial-key')
    let closed1 = false
    t.after(() => closed1 ? undefined : host1.close().catch(() => {}))
    await host1.deploy('acme/ui', pkgDir, t.signal)
    await host1.modelSettings(t.signal, {choice: {kind: 'generation', provider: 'openai', model: 'gpt-6.2-astra'}})
    await assert.rejects(
      () => host1.modelSettings(t.signal, {choice: {kind: 'generation', config: {effort: 'minimal'}}}),
      /effort|enum|Invalid/i,
    )
    const setRes = await host1.modelSettings(t.signal, {choice: {kind: 'generation', config: {effort: 'xhigh'}}})
    assert.deepEqual(setRes.models[0]?.config, {effort: 'xhigh'})
    assert.deepEqual(await host1.previewModel(t.signal, 'generation'), {
      configured: true,
      model: {provider: 'openai', model: 'gpt-6.2-astra'},
      config: {effort: 'xhigh'},
    })

    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/headless', main: 'main.mjs#main'}))
    await host1.deploy('acme/headless', pkgDir, t.signal)
    const client1 = host1.connect('operator', Number.MAX_SAFE_INTEGER)
    const park = async (binding: string, requestId: string) => {
      const session = await client1.startSession({binding, input: null, requestId, persist: true}, t.signal)
      const stop = AbortSignal.any([t.signal, AbortSignal.timeout(15000)])
      const parked = await host1.host.runtime.waitSession('operator', session.sessionId, undefined, stop, 'settled')
      assert.equal(parked.status, 'waiting-for-input')
      await host1.host.runtime.suspend(session.sessionId)
      return session
    }
    const s1 = await park('acme/ui', 'dc-1')
    const direct = await park('acme/headless', 'direct')
    client1.dispose()
    await host1.close()
    closed1 = true

    // 2. Reopen host from SQLite: preview, parked session listSessionModels, and brand-new admissions all retain effort='xhigh'!
    const host2 = await openHost('new-connection')
    t.after(() => host2.close().catch(() => {}))
    assert.deepEqual(await host2.previewModel(t.signal, 'generation'), {
      configured: true,
      model: {provider: 'openai', model: 'gpt-6.2-astra'},
      config: {effort: 'xhigh'},
    })
    const client2 = host2.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client2.dispose())

    // Parked selected-model-v1 session before wake must still report its config AND catalog-enriched effort levels!
    const parkedModels = await client2.listSessionModels(s1.sessionId, t.signal)
    assert.deepEqual(parkedModels.current, {provider: 'openai', model: 'gpt-6.2-astra'})
    assert.deepEqual(parkedModels.config, {effort: 'xhigh'})
    assert.deepEqual(parkedModels.slots?.default?.settings?.effort, ['low', 'medium', 'high', 'xhigh', 'max'])

    // Wake s1 and verify effort='xhigh' reaches OpenAI, while title.md keeps lexical effort='low'.
    const roundtrip = async (sid: string, text: string, reqId: string, after?: string) => {
      await client2.writeSessionInput(sid, {value: text, requestId: reqId}, t.signal)
      const stream = await client2.streamSessionEvents(sid, {after}, t.signal)
      const activities: Array<{binding: string; tool?: true; phase: string}> = []
      for await (const ev of stream) {
        if (ev.type === 'activity') activities.push(ev.value)
        if (ev.type === 'output') return {value: ev.value, position: ev.position, activities}
      }
      throw new Error('Stream ended before output')
    }
    const resumed = await roundtrip(direct.sessionId, 'hello', 'direct-next')
    assert.equal(resumed.value, 'openai:gpt-6.2-astra:effort=xhigh')
    const r1 = await roundtrip(s1.sessionId, 'hi', 'm-1')
    assert.equal(r1.value, 'openai:gpt-6.2-astra:effort=xhigh')
    assert.equal(r1.activities.some(a => a.binding.startsWith('runtime/selected/') || a.binding.startsWith('runtime/default/')), false,
      'selected-model-v1 generation calls must never emit call.input activity: ' + JSON.stringify(r1.activities))
    const r1Title = await roundtrip(s1.sessionId, 'title', 'm-2', r1.position)
    assert.equal(r1Title.value, 'openai:gpt-6.2-astra:effort=low')
    assert.equal(r1Title.activities.some(a => a.binding.startsWith('runtime/selected/') || a.binding.startsWith('runtime/default/')), false)

    // Committed history for selected-model-v1 MUST record model.request + message, never call.input for the model binding.
    const s1History = await client2.history.readEntries(s1.sessionId, {limit: 100}, t.signal)
    assert.ok(s1History.entries.some(e => e.type === 'model.request'), 'Expected model.request in selected-model-v1 history')
    assert.ok(s1History.entries.some(e => e.type === 'message' && e.role === 'assistant'), 'Expected assistant message in selected-model-v1 history')
    assert.equal(s1History.entries.some(e => e.type === 'call.input' && typeof e.binding === 'string'
      && (e.binding.startsWith('runtime/selected/') || e.binding.startsWith('runtime/default/'))), false,
      'selected-model-v1 must never record generation calls as call.input')

    // New session after restart inherits default config automatically; explicit {effort: null} overrides cleanly.
    const s2 = await client2.startSession({binding: 'acme/ui', input: null, requestId: 'dc-2', persist: true}, t.signal)
    const r2 = await roundtrip(s2.sessionId, 'hi-2', 'm-3')
    assert.equal(r2.value, 'openai:gpt-6.2-astra:effort=xhigh')

    const s3 = await client2.startSession({
      binding: 'acme/ui', input: null, requestId: 'dc-3', persist: true,
      models: {default: {config: {effort: null}}},
    }, t.signal)
    const r3 = await roundtrip(s3.sessionId, 'hi-3', 'm-4')
    assert.equal(r3.value, 'openai:gpt-6.2-astra:effort=default')

    // Per-session configureSession does NOT mutate ModelDefaults.
    await client2.configureSession(s1.sessionId, {config: {effort: 'low'}}, t.signal)
    assert.deepEqual((await host2.previewModel(t.signal, 'generation')).config, {effort: 'xhigh'})

    // Switching runtime default model preserves compatible effort and prunes incompatible effort!
    const switchedOpus = await host2.modelSettings(t.signal, {choice: {kind: 'generation', provider: 'anthropic', model: 'claude-opus-5-5'}})
    assert.deepEqual(switchedOpus.models[0]?.config, {effort: 'xhigh'})
    const switchedHaiku = await host2.modelSettings(t.signal, {choice: {kind: 'generation', provider: 'anthropic', model: 'claude-haiku-4-5-20251001'}})
    assert.equal(switchedHaiku.models[0]?.config, undefined)
  })
})

test('RuntimeHost suppresses workspace terminal launchers and resolves active package UIs read-only', {timeout: 15000}, async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const host = await RuntimeHost.open({id: 'terminal-launch', stateDir, database: join(stateDir, 'history.sqlite')}, t.signal)
    t.after(() => host.close())
    const deployPkg = async (folder: string, name: string, launch?: Record<string, unknown>) => {
      const root = join(dir, folder)
      await mkdir(root, {recursive: true})
      await writeFile(join(root, 'berry.json'), JSON.stringify({name, main: 'main.mjs#main', ...(launch && {ui: 'ui'})}))
      await writeFile(join(root, 'main.mjs'), `export function main() {return {resume: done, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}}\nexport function done() {return 'ok'}\n`)
      if (launch) {
        await mkdir(join(root, 'ui'), {recursive: true})
        await writeFile(join(root, 'launch.json'), JSON.stringify(launch))
        await writeFile(join(root, 'ui', 'app.mjs'), 'export {}\n')
      }
      return host.deploy(name, root, t.signal)
    }
    await deployPkg('retired-workbench', 'acme/workbench', {workspace: true, command: ['node', 'app.mjs']})
    const tuiV1 = await deployPkg('ordinary-tui-v1', 'acme/tui', {command: ['node', 'app.mjs']})

    const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())
    const retiredWorkbench = await client.startSession({binding: 'acme/workbench', input: null, persist: true, requestId: 'retired-workbench'}, t.signal)
    const ordinaryTui = await client.startSession({binding: 'acme/tui', input: null, persist: true, requestId: 'ordinary-tui'}, t.signal)

    assert.equal(await host.sessionTerminalLaunch(retiredWorkbench.sessionId, 'operator', t.signal), null)
    const tuiLaunchV1 = await host.sessionTerminalLaunch(ordinaryTui.sessionId, 'operator', t.signal)
    assert.ok(tuiLaunchV1)
    assert.deepEqual(tuiLaunchV1.command, ['node', 'app.mjs'])

    // Updating the active package updates sessionTerminalLaunch read-only without mutating the session journal.
    const revisionBefore = (await client.readSession(ordinaryTui.sessionId, t.signal)).revision
    await deployPkg('ordinary-tui-v2', 'acme/tui', {command: ['node', 'app.mjs', '--v2']})
    const tuiLaunchV2 = await host.sessionTerminalLaunch(ordinaryTui.sessionId, 'operator', t.signal)
    assert.deepEqual(tuiLaunchV2?.command, ['node', 'app.mjs', '--v2'])
    assert.equal((await client.readSession(ordinaryTui.sessionId, t.signal)).revision, revisionBefore)

    // Removing the UI in a later version suppresses the terminal launcher cleanly; rollback restores it.
    await deployPkg('ordinary-tui-v3', 'acme/tui')
    assert.equal(await host.sessionTerminalLaunch(ordinaryTui.sessionId, 'operator', t.signal), null)
    await host.rollback('acme/tui', tuiV1.id, t.signal)
    assert.deepEqual((await host.sessionTerminalLaunch(ordinaryTui.sessionId, 'operator', t.signal))?.command, ['node', 'app.mjs'])
  })
})

test('RuntimeHost adopts compatible package deployments and rollbacks on idle sessions while keeping replay stacks and restricted grants safe', {timeout: 30000}, async t => {
  await withTempDir(async dir => {
    const stateDir = join(dir, 'state')
    const dbPath = join(stateDir, 'history.sqlite')
    const send = (async (rawUrl: unknown, init?: RequestInit) => {
      const url = typeof rawUrl === 'string' ? rawUrl : rawUrl instanceof URL ? rawUrl.href : (rawUrl as Request).url
      if (url.includes('/v1/models') && url.includes('openai')) return Response.json({data: [{id: 'gpt-6.2-astra'}]})
      if (url.includes('/v1/models') && url.includes('anthropic')) {
        return Response.json({data: [
          {id: 'claude-opus-5-5', max_input_tokens: 200000, max_tokens: 32000, capabilities: {effort: {supported: true, low: {supported: true}, medium: {supported: true}, high: {supported: true}}}},
        ]})
      }
      if (url.endsWith('/v1/responses')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        const serialized = JSON.stringify(body.input ?? '') + JSON.stringify(body.instructions ?? '')
        const promptTag = /PROMPT:(v\d+)/.exec(serialized)?.[1] ?? 'none'
        const items = Array.isArray(body.input) ? body.input : []
        const priorItems = JSON.stringify(items.slice(0, -1))
        const sawPrior = priorItems.includes('turn-1-marker')
        const text = `openai:${body.model}:effort=${body.reasoning?.effort ?? 'default'}:prompt=${promptTag}:prior=${sawPrior}`
        const sse = `event: response.completed\ndata: ${JSON.stringify({type: 'response.completed', response: {
          id: 'resp-1', object: 'response', status: 'completed', model: body.model,
          output: [{id: 'msg', type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text, annotations: []}]}],
          usage: {input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: {cached_tokens: 0}},
        }})}\n\n`
        return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      if (url.endsWith('/v1/messages')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        const msgs = Array.isArray(body.messages) ? body.messages : []
        const sys = JSON.stringify(body.system ?? '')
        const promptTag = /PROMPT:(v\d+)/.exec(sys)?.[1] ?? 'none'
        const toolResults = msgs.flatMap((m: {content?: unknown}) => Array.isArray(m.content) ? m.content : [])
          .filter((b: {type?: string}) => b.type === 'tool_result')
        const latestUserIndex = msgs.findLastIndex((m: {role?: string; content?: unknown}) => m.role === 'user' && typeof m.content === 'string')
        const latestText = String(latestUserIndex >= 0 ? msgs[latestUserIndex]?.content ?? '' : '')
        const sawPrior = JSON.stringify(msgs.slice(0, Math.max(0, latestUserIndex))).includes('turn-1-marker')
        const wantsHelper = latestText.includes('call-helper') && !toolResults.some((r: {tool_use_id?: string}) => r.tool_use_id === 'call-' + latestText)
        const sse = wantsHelper
          ? `event: message_start\ndata: ${JSON.stringify({type: 'message_start', message: {id: 'm1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 10, output_tokens: 0}}})}\n\n`
            + `event: content_block_start\ndata: ${JSON.stringify({type: 'content_block_start', index: 0, content_block: {type: 'tool_use', id: 'call-' + latestText, name: body.tools?.[0]?.name ?? 'run', input: {}}})}\n\n`
            + `event: content_block_stop\ndata: ${JSON.stringify({type: 'content_block_stop', index: 0})}\n\n`
            + `event: message_delta\ndata: ${JSON.stringify({type: 'message_delta', delta: {stop_reason: 'tool_use', stop_sequence: null}, usage: {output_tokens: 5}})}\n\n`
            + `event: message_stop\ndata: ${JSON.stringify({type: 'message_stop'})}\n\n`
          : (() => {
            const lastTool = toolResults.at(-1) as {content?: string} | undefined
            const text = `anthropic:${body.model}:effort=${body.output_config?.effort ?? 'default'}:prompt=${promptTag}:prior=${sawPrior}`
              + (lastTool ? `:tool=${lastTool.content}` : '')
            return `event: message_start\ndata: ${JSON.stringify({type: 'message_start', message: {id: 'm2', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 10, output_tokens: 0}}})}\n\n`
              + `event: content_block_start\ndata: ${JSON.stringify({type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}})}\n\n`
              + `event: content_block_delta\ndata: ${JSON.stringify({type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text}})}\n\n`
              + `event: content_block_stop\ndata: ${JSON.stringify({type: 'content_block_stop', index: 0})}\n\n`
              + `event: message_delta\ndata: ${JSON.stringify({type: 'message_delta', delta: {stop_reason: 'end_turn', stop_sequence: null}, usage: {output_tokens: 5}})}\n\n`
              + `event: message_stop\ndata: ${JSON.stringify({type: 'message_stop'})}\n\n`
          })()
        return new Response(sse, {status: 200, headers: {'content-type': 'text/event-stream'}})
      }
      throw new Error('Unexpected fetch: ' + url)
    }) as typeof fetch

    const extraTool = (id: string, value: string) => ({
      id, description: id, body: {}, input: {type: 'object', properties: {}}, output: {type: 'string'},
      executor: {async execute() {return {status: 'completed' as const, value}}},
    })
    const openHost = async () => {
      const models = new LocalModels({provider: 'openai', model: 'gpt-6.2-astra'}, undefined, stateDir,
        {OPENAI_API_KEY: 'oa-key', ANTHROPIC_API_KEY: 'an-key'},
        {funding: () => async () => ({async settle() {}, [Symbol.dispose]() {}}), send})
      return RuntimeHost.open({
        id: 'rt-upgrade', stateDir, database: dbPath, models,
        bindings: [extraTool('host_v1_tool', 'v1-host'), extraTool('host_v2_tool', 'v2-host')],
      }, t.signal)
    }

    const waitOutput = async (client: ReturnType<RuntimeHost['connect']>, sessionId: string, after?: string) => {
      const stream = await client.streamSessionEvents(sessionId, {after}, t.signal)
      for await (const ev of stream) {
        if (ev.type === 'output') return {value: ev.value, next: ev.position}
      }
      throw new Error('Stream closed before output')
    }
    const waitIdle = async (h: RuntimeHost, sessionId: string) => {
      const stop = AbortSignal.any([t.signal, AbortSignal.timeout(10000)])
      const obs = await h.host.runtime.waitSession('operator', sessionId, undefined, stop, 'settled')
      assert.equal(obs.status, 'waiting-for-input')
    }

    // 1. Explicit-continuation JS agent (v1 -> v2 -> restart -> reset model -> rollback to v1 -> incompatible v3 fail-closed)
    const writeCodeAgent = async (folder: string, version: string, options: {
      declareAgentModel?: boolean
      useV2Tool?: boolean
      resumeName?: string
    } = {}) => {
      const root = join(dir, folder)
      await mkdir(root, {recursive: true})
      await writeFile(join(root, 'berry.json'), JSON.stringify({
        name: 'acme/code-agent', main: 'main.mjs#main',
        ...(options.declareAgentModel && {models: {default: {provider: 'openai', model: 'gpt-6.2-astra'}}}),
      }))
      await writeFile(join(root, 'assistant.md'), `---\nname: assistant\n---\nPROMPT:${version}\n`)
      const resumeFn = options.resumeName ?? 'onInput'
      await writeFile(join(root, 'main.mjs'), `
        export function main() {
          return {resume: ${resumeFn}, state: {last: null}, wait: {operation: 'call', binding: 'io_read', input: {}}}
        }
        export async function ${resumeFn}(step, ctx) {
          if (step.outcome.status !== 'completed') return 'done'
          const msg = step.outcome.value
          if (msg === null) return 'bye'
          let extra = ''
          ${options.useV2Tool ? `try {
            const t = await (await ctx.call('host_v2_tool', {})).wait()
            extra = ':v2tool=' + (t.status === 'completed' ? t.value : t.status)
          } catch (e) { extra = ':v2tool=denied' }` : ''}
          const fork = step.state.last ? {call: step.state.last} : undefined
          const child = await ctx.call('./assistant.md', msg, fork ? {fork} : undefined)
          const out = await child.wait()
          if (out.status !== 'completed') throw out
          await ctx.io.write('${version}:' + out.value + extra)
          return {resume: ${resumeFn}, state: {last: child.id}, wait: {operation: 'call', binding: 'io_read', input: {}}}
        }
      `)
      return root
    }

    let host = await openHost()
    t.after(() => host.close())
    const depV1 = await host.deploy('acme/code-agent', await writeCodeAgent('code-v1', 'v1'), t.signal)
    let client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => client.dispose())

    const s1 = await client.startSession({binding: 'acme/code-agent', input: null, persist: true, requestId: 'code-1'}, t.signal)
    await waitIdle(host, s1.sessionId)
    let cur: string | undefined
    await client.writeSessionInput(s1.sessionId, {value: 'turn-1-marker', requestId: 'm1'}, t.signal)
    const out1 = await waitOutput(client, s1.sessionId, cur)
    cur = out1.next
    assert.equal(out1.value, 'v1:openai:gpt-6.2-astra:effort=default:prompt=v1:prior=false')
    await waitIdle(host, s1.sessionId)

    // User sets an explicit session model override and effort on v1.
    const configured = await client.configureSession(s1.sessionId, {
      model: {provider: 'anthropic', model: 'claude-opus-5-5'},
      config: {effort: 'high'},
    }, t.signal)
    assert.equal(configured.slots?.default?.source, 'session')

    // Deploy v2 declaring an agent default model (openai) AND using a newly added host tool.
    await host.deploy('acme/code-agent', await writeCodeAgent('code-v2', 'v2', {declareAgentModel: true, useV2Tool: true}), t.signal)
    await client.writeSessionInput(s1.sessionId, {value: 'turn-2', requestId: 'm2'}, t.signal)
    const out2 = await waitOutput(client, s1.sessionId, cur)
    cur = out2.next
    assert.equal(out2.value, 'v2:anthropic:claude-opus-5-5:effort=high:prompt=v2:prior=true:v2tool=v2-host')
    await waitIdle(host, s1.sessionId)

    // Restart RuntimeHost: upgraded session restores cleanly with session override intact and supports model:null reset.
    client.dispose()
    await host.close()
    host = await openHost()
    client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    const restoredView = await client.listSessionModels(s1.sessionId, t.signal)
    assert.equal(restoredView.current?.model, 'claude-opus-5-5')
    assert.equal(restoredView.slots?.default?.source, 'session')
    assert.deepEqual(restoredView.config, {effort: 'high'})

    const resetCfg = await client.configureSession(s1.sessionId, {model: null}, t.signal)
    assert.equal(resetCfg.model?.model, 'gpt-6.2-astra')
    assert.equal(resetCfg.slots?.default?.source, 'runtime')

    // Deploy incompatible v3 (renamed resume handler): idle session fails closed and retains v2 cleanly.
    await host.deploy('acme/code-agent', await writeCodeAgent('code-v3-broken', 'v3', {resumeName: 'renamedHandler'}), t.signal)
    await client.writeSessionInput(s1.sessionId, {value: 'turn-3-compat', requestId: 'm3'}, t.signal)
    const out3 = await waitOutput(client, s1.sessionId, cur)
    cur = out3.next
    assert.match(String(out3.value), /^v2:openai:gpt-6\.2-astra:.*:prompt=v2:prior=true:v2tool=v2-host$/)
    await waitIdle(host, s1.sessionId)

    // Roll back to v1: idle session adopts v1 again while keeping prior context!
    await host.rollback('acme/code-agent', depV1.id, t.signal)
    await client.writeSessionInput(s1.sessionId, {value: 'turn-4-rollback', requestId: 'm4'}, t.signal)
    const out4 = await waitOutput(client, s1.sessionId, cur)
    assert.match(String(out4.value), /^v1:openai:gpt-6\.2-astra:.*:prompt=v1:prior=true$/)
    await waitIdle(host, s1.sessionId)

    // 2. Interactive Markdown routine (md-v1) + "*" dependency adopts both dep and root updates.
    const writeHelper = async (folder: string, tag: string) => {
      const root = join(dir, folder)
      await mkdir(root, {recursive: true})
      await writeFile(join(root, 'berry.json'), JSON.stringify({name: 'acme/helper', main: 'helper.mjs#run'}))
      await writeFile(join(root, 'helper.mjs'), `export const run = {description: 'helper', input: {type: 'object', properties: {}}, output: {type: 'string'}, run: () => 'helper-${tag}'}\n`)
      return root
    }
    const writeMdChat = async (folder: string, tag: string) => {
      const root = join(dir, folder)
      await mkdir(root, {recursive: true})
      await writeFile(join(root, 'berry.json'), JSON.stringify({
        name: 'acme/md-chat', main: 'agent.md',
        dependencies: {'acme/helper': '*'},
        models: {default: {provider: 'anthropic', model: 'claude-opus-5-5'}},
      }))
      await writeFile(join(root, 'agent.md'), `---\nname: md-chat\ninteractive: true\ntools:\n  - acme/helper\n---\nPROMPT:${tag}\n`)
      return root
    }
    await host.deploy('acme/helper', await writeHelper('helper-v1', 'v1'), t.signal)
    await host.deploy('acme/md-chat', await writeMdChat('md-v1', 'v1'), t.signal)
    client.dispose()
    client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    const mdSession = await client.startSession({binding: 'acme/md-chat', input: 'turn-1-marker call-helper', persist: true, requestId: 'md-1'}, t.signal)
    let mdCur: string | undefined
    const mdOut1 = await waitOutput(client, mdSession.sessionId, mdCur)
    mdCur = mdOut1.next
    assert.match(String(mdOut1.value), /prompt=v1:prior=false:tool=.*helper-v1/)
    await waitIdle(host, mdSession.sessionId)

    // Update only the "*" dependency: root digest unchanged, idle session adopts helper-v2!
    await host.deploy('acme/helper', await writeHelper('helper-v2', 'v2'), t.signal)
    await client.writeSessionInput(mdSession.sessionId, {value: 'turn-2 call-helper', requestId: 'md-2'}, t.signal)
    const mdOut2 = await waitOutput(client, mdSession.sessionId, mdCur)
    mdCur = mdOut2.next
    assert.match(String(mdOut2.value), /prompt=v1:prior=true:tool=.*helper-v2/)
    await waitIdle(host, mdSession.sessionId)

    // Update root interactive md-v1 package: adopts prompt=v2 while preserving context!
    await host.deploy('acme/md-chat', await writeMdChat('md-v2', 'v2'), t.signal)
    await client.writeSessionInput(mdSession.sessionId, {value: 'turn-3', requestId: 'md-3'}, t.signal)
    const mdOut3 = await waitOutput(client, mdSession.sessionId, mdCur)
    assert.match(String(mdOut3.value), /prompt=v2:prior=true/)
    await waitIdle(host, mdSession.sessionId)

    // 3. Restricted session (withheld host tool) upgrades without escalating to withheld or newly added host tools, and restores cleanly.
    const writeRestricted = async (folder: string, version: string, includeV2Tool: boolean) => {
      const root = join(dir, folder)
      await mkdir(root, {recursive: true})
      await writeFile(join(root, 'berry.json'), JSON.stringify({name: 'acme/restricted', main: 'main.mjs#main'}))
      await writeFile(join(root, 'main.mjs'), `
        export function main() {
          return {resume: step, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}
        }
        export async function step(ev, ctx) {
          if (ev.outcome.status !== 'completed' || ev.outcome.value === null) return 'done'
          const check = async (name) => {
            try { return (await (await ctx.call(name, {})).wait()).status }
            catch { return 'denied' }
          }
          const r1 = await check('host_v1_tool')
          const r2 = ${includeV2Tool ? `await check('host_v2_tool')` : `'absent'`}
          await ctx.io.write('${version}:v1=' + r1 + ':v2=' + r2)
          return {resume: step, state: null, wait: {operation: 'call', binding: 'io_read', input: {}}}
        }
      `)
      return root
    }
    await host.deploy('acme/restricted', await writeRestricted('restricted-v1', 'v1', false), t.signal)
    client.dispose()
    client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    const rs = await client.startSession({
      binding: 'acme/restricted', input: null, persist: true, requestId: 'restricted-1',
      permissions: ['acme/restricted', 'io_read', 'io_write'],
    }, t.signal)
    await waitIdle(host, rs.sessionId)
    let rCur: string | undefined
    await client.writeSessionInput(rs.sessionId, {value: 'go', requestId: 'r1'}, t.signal)
    const rOut1 = await waitOutput(client, rs.sessionId, rCur)
    rCur = rOut1.next
    assert.equal(rOut1.value, 'v1:v1=denied:v2=absent')
    await waitIdle(host, rs.sessionId)

    await host.deploy('acme/restricted', await writeRestricted('restricted-v2', 'v2', true), t.signal)
    await client.writeSessionInput(rs.sessionId, {value: 'go', requestId: 'r2'}, t.signal)
    const rOut2 = await waitOutput(client, rs.sessionId, rCur)
    assert.equal(rOut2.value, 'v2:v1=denied:v2=denied')
    await waitIdle(host, rs.sessionId)

    // Restart RuntimeHost to prove restricted upgraded sessions restore without PermissionDenied on newly added host bindings.
    client.dispose()
    await host.close()
    host = await openHost()
    client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    assert.equal((await client.readSession(rs.sessionId, t.signal)).status, 'waiting-for-input')

    // 4. Imperative __replay__ session stays strictly pinned to its admitted digest.
    const writeReplay = async (folder: string, version: string) => {
      const root = join(dir, folder)
      await mkdir(root, {recursive: true})
      await writeFile(join(root, 'berry.json'), JSON.stringify({name: 'acme/replay', main: 'main.mjs#main'}))
      await writeFile(join(root, 'main.mjs'), `
        export async function main(_input, ctx) {
          const msg = await ctx.io.read()
          return '${version}:' + msg.value
        }
      `)
      return root
    }
    await host.deploy('acme/replay', await writeReplay('replay-v1', 'v1'), t.signal)
    client.dispose()
    client = host.connect('operator', Number.MAX_SAFE_INTEGER)
    const rep = await client.startSession({binding: 'acme/replay', input: null, persist: true, requestId: 'replay-1'}, t.signal)
    await waitIdle(host, rep.sessionId)
    await host.deploy('acme/replay', await writeReplay('replay-v2', 'v2'), t.signal)
    await client.writeSessionInput(rep.sessionId, {value: 'hello', requestId: 'rep-in'}, t.signal)
    const repDone = await host.host.runtime.waitSession('operator', rep.sessionId, undefined, t.signal)
    assert.deepEqual(repDone.outcome, {status: 'completed', value: 'v1:hello'})
  })
})
