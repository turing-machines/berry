import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync, statSync, utimesSync, linkSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deployDesktop, writeDesktopManifest, readDesktopInputs, inspectDesktop } from '../scripts/desktop-deploy.ts'
import { EventEmitter } from 'node:events'
import {createServer} from 'node:http'
import {requireCompleteDeployment} from '../clients/desktop/deployment.ts'

test('whole-artifact inspection refuses foreign filesystem traversal before reading payloads', t => {
  t.mock.method(fs, 'realpathSync', () => process.platform === 'win32' ? '\\\\wsl.localhost\\Ubuntu\\artifact' : '/mnt/c/Berry')
  t.mock.method(fs, 'readFileSync', () => {throw new Error('Payload must not be read')})
  syncBuiltinESMExports()
  try {assert.throws(() => inspectDesktop('foreign'), /native filesystem/)}
  finally {t.mock.restoreAll(); syncBuiltinESMExports()}
})

test('linked isolated installations retain both immutable cache artifacts through replacement and tampering refusal', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-linked-desktop-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const first = join(root, 'first'), second = join(root, 'second'), target = join(root, 'installation')
  for (const [source, text] of [[first, 'original'], [second, 'candidate']]) {
    mkdirSync(join(source!, 'resources'), {recursive: true})
    writeFileSync(join(source!, 'Berry.exe'), text!); writeFileSync(join(source!, 'resources/app.asar'), text!)
    writeDesktopManifest(source!)
  }
  deployDesktop(first, target, false, undefined, linkSync)
  assert.equal(statSync(join(first, 'Berry.exe')).ino, statSync(join(target, 'Berry.exe')).ino)
  deployDesktop(second, target, false, undefined, linkSync)
  assert.equal(readFileSync(join(first, 'Berry.exe'), 'utf8'), 'original')
  assert.equal(readFileSync(join(second, 'Berry.exe'), 'utf8'), 'candidate')
  assert.equal(readFileSync(join(target, 'Berry.exe'), 'utf8'), 'candidate')
  writeFileSync(join(first, 'Berry.exe'), 'damaged cache')
  assert.throws(() => deployDesktop(first, target, false, undefined, linkSync), /hash mismatch/)
  assert.equal(readFileSync(join(target, 'Berry.exe'), 'utf8'), 'candidate')
})

test('retained native inputs verify only requested bytes and reject tampering or substituted links', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-desktop-inputs-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(join(root, 'resources'))
  writeFileSync(join(root, 'Berry.exe'), 'unused executable'); writeFileSync(join(root, 'resources/app.asar'), 'unused application')
  writeFileSync(join(root, 'resources/helper'), 'verified helper'); writeDesktopManifest(root)
  rmSync(join(root, 'Berry.exe')); rmSync(join(root, 'resources/app.asar'))
  const original = readDesktopInputs(root, ['resources/helper'])
  assert.equal(original.inputs['resources/helper']!.toString(), 'verified helper', 'Unrelated payload is never read')
  assert.match(original.identity, /^sha256:[a-f0-9]{64}$/)
  assert.throws(() => readDesktopInputs(root, ['../outside']), /absent/)
  const before = statSync(join(root, 'resources/helper'))
  writeFileSync(join(root, 'resources/helper'), 'tampered helper'); utimesSync(join(root, 'resources/helper'), before.atime, before.mtime)
  assert.throws(() => readDesktopInputs(root, ['resources/helper']), /hash mismatch/)
  assert.equal(original.inputs['resources/helper']!.toString(), 'verified helper', 'Consumers retain the bytes that were actually verified')
  rmSync(join(root, 'resources/helper')); writeFileSync(join(root, 'elsewhere'), 'verified helper')
  symlinkSync(join(root, 'elsewhere'), join(root, 'resources/helper'))
  assert.throws(() => readDesktopInputs(root, ['resources/helper']), /symbolic/)
})

test('an attached desktop backend cannot be reported as reopened by a non-owning shell', async t => {
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-attached-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const server = createServer((_request, response) => {response.setHeader('content-type', 'application/json'); response.end('{"machineId":"original"}')})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => {server.closeAllConnections(); server.close(() => resolve())}))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected local fixture address')
  const saved = {url: `http://127.0.0.1:${address.port}`, token: 'x'.repeat(32), machineId: 'original', pid: process.pid}
  writeFileSync(join(directory, 'connection.json'), JSON.stringify(saved))
  const machine = new DesktopMachine({directory, credentials: async () => {throw new Error('Must not create another history writer')}})
  t.after(() => machine.stop())
  await machine.ensure()
  await assert.rejects(machine.reopen('original'), /does not own/)
  assert.equal(machine.status, 'Running', 'Refusal retains the attached observation without interrupting its real owner')
  assert.equal((await (await fetch(saved.url)).json()).machineId, 'original')
})

test('desktop deployment retires only manifest-owned files and rejects escaping paths before copying', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const source = join(directory, 'source'), target = join(directory, 'target')
  mkdirSync(join(source, 'resources'), { recursive: true })
  mkdirSync(target)
  writeFileSync(join(source, 'Berry.exe'), 'new executable')
  writeFileSync(join(source, 'resources/app.asar'), 'new application')
  writeDesktopManifest(source)
  writeFileSync(join(target, 'retired.dll'), 'old distribution')
  writeFileSync(join(target, 'machine.sqlite'), 'user history')
  writeFileSync(join(target, 'Berry-Android-preview.apk'), 'independent delivery')
  const manifest = join(target, '.berry-desktop-files.json')
  writeFileSync(manifest, JSON.stringify({'../outside': 'a'.repeat(64)}))
  assert.throws(() => deployDesktop(source, target), /Invalid/)
  assert.equal(existsSync(join(target, 'Berry.exe')), false)
  writeFileSync(manifest, JSON.stringify({'retired.dll': 'a'.repeat(64)}))
  assert.equal(deployDesktop(source, target), 2)
  assert.equal(existsSync(join(target, 'retired.dll')), false)
  assert.equal(readFileSync(join(target, 'machine.sqlite'), 'utf8'), 'user history')
  assert.equal(readFileSync(join(target, 'Berry-Android-preview.apk'), 'utf8'), 'independent delivery')
  assert.equal(readFileSync(join(target, 'resources/app.asar'), 'utf8'), 'new application')
  mkdirSync(join(directory, 'elsewhere'))
  symlinkSync(join(directory, 'elsewhere'), join(source, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => writeDesktopManifest(source), /symbolic/)
})

test('desktop deployment reads only manifests for unchanged artifacts and copies only changed build contents', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-incremental-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const source = join(directory, 'source'), target = join(directory, 'target')
  mkdirSync(join(source, 'resources'), { recursive: true })
  writeFileSync(join(source, 'Berry.exe'), Buffer.alloc(2 * 1024 * 1024, 1))
  writeFileSync(join(source, 'resources/app.asar'), 'application')
  writeDesktopManifest(source)
  assert.equal(deployDesktop(source, target), 2)
  const before = new Date('2000-01-01T00:00:00Z')
  for (const file of ['Berry.exe', 'resources/app.asar', '.berry-desktop-files.json']) {
    utimesSync(join(target, file), before, before)
  }
  writeDesktopManifest(source)
  for (const method of ['existsSync', 'lstatSync', 'openSync', 'readFileSync', 'readdirSync'] as const) {
    const original = fs[method]
    t.mock.method(fs, method, (path: string, ...args: any[]) => {
      assert.ok(path !== join(source, 'Berry.exe') && path !== join(target, 'Berry.exe')
        && path !== join(source, 'resources') && path !== join(target, 'resources')
        && path !== join(source, 'resources/app.asar') && path !== join(target, 'resources/app.asar'),
      `Unchanged payload must not be inspected: ${method} ${path}`)
      return Reflect.apply(original, fs, [path, ...args])
    })
  }
  syncBuiltinESMExports()
  try { assert.equal(deployDesktop(source, target), 0) }
  finally { t.mock.restoreAll(); syncBuiltinESMExports() }
  for (const file of ['Berry.exe', 'resources/app.asar', '.berry-desktop-files.json']) {
    assert.equal(statSync(join(target, file)).mtimeMs, before.getTime(), file)
  }
  const changed = readFileSync(join(source, 'Berry.exe'))
  changed[changed.length - 1] = 2
  writeFileSync(join(source, 'Berry.exe'), changed)
  const stamp = statSync(join(source, 'Berry.exe')).mtime
  utimesSync(join(target, 'Berry.exe'), stamp, stamp)
  writeDesktopManifest(source)
  assert.equal(deployDesktop(source, target), 1, 'A build hash detects changed content even with matching sizes and timestamps')
  assert.deepEqual(readFileSync(join(target, 'Berry.exe')), readFileSync(join(source, 'Berry.exe')))
  assert.equal(statSync(join(target, 'resources/app.asar')).mtimeMs, before.getTime())
  const accepted = readFileSync(join(target, '.berry-desktop-files.json'), 'utf8')
  writeFileSync(join(source, 'resources/app.asar'), 'next application')
  writeDesktopManifest(source)
  writeFileSync(join(source, 'resources/app.asar'), 'not the built application')
  assert.throws(() => deployDesktop(source, target), /hash/)
  assert.equal(readFileSync(join(target, '.berry-desktop-files.json'), 'utf8'), accepted)
  assert.equal(readFileSync(join(target, 'resources/app.asar'), 'utf8'), 'application')
  writeFileSync(join(source, 'resources/app.asar'), 'next application')
  assert.equal(deployDesktop(source, target), 1, 'Retry applies the build after a preflight failure')
})

test('interrupted deployment cannot launch or hide touched files behind an older successful receipt', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-desktop-interrupted-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const target = join(root, 'installed'), original = join(root, 'original'), candidate = join(root, 'candidate')
  for (const [source, version] of [[original, 'original'], [candidate, 'candidate']]) {
    mkdirSync(join(source!, 'resources'), {recursive: true})
    writeFileSync(join(source!, 'Berry.exe'), version!)
    writeFileSync(join(source!, 'resources/app.asar'), version!)
  }
  writeFileSync(join(candidate, 'new.dll'), 'candidate-only')
  writeDesktopManifest(original); writeDesktopManifest(candidate)
  deployDesktop(original, target)
  writeFileSync(join(target, 'user-file'), 'retained')
  const receipt = readFileSync(join(target, '.berry-desktop-files.json'))
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === join(target, 'resources/app.asar')) throw new Error('Controlled interruption')
    return rename(from, to)
  })
  syncBuiltinESMExports()
  try {assert.throws(() => deployDesktop(candidate, target), /Controlled interruption/)}
  finally {t.mock.restoreAll(); syncBuiltinESMExports()}
  assert.equal(readFileSync(join(target, 'Berry.exe'), 'utf8'), 'candidate')
  assert.equal(existsSync(join(target, 'new.dll')), true)
  assert.deepEqual(readFileSync(join(target, '.berry-desktop-files.json')), receipt)
  assert.throws(() => requireCompleteDeployment(target), /interrupted/)
  assert.equal(deployDesktop(original, target), 2)
  assert.doesNotThrow(() => requireCompleteDeployment(target))
  assert.equal(readFileSync(join(target, 'Berry.exe'), 'utf8'), 'original')
  assert.equal(readFileSync(join(target, 'resources/app.asar'), 'utf8'), 'original')
  assert.equal(readFileSync(join(target, 'user-file'), 'utf8'), 'retained')
  assert.equal(existsSync(join(target, 'new.dll')), false)
  assert.equal(existsSync(join(target, '.berry-desktop-transfer.tmp')), false)
})

test('copied bytes must match the candidate before a successful installation receipt is published', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-desktop-copy-check-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const source = join(root, 'source'), target = join(root, 'installed')
  mkdirSync(join(source, 'resources'), {recursive: true})
  writeFileSync(join(source, 'Berry.exe'), 'verified executable')
  writeFileSync(join(source, 'resources/app.asar'), 'verified application')
  writeDesktopManifest(source)
  const copy = fs.copyFileSync
  t.mock.method(fs, 'copyFileSync', (from: fs.PathLike, to: fs.PathLike, mode?: number) => {copy(from, to, mode); writeFileSync(to, 'corrupted copy')})
  syncBuiltinESMExports()
  try {assert.throws(() => deployDesktop(source, target), /copied hash mismatch/)}
  finally {t.mock.restoreAll(); syncBuiltinESMExports()}
  assert.equal(existsSync(join(target, '.berry-desktop-files.json')), false)
  assert.throws(() => requireCompleteDeployment(target), /interrupted/)
  deployDesktop(source, target)
  assert.doesNotThrow(() => requireCompleteDeployment(target))
})

test('resident window close hides the UI; every quit waits for one teardown and then ends the app', async () => {
  const { Resident, quitAfter } = await import(new URL('../clients/desktop/resident.mjs', import.meta.url).href)
  let hidden = false, destroyed = false, quits = 0, prevented = 0, teardowns = 0, release!: () => void
  let template: any[] = []
  class Tray extends EventEmitter {
    setToolTip() {}
    setContextMenu(value: any[]) { template = value }
    destroy() { destroyed = true }
  }
  // Electron's quit asks every before-quit listener first; one that prevents it holds the app.
  const app: EventEmitter & {quit(): void} = Object.assign(new EventEmitter(), { quit: () => { quits++; app.emit('before-quit', { preventDefault: () => prevented++ }) } })
  const window = Object.assign(new EventEmitter(), { hide: () => { hidden = true }, isMinimized: () => false, show() {}, focus() {} })
  const resident = new Resident({ app, window, Tray, Menu: { buildFromTemplate: (value: any[]) => value }, machine: { status: 'Running' }, failed: (error: Error) => { throw error } })
  quitAfter(app, async () => { teardowns++; await new Promise<void>(done => { release = done }); resident.close() })
  window.emit('close', { preventDefault: () => prevented++ })
  assert.equal(hidden, true)
  assert.equal(prevented, 1)
  assert.ok(template.some(item => item.label === 'Machine: Running'))
  app.quit()
  app.quit()
  assert.equal(teardowns, 1, 'a second quit joins the teardown under way')
  assert.equal(prevented, 3)
  assert.equal(destroyed, false)
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(destroyed, true)
  assert.equal(quits, 3, 'the finished teardown ends the app')
  assert.equal(prevented, 3)
  window.emit('close', { preventDefault: () => prevented++ })
  assert.equal(prevented, 3, 'a quitting app lets its windows close')

  // A teardown that could not confirm every stop still ends the app.
  let failedQuits = 0
  const failing: EventEmitter & {quit(): void} = Object.assign(new EventEmitter(), { quit: () => { failedQuits++; failing.emit('before-quit', { preventDefault() {} }) } })
  quitAfter(failing, async () => { throw new Error('Local machine termination could not be confirmed') })
  failing.quit()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(failedQuits, 2)
})

test('cancelling desktop startup while credentials load cannot spawn a later backend', async () => {
  const { DesktopMachine } = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  let release!: (value: unknown) => void, entered!: () => void
  const loading = new Promise<void>(done => { entered = done })
  const machine = new DesktopMachine({ directory: join(tmpdir(), 'berry-missing-' + crypto.randomUUID()),
    credentials: () => { entered(); return new Promise(done => { release = done }) } })
  const start = machine.ensure()
  await loading
  await machine.stop()
  release({ openrouter: 'unused' })
  await assert.rejects(start, /cancelled/)
})

test('background backend preparation preserves a readable desktop connection', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-readiness-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.on('message', message => {
      if (message.type === 'stop') return process.disconnect()
      if (message.type !== 'boot') return
      process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:'fixture',pid:process.pid},workspace:'/fixture/workspace'})
      setImmediate(() => process.send({type:'progress',phase:'services',background:true}))
    })
  `)
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const prepared = Promise.withResolvers<void>()
  const machine = new DesktopMachine({directory: profile, runtime, origin: 'http://127.0.0.1:1', environment: {},
    credentials: async () => ({}), changed: () => {if (machine.startup.phase === 'services') prepared.resolve()}})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive: true, force: true})})
  const connection = await machine.ensure()
  await prepared.promise
  assert.equal(machine.status, 'Running')
  assert.equal(machine.owns(connection, 'fixture'), true)
  assert.equal(machine.workspace, '/fixture/workspace', 'Readiness names the working folder the shell shows as the person\'s files')
  assert.deepEqual(await machine.ensure(), connection)
})

test('a window\'s event streams travel through the desktop process and close with the window\'s reader', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-relay-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, process.platform === 'win32' ? 'junction' : 'dir')
  const seen: {url: string; authorization?: string}[] = [], closed = Promise.withResolvers<void>()
  const upstream = createServer((request, response) => {
    seen.push({url: request.url!, ...(request.headers.authorization ? {authorization: request.headers.authorization} : {})})
    response.writeHead(200, {'content-type': 'text/event-stream'})
    response.write('event: machine\ndata: {}\n\n')
    request.once('close', () => closed.resolve())
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(upstream.address() as {port: number}).port}`
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.on('message', message => {
      if (message.type === 'stop') return process.disconnect()
      if (message.type === 'boot') process.send({type:'ready',connection:{url:${JSON.stringify(url)},token:'x'.repeat(32),machineId:'relay',pid:process.pid}})
    })
  `)
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const origin = 'http://127.0.0.1:1'
  const machine = new DesktopMachine({directory: profile, runtime, origin, environment: {}, credentials: async () => ({})})
  t.after(async () => {await machine.stop(); upstream.closeAllConnections(); upstream.close(); rmSync(directory, {recursive: true, force: true})})
  await machine.ensure()
  const relayed = (path: string, init: RequestInit = {}) => machine.relay(new Request('berry-machine://local' + path,
    {...init, headers: {origin, authorization: 'Bearer window', ...init.headers as Record<string, string>}}), origin)
  const response: Response = await relayed('/observations?topics=machine')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), origin)
  const reader = response.body!.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: machine/)
  assert.deepEqual(seen, [{url: '/observations?topics=machine', authorization: 'Bearer window'}], 'The window\'s own credentials reach the machine unchanged')
  await reader.cancel()
  await closed.promise
  // Chromium gives a protocol handler no Origin for the window's own fetch.
  const own = await machine.relay(new Request('berry-machine://local/observations', {headers: {authorization: 'Bearer window'}}), origin)
  assert.equal(own.status, 200)
  await own.body!.cancel()
  for (const refused of [relayed('/machine'), relayed('/ports/a/messages'), relayed('/observations', {method: 'POST', body: '{}'}),
    machine.relay(new Request('berry-machine://local/observations', {headers: {origin: 'http://127.0.0.1:2'}}), origin)])
    assert.equal((await refused).status, 404, 'Only event streams of the window\'s own origin pass')
  assert.equal(seen.length, 2)
})

test('a stale endpoint whose recorded PID now belongs to another process does not block startup', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-stale-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  mkdirSync(profile)
  symlinkSync(join(process.execPath, '..'), bin, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.on('message', message => {
      if (message.type === 'stop') return process.disconnect()
      if (message.type === 'boot') process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:'fresh',pid:process.pid}})
    })
  `)
  // After a reboot the old runtime is gone and its PID may name any live process.
  const unused = createServer()
  await new Promise<void>(resolve => unused.listen(0, '127.0.0.1', resolve))
  const port = (unused.address() as {port: number}).port
  await new Promise<void>(resolve => unused.close(() => resolve()))
  writeFileSync(join(profile, 'connection.json'), JSON.stringify({url: `http://127.0.0.1:${port}`, token: 'x'.repeat(32), machineId: 'original', pid: process.pid}))
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const machine = new DesktopMachine({directory: profile, runtime, origin: 'http://127.0.0.1:1', environment: {}, credentials: async () => ({})})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive: true, force: true})})
  assert.equal(machine.owns(await machine.ensure(), 'fresh'), true)
})

test('the desktop backend starts before its browser endpoint exists and boots only once it does', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-early-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile'), started = join(directory, 'started')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(started)}, '')
    process.on('message', message => {
      if (message.type === 'stop') return process.disconnect()
      if (message.type !== 'boot') return
      process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:message.browserEndpoint,pid:process.pid}})
    })
  `)
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const endpoint = Promise.withResolvers<string>()
  const machine = new DesktopMachine({directory: profile, runtime, origin: 'http://127.0.0.1:1', environment: {},
    credentials: async () => ({}), browserEndpoint: endpoint.promise})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive: true, force: true})})
  const connection = machine.ensure()
  for (const deadline = Date.now() + 10000; !existsSync(started);) {
    assert.ok(Date.now() < deadline, 'The runtime process starts while the shell is still preparing')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(machine.status, 'Starting')
  endpoint.resolve('browser-endpoint')
  assert.equal(machine.owns(await connection, 'browser-endpoint'), true)
})

test('a desktop backend failure retains bounded diagnostics with credentials redacted', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-failure-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(bin, {recursive: true})
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  rmSync(bin, {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.once('message', message => {
      process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:'fixture',pid:process.pid}})
      setTimeout(() => {process.stderr.write('x'.repeat(70000) + message.credentials.openrouter + ' FAILURE', () => process.exit(2))}, 10)
    })
  `)
  const { DesktopMachine } = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const machine = new DesktopMachine({directory: profile, runtime, origin:'http://127.0.0.1:1', environment:{},
    credentials:async () => ({openrouter:'fixture-secret-not-for-diagnostics'})})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive:true,force:true})})
  await machine.ensure()
  const file = join(profile, 'backend-error.json'), deadline = Date.now() + 5000
  let failure
  while (!failure) {
    assert.ok(Date.now() < deadline, 'Backend failure must remain observable after process exit')
    try { failure = JSON.parse(readFileSync(file, 'utf8')) } catch { /* Wait for the diagnostic write to finish. */ }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(failure.code, 2)
  assert.ok(failure.diagnostics.length <= 65536)
  assert.match(failure.diagnostics, /\[redacted\] FAILURE$/)
  assert.ok(!failure.diagnostics.includes('fixture-secret'))
})

test('the shell restarts a machine that stops unexpectedly while running and stops supervising on explicit stop', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-restart-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile'), boots = join(directory, 'boots')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    const {appendFileSync, readFileSync} = require('node:fs')
    process.on('message', message => {
      if (message.type === 'stop') return process.disconnect()
      if (message.type !== 'boot') return
      appendFileSync(${JSON.stringify(boots)}, 'x')
      process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:'fixture',pid:process.pid}})
      if (readFileSync(${JSON.stringify(boots)}, 'utf8').length < 3) setTimeout(() => process.exit(3), 20)
    })
  `)
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const statuses: string[] = []
  const machine = new DesktopMachine({directory: profile, runtime, origin: 'http://127.0.0.1:1', environment: {},
    credentials: async () => ({}), restart: {initialMs: 40, maximumMs: 200, resetMs: 60000}, changed: (status: string) => statuses.push(status)})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive: true, force: true})})
  await machine.ensure()
  const deadline = Date.now() + 10000
  while (readFileSync(boots, 'utf8').length < 3 || machine.status !== 'Running') {
    assert.ok(Date.now() < deadline, 'The supervised machine must be started again: ' + statuses.join(','))
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(statuses.filter(status => status === 'Failed').length >= 2, 'Each unexpected stop stays observable')
  await machine.stop()
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(readFileSync(boots, 'utf8').length, 3, 'An explicit stop ends supervision')
  assert.equal(machine.status, 'Stopped')
})

test('desktop startup reports a missing runtime dependency instead of hiding its cause', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-import-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(bin, {recursive: true})
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  // A directory junction also works without Windows symlink privileges.
  rmSync(bin, {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, 'junction')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'),
    "import 'berry-missing-runtime-dependency'\n")
  const { DesktopMachine } = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const machine = new DesktopMachine({directory: profile, runtime, origin:'http://127.0.0.1:1', environment:{},
    credentials:async () => ({openrouter:'unused-test-credential'})})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive:true,force:true})})
  await assert.rejects(machine.ensure(), /ERR_MODULE_NOT_FOUND.*berry-missing-runtime-dependency/)
  assert.equal(machine.status, 'Failed')
  const failure = JSON.parse(readFileSync(join(profile, 'backend-error.json'), 'utf8'))
  assert.equal(failure.code, 1)
  assert.match(failure.diagnostics, /berry-missing-runtime-dependency/)
})

test('desktop observes reset progress and failure after its first ready message', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-reset-status-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, 'junction')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.once('message', () => {
      process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:'fixture',pid:process.pid}})
      setTimeout(() => {
        process.send({type:'progress',phase:'reset-processes'})
        process.send({type:'failed',message:'Reset cleanup refused fixture-secret'}, () => process.exit(1))
      }, 100)
    })
  `)
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const changes: {status: string; phase: string; error?: string}[] = []
  const machine = new DesktopMachine({directory: profile, runtime, origin: 'http://127.0.0.1:1', environment: {},
    credentials: async () => ({fixture: 'fixture-secret'}), changed: () => changes.push(machine.startup)})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive: true, force: true})})
  await machine.ensure()
  const deadline = Date.now() + 5000
  while (machine.status !== 'Failed') {assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10))}
  assert.ok(changes.some(state => state.status === 'Starting' && state.phase === 'reset-processes'))
  assert.equal(machine.startup.error, 'Reset cleanup refused [redacted]')
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(machine.status, 'Failed', 'Exit must retain the reason instead of becoming an unexplained Stopped state')
})

test('desktop forwards host capability configuration without persisting it as the program environment', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-config-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, 'junction')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    import {writeFileSync} from 'node:fs'
    import {join} from 'node:path'
    process.on('message', message => {
      if (message.type === 'stop') process.exit(0)
      if (message.type === 'boot') {
        const keys = ['BERRY_HOST_CONFIG', 'BERRY_BUDGET_USD', 'DOCKER_CONTEXT', 'TMPDIR', 'LC_CTYPE', 'UNGRANTED_VARIABLE']
        writeFileSync(join(process.argv[2], 'observed.json'), JSON.stringify(Object.fromEntries(keys.map(key => [key, process.env[key] ?? null]))))
        process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:'fixture',pid:process.pid}})
      }
    })
  `)
  const {DesktopMachine} = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  const environment = {BERRY_HOST_CONFIG: join(directory, 'host.yaml'), BERRY_BUDGET_USD: '5', DOCKER_CONTEXT: 'fixture',
    TMPDIR: join(directory, 'private-native-temp'), LC_CTYPE: 'UTF-8', UNGRANTED_VARIABLE: 'excluded'}
  const machine = new DesktopMachine({directory: profile, runtime, origin: 'http://127.0.0.1:1', environment,
    credentials: async () => ({openrouter: 'unused'})})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive: true, force: true})})
  await machine.ensure()
  assert.deepEqual(JSON.parse(readFileSync(join(profile, 'observed.json'), 'utf8')), {...environment, UNGRANTED_VARIABLE: null})
  assert.deepEqual(JSON.parse(readFileSync(join(profile, 'host.json'), 'utf8')), {TMPDIR: environment.TMPDIR, LC_CTYPE: 'UTF-8'})
})

test('desktop awaits backend readiness past the old deadline, shares startup and exposes actual phases', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-readiness-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, 'junction')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.on('message', message => {
      if (message.type === 'stop') process.exit(0)
      if (message.type === 'boot') {
        process.send({type:'progress',phase:'history'})
        setTimeout(() => process.send({type:'ready',connection:{url:'http://127.0.0.1:1',token:'x'.repeat(32),machineId:'fixture',pid:process.pid}}), 100)
      }
    })
  `)
  const { DesktopMachine } = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  let observed!: () => void
  const restoring = new Promise<void>(done => { observed = done })
  const states: string[] = []
  const machine = new DesktopMachine({directory: profile, runtime, origin:'http://127.0.0.1:1', environment:{},
    credentials:async () => ({openrouter:'unused'}), changed: () => {
      states.push(machine.startup.phase)
      if (machine.startup.phase === 'history') observed()
    }})
  t.after(async () => {t.mock.timers.reset(); await machine.stop(); rmSync(directory, {recursive:true,force:true})})
  t.mock.timers.enable({apis: ['setTimeout']})
  const start = machine.ensure()
  assert.equal(machine.ensure(), start)
  void start.catch(() => {})
  await restoring
  t.mock.timers.tick(60000)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(machine.status, 'Starting', 'A live backend must not be killed by a readiness deadline')
  t.mock.timers.reset()
  const connected = await start
  assert.ok(connected)
  assert.equal(machine.status, 'Running')
  assert.ok(states.includes('launching') && states.includes('history'))
  assert.equal(machine.owns(connected, 'fixture'), true)
  assert.equal(machine.owns(connected, 'another-machine'), false)
  assert.equal(machine.owns({...connected, token: 'another-token'}, 'fixture'), false)
  assert.equal(machine.owns({...connected, url: 'https://example.invalid'}, 'fixture'), false)
  const observations = states.length
  const reread = machine.ensure()
  assert.equal(machine.owns(connected, 'fixture'), true, 'Reading an owned live endpoint cannot revoke concurrent reopen authority')
  assert.deepEqual(await reread, connected)
  assert.equal(states.length, observations, 'Another window does not restart readiness observation')
  const reopening = machine.reopen('fixture')
  assert.equal(machine.owns(connected, 'fixture'), false, 'Actual stop still fences the previous connection')
  const reopened = await reopening
  assert.equal(machine.owns(reopened, 'fixture'), true)
  await machine.stop()
  assert.equal(machine.owns(connected, 'fixture'), false)
})

test('explicit stop cancels a backend waiting for readiness and allows a fresh attempt', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-desktop-cancel-'))
  const runtime = join(directory, 'runtime'), profile = join(directory, 'profile')
  const bin = join(runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  mkdirSync(join(bin, '..'), {recursive: true})
  symlinkSync(join(process.execPath, '..'), bin, 'junction')
  writeFileSync(join(runtime, 'host/composition/desktop-host.ts'), `
    process.on('message', message => {
      if (message.type === 'stop') process.exit(0)
      if (message.type === 'boot') process.send({type:'progress',phase:'history'})
    })
  `)
  const { DesktopMachine } = await import(new URL('../clients/desktop/machine.mjs', import.meta.url).href)
  let observed!: () => void
  const machine = new DesktopMachine({directory: profile, runtime, origin:'http://127.0.0.1:1', environment:{},
    credentials:async () => ({openrouter:'unused'}), changed: () => {
      if (machine.startup.phase === 'history') observed()
    }})
  t.after(async () => {await machine.stop(); rmSync(directory, {recursive:true,force:true})})
  for (let attempt = 0; attempt < 2; attempt++) {
    const restoring = new Promise<void>(done => { observed = done })
    const start = machine.ensure()
    const rejected = assert.rejects(start, /stopped before startup/)
    await restoring
    await machine.stop()
    await rejected
  }
})

test('packaged assets allow only their origin and safe static paths', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-assets-test-'))
  writeFileSync(join(directory, 'index.html'), '<html>Berry</html>')
  const { serveAssets } = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
  const assets = await serveAssets(directory, 0)
  t.after(async () => { await assets.close(); rmSync(directory, { recursive: true, force: true }) })
  const page = await fetch(assets.url, { signal: AbortSignal.timeout(2000) })
  assert.equal(await page.text(), '<html>Berry</html>')
  assert.match(page.headers.get('content-security-policy')!, /script-src 'self';/)
  const recovery = await fetch(assets.url + '/reset-password?token=isolated-token')
  assert.equal(await recovery.text(), '<html>Berry</html>')
  assert.equal(recovery.headers.get('referrer-policy'), 'no-referrer')
  for (const [path, method, expected] of [['/', 'POST', 403], ['/%2e%2e%2fsecret', 'GET', 403], ['/missing', 'GET', 404]] as const) {
    const response = await fetch(assets.url + path, { method, signal: AbortSignal.timeout(2000) })
    assert.equal(response.status, expected)
    await response.text()
  }
  // Only content-addressed exports may be retained by the renderer's cache.
  assert.equal(page.headers.get('cache-control'), 'no-store')
  writeFileSync(join(directory, 'index-0123456789abcdef0123456789abcdef.js'), 'export {}')
  const bundle = await fetch(assets.url + '/index-0123456789abcdef0123456789abcdef.js', { signal: AbortSignal.timeout(2000) })
  assert.equal(bundle.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  await bundle.text()
  writeFileSync(join(directory, 'diagram-runtime-' + '0'.repeat(64) + '.js'), 'export {}')
  const diagram = await fetch(assets.url + '/diagram-runtime-' + '0'.repeat(64) + '.js', { signal: AbortSignal.timeout(2000) })
  assert.equal(diagram.headers.get('cache-control'), 'no-store', 'Diagram documents never wait for a disk cache copy of their runtime')
  await diagram.text()
})
