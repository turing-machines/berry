import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {packageLimits} from '../host/package-limits.ts'
import {RuntimeHost} from '../host/runtime-host.ts'
import {runtimeServer} from '../host/runtime-server.ts'
import {Listener} from '../server/listener.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import {RuntimeTarget} from './runtime-target.ts'

async function withLocalRuntime(signal: AbortSignal, run: (ctx: {dir: string; host: RuntimeHost; runtime: RuntimeTarget}) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'berry-runtime-target-'))
  const previousConfig = process.env.BERRY_CONFIG_DIR
  process.env.BERRY_CONFIG_DIR = join(dir, 'config')
  const stateDir = join(dir, 'state')
  const store = join(stateDir, 'history.sqlite')
  const host = await RuntimeHost.open({id: 'target-sync', stateDir, database: store}, signal)
  const access = LocalEndpoint.credentials()
  const stop = new AbortController()
  const abort = () => stop.abort(signal.reason)
  signal.addEventListener('abort', abort, {once: true})
  const server = runtimeServer(host, {runtime: 'target-sync', scope: 'operator', ...access}, packageLimits, stop.signal)
  const listener = new Listener(server.handle, 'loopback', 0, server.upgrade)
  const ready = Promise.withResolvers<void>()
  const serving = LocalEndpoint.serve(false, access, stop.signal, async publish => {
    const url = await listener.listen()
    await publish(url, store, process.pid)
    ready.resolve()
    await new Promise<void>(resolve => stop.signal.addEventListener('abort', () => resolve(), {once: true}))
  }).catch(error => {
    ready.reject(error)
    throw error
  })
  try {
    await ready.promise
    await run({dir, host, runtime: RuntimeTarget.local()})
  } finally {
    signal.removeEventListener('abort', abort)
    stop.abort()
    await serving.catch(() => {})
    await listener.close()
    await host.close()
    if (previousConfig === undefined) delete process.env.BERRY_CONFIG_DIR
    else process.env.BERRY_CONFIG_DIR = previousConfig
    await rm(dir, {recursive: true, force: true})
  }
}

test('RuntimeTarget.syncDefaultAgent deploys bundled berry.code on first use and updates, while respecting custom deploys and rollbacks', {timeout: 30000}, async t => {
  await withLocalRuntime(t.signal, async ({dir, host, runtime}) => {
    const name = await runtime.defaultAgent()
    assert.equal(name, 'berry.code')

    // Fresh runtime: installIfMissing=false leaves berry.code uninstalled.
    assert.equal(await runtime.syncDefaultAgent(t.signal, false), undefined)
    assert.equal(host.registry.resolve('berry.code'), undefined)

    // First use (installIfMissing=true) deploys bundled berry.code.
    assert.equal(await runtime.syncDefaultAgent(t.signal, true), 'berry.code')
    const bundledDigest = host.registry.resolve('berry.code')
    assert.ok(bundledDigest)
    const afterInstall = host.registry.history('berry.code').items.length

    // Idempotent when already on bundled digest.
    assert.equal(await runtime.syncDefaultAgent(t.signal, false), 'berry.code')
    assert.equal(host.registry.history('berry.code').items.length, afterInstall)

    // Operator custom deployment is preserved because bundled digest is already in history.
    const customDir = join(dir, 'custom-code')
    await mkdir(customDir)
    await writeFile(join(customDir, 'berry.json'), JSON.stringify({name: 'berry.code', main: 'main.mjs#main'}))
    await writeFile(join(customDir, 'main.mjs'), 'export function main() {return "custom"}\n')
    const customDep = await host.deploy('berry.code', customDir, t.signal)
    assert.notEqual(customDep.digest, bundledDigest)

    assert.equal(await runtime.syncDefaultAgent(t.signal, false), 'berry.code')
    assert.equal(await runtime.syncDefaultAgent(t.signal, true), 'berry.code')
    assert.equal(host.registry.resolve('berry.code'), customDep.digest)
  })

  // Simulate CLI update: runtime has an older digest deployed and bundled digest has never been seen yet.
  await withLocalRuntime(t.signal, async ({dir, host, runtime}) => {
    const oldDir = join(dir, 'old-code')
    await mkdir(oldDir)
    await writeFile(join(oldDir, 'berry.json'), JSON.stringify({name: 'berry.code', main: 'main.mjs#main'}))
    await writeFile(join(oldDir, 'main.mjs'), 'export function main() {return "old"}\n')
    const oldDep = await host.deploy('berry.code', oldDir, t.signal)

    // Syncing on startup (installIfMissing=false) auto-deploys the unseen bundled version.
    assert.equal(await runtime.syncDefaultAgent(t.signal, false), 'berry.code')
    const bundledDigest = host.registry.resolve('berry.code')
    assert.ok(bundledDigest && bundledDigest !== oldDep.digest)

    // Rolling back to the old deployment is respected on subsequent launches.
    await host.rollback('berry.code', oldDep.id, t.signal)
    assert.equal(host.registry.resolve('berry.code'), oldDep.digest)
    assert.equal(await runtime.syncDefaultAgent(t.signal, false), 'berry.code')
    assert.equal(host.registry.resolve('berry.code'), oldDep.digest)
  })
})
