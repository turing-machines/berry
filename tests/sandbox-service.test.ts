import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer, connect, Server} from 'node:net'
import {setImmediate as turn} from 'node:timers/promises'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {WebSocket} from 'ws'
import {SandboxConnection} from '../adapters/sandbox/connection.ts'
import {HostBridge} from '../adapters/computer/host-bridge.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {RemoteSandbox} from '../adapters/computer/sandbox.ts'
import {DockerSandboxResource} from '../adapters/sandbox/resource.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {sandboxHost} from './fixtures/sandbox-host.ts'
import {Logger, type LogRecord} from '../utils/log.ts'

const clock = new SystemClock()

test('a reverse-only sandbox use keeps its worker until release, then reconnects after idle', {timeout: 30000}, async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const owner = new SandboxConnection('computer', {socket: host.socket, scope}, host.home, 100)
  t.after(() => owner.close())
  for (let use = 1; use <= 2; use++) {
    // No callback traffic is needed: the open reverse listener itself is a use.
    const forward = await owner.reversePort(12345, t.signal), bridge = await owner.bridge(t.signal)
    const worker = host.workers.at(-1)!
    t.mock.timers.tick(100); await turn()
    assert.equal(bridge.failed, false)
    assert.equal(worker.exitCode, null)
    assert.equal(host.workers.length, use)
    const stopped = once(worker, 'close', {signal: t.signal})
    await forward.close()
    t.mock.timers.tick(100)
    await stopped
    assert.equal(bridge.failed, true)
    await turn()
  }
})

test('idle release closes its original uses without retiring a replacement sandbox tunnel', {timeout: 30000}, async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const arrived = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>(), released = Promise.withResolvers<LogRecord>()
  t.after(() => proceed.resolve())
  const scope = randomUUID(), host = await sandboxHost(t, scope), peers = new Set<ReturnType<typeof connect>>()
  const log = new Logger({level: 'debug', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write(record) {if (record.name === 'sandbox.connection.release') released.resolve(record)}}})
  const owner = new SandboxConnection('computer', {socket: host.socket, scope}, host.home, 100, log)
  t.after(() => owner.close())
  const target = createServer(socket => {
    peers.add(socket); socket.once('close', () => peers.delete(socket)); socket.on('error', () => socket.destroy())
    socket.write('ready'); socket.pipe(socket)
  })
  await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve))
  t.after(async () => {for (const peer of peers) peer.destroy(); await new Promise<void>(resolve => target.close(() => resolve()))})
  const port = (target.address() as {port: number}).port, original = await owner.bridge(t.signal)
  const first = await owner.forwardPort(port, t.signal), close = Server.prototype.close
  let held = false
  t.mock.method(Server.prototype, 'close', function(this: Server, callback?: (error?: Error) => void) {
    const address = this.address()
    if (!held && address && typeof address !== 'string' && address.port === first.port) {
      held = true
      return close.call(this, error => {arrived.resolve(); void proceed.promise.then(() => callback?.(error))})
    }
    return close.call(this, callback)
  })
  t.mock.timers.tick(100)
  await arrived.promise
  const replacement = await owner.bridge(t.signal), next = await owner.forwardPort(port, t.signal)
  assert.notEqual(replacement, original)
  const client = connect({host: '127.0.0.1', port: next.port, signal: t.signal})
  t.after(() => client.destroy())
  assert.equal((await once(client, 'data', {signal: t.signal}))[0].toString(), 'ready')
  // The new connection's idle check can expire during the old release too.
  t.mock.timers.tick(100); await turn()
  proceed.resolve()
  const record = await released.promise
  assert.equal(record.attributes.outcome, 'completed')
  assert.ok(record.attributes.durationMs! >= 0)
  await turn()
  const echoed = once(client, 'data', {signal: t.signal})
  client.write('still connected')
  assert.equal((await echoed)[0].toString(), 'still connected')
  assert.equal(replacement.failed, false)
  const stopped = once(host.workers.at(-1)!, 'close', {signal: t.signal}), disconnected = once(client, 'close', {signal: t.signal})
  await next.close(); await disconnected
  t.mock.timers.tick(100)
  await stopped
  assert.equal(host.workers.length, 2)
  assert.equal(replacement.failed, true)
})

test('HTTP and WebSockets traverse the selected Computer tunnel to its original process', {timeout: 60000}, async t => {
  const arrived = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>()
  const scope = randomUUID(), host = await sandboxHost(t, scope, [], {arrived: arrived.resolve, ready: ready.promise})
  t.after(() => ready.resolve())
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-service-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace,
    new RemoteSandbox('computer', {socket: host.socket, scope}, directory))
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const child = await computer.start({cwd: '.', timeout: null, bytes: 4096, startup: true, command: process.execPath, args: ['--input-type=module', '-e', `
    import {createServer} from 'node:http'
    import {homedir} from 'node:os'
    import {WebSocketServer} from ${JSON.stringify(import.meta.resolve('ws'))}
    const server = createServer((request, response) => response.end(JSON.stringify({home: homedir(), path: request.url})))
    const sockets = new WebSocketServer({server, handleProtocols: protocols => protocols.has('events.v1') ? 'events.v1' : false})
    sockets.on('connection', socket => socket.on('message', (data, binary) => socket.send(data, {binary})))
    process.stdin.on('data', () => process.exit(0))
    server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({url: 'http://127.0.0.1:' + server.address().port + '/'})))
  `]}, [], undefined, t.signal)
  t.after(async () => {await child.stop(); await child.release?.()})
  let page = await child.read()
  while (!page.startup) {
    assert.equal(page.state, 'running', page.stderr)
    page = await child.observe(page.cursor, 1000, t.signal)
  }
  const target = new URL(JSON.parse(page.startup).url)
  const forward = await computer.forwarding!.forwardPort(Number(target.port), t.signal)
  t.after(() => forward.close())
  const endpoint = new URL('/document?mode=edit', target)
  endpoint.port = String(forward.port)
  assert.notEqual(endpoint.port, target.port)
  const fetching = fetch(endpoint, {signal: t.signal})
  void fetching.catch(arrived.reject)
  await arrived.promise
  ready.resolve()
  const response = await fetching
  assert.deepEqual(await response.json(), {home: host.home, path: '/document?mode=edit'})
  const socket = new WebSocket(endpoint.href.replace('http:', 'ws:'), 'events.v1')
  t.after(() => socket.terminate())
  await once(socket, 'open', {signal: t.signal})
  assert.equal(socket.protocol, 'events.v1')
  for (const [data, binary] of [[Buffer.alloc(70000, 37), true], ['', false]] as const) {
    const received = once(socket, 'message', {signal: t.signal})
    socket.send(data, {binary})
    const [bytes, isBinary] = await received
    assert.deepEqual(bytes, Buffer.from(data)); assert.equal(isBinary, binary)
  }
  const closed = once(socket, 'close', {signal: t.signal})
  await child.write('exit', true, t.signal)
  await child.done
  await closed
  await forward.close()
  await assert.rejects(fetch(endpoint, {signal: t.signal}), /fetch failed/)
  assert.equal(host.workers.length, 1)
  assert.equal(host.tunnels.length, 1)
})

test('a forwarded port never starts or reconnects a worker and cancellation withdraws its exact listener', {timeout: 30000}, async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const owner = new SandboxConnection('computer', {socket: host.socket, scope}, host.home)
  t.after(() => owner.close())
  await assert.rejects(owner.forwardPort(12345, t.signal), /original running sandbox/)
  assert.equal(host.workers.length, 0)
  const arrived = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>(), stop = new AbortController()
  t.after(() => proceed.resolve())
  const request = HostBridge.prototype.request
  const held = t.mock.method(HostBridge.prototype, 'request', async function<T>(this: HostBridge, ...args: Parameters<HostBridge['request']>) {
    arrived.resolve(); await proceed.promise
    return request.apply(this, args) as Promise<T>
  })
  const cancelled = assert.rejects(owner.reversePort(12345, stop.signal)), opening = owner.bridge(t.signal)
  void opening.catch(() => {})
  try {
    await arrived.promise; stop.abort()
    assert.equal(await Promise.race([cancelled.then(() => true), turn().then(() => false)]), true,
      'Cancelling one caller must finish while shared sandbox preparation is still pending')
    assert.equal(host.workers.length, 1)
  } finally {proceed.resolve(); await cancelled}
  const bridge = await opening
  held.mock.restore()
  await assert.rejects(owner.bridge(stop.signal))
  await assert.rejects(owner.forwardPort(65536, t.signal), /Invalid sandbox port/)
  const greeting = Buffer.alloc(70000, 61), connections = new Set<ReturnType<typeof connect>>(), released = Promise.withResolvers<void>()
  const server = createServer(socket => {
    connections.add(socket); socket.once('close', () => {connections.delete(socket); released.resolve()})
    socket.on('error', () => socket.destroy()); socket.write(greeting); socket.pipe(socket)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {for (const socket of connections) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve()))})
  const lifetime = new AbortController(), original = await owner.forwardPort((server.address() as {port: number}).port, lifetime.signal)
  const socket = connect({host: '127.0.0.1', port: original.port, signal: t.signal})
  t.after(() => socket.destroy())
  const received = Promise.withResolvers<Buffer>(), chunks: Buffer[] = []
  socket.on('data', chunk => {assert.ok(Buffer.isBuffer(chunk)); chunks.push(chunk); if (chunks.reduce((sum, bytes) => sum + bytes.length, 0) === greeting.length) received.resolve(Buffer.concat(chunks))})
  socket.once('error', received.reject)
  assert.deepEqual(await received.promise, greeting, 'The transport must retain payload bytes coalesced with its admission header')
  const closed = once(socket, 'close', {signal: t.signal})
  lifetime.abort()
  await Promise.all([original.close(), closed, released.promise])
  assert.equal(connections.size, 0, 'Cancelling the forward also releases the socket inside the sandbox')
  await assert.rejects(new Promise<void>((resolve, reject) => {
    const next = connect({host: '127.0.0.1', port: original.port, signal: t.signal})
    next.once('error', reject); next.once('connect', () => {next.destroy(); resolve()})
  }), {code: 'ECONNREFUSED'})
  await bridge.close()
  await assert.rejects(owner.forwardPort(12345, t.signal), /Original sandbox connection is unavailable/)
  assert.equal(host.workers.length, 1)
})

test('the sandbox resolves an application socket in the same Computer as its process', {timeout: 20000}, async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope), workspace = new Workspace(host.home)
  const remote = new RemoteSandbox('computer', {socket: host.socket, scope}, host.home)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, remote)
  const child = await computer.own('website', {command: 'node', args: ['-e',
    "require('node:http').createServer((q,r)=>r.end('from sandbox')).listen(process.env.BERRY_APPLICATION_SOCKET,()=>console.log('ready'))"],
    cwd: host.home, bytes: 4096, timeout: 15000, application: true, startup: true}, [], t.signal)
  try {
    let page = await child.observe(0, 1000, t.signal)
    while (!page.startup && !child.finished) page = await child.observe(page.cursor, 1000, t.signal)
    assert.equal(page.startup, 'ready')
    const id = child.context?.application
    assert.ok(id)
    const original = await computer.attach('website')
    try {assert.equal(original.context?.application, id)} finally {await original.release?.()}
    assert.ok(computer.applicationEndpoint)
    const endpoint = await computer.applicationEndpoint(id, t.signal)
    assert.ok(endpoint.port)
    try {assert.equal(await (await fetch('http://127.0.0.1:' + endpoint.port, {signal: t.signal})).text(), 'from sandbox')}
    finally {await endpoint.close?.()}
  } finally {try {await child.stop()} finally {await child.release?.(); await computer.close(); await workspace.close()}}
})

test('a network-disabled Computer exposes no forwarding capability', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-isolated-service-')), workspace = new Workspace(directory)
  const sandbox = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64)}, {workspace: directory, environment: {}})
  const computer = new LocalComputerResource('computer', {}, clock, undefined, sandbox)
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(computer.forwarding, undefined)
})

test('a refused reverse callback closes its client and records the transport cause', {timeout: 30000}, async t => {
  const refused = Promise.withResolvers<LogRecord>()
  const log = new Logger({level: 'debug', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write(record) {if (record.name === 'sandbox.port-failed') refused.resolve(record)}}})
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const owner = new SandboxConnection('computer', {socket: host.socket, scope}, host.home, undefined, log)
  t.after(() => owner.close())
  const callback = createServer()
  await new Promise<void>(resolve => callback.listen(0, '127.0.0.1', resolve))
  const port = (callback.address() as {port: number}).port
  await new Promise<void>(resolve => callback.close(() => resolve()))
  const forward = await owner.reversePort(port, t.signal)
  const client = connect({host: '127.0.0.1', port: forward.port, signal: t.signal})
  t.after(() => client.destroy())
  client.on('error', () => {})
  const closed = new Promise<void>(resolve => client.once('close', () => resolve()))
  client.resume()
  const [record] = await Promise.all([refused.promise, closed])
  assert.equal(record.attributes.errorCode, 'ECONNREFUSED')
  assert.equal(record.attributes.mode, 'reverse')
  assert.equal((await owner.bridge(t.signal)).failed, false, 'One refused callback does not retire the Computer')
})

for (const reset of [false, true]) test('reverse forwarding uses the original Computer and preserves a response after request EOF' + (reset ? ' with a TCP reset' : ''), {timeout: 30000}, async t => {
  // Forced disconnection can reset the stream; confirmation still waits for close.
  const disconnected = (socket: ReturnType<typeof connect>) => new Promise<void>((resolve, reject) => {
    socket.once('error', error => {if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error)})
    socket.once('close', () => resolve())
  })
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const owner = new SandboxConnection('computer', {socket: host.socket, scope}, host.home)
  t.after(() => owner.close())
  await assert.rejects(owner.reversePort(0, t.signal), /Invalid sandbox port/)
  const payload = Buffer.alloc(200000, 71), reply = Buffer.alloc(300000, 82)
  const observed = Promise.withResolvers<Buffer>(), sockets = new Set<ReturnType<typeof connect>>()
  const callback = createServer({allowHalfOpen: true}, socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => socket.destroy())
    const chunks: Buffer[] = []
    socket.on('data', chunk => {assert.ok(Buffer.isBuffer(chunk)); chunks.push(chunk)})
    socket.once('end', () => {observed.resolve(Buffer.concat(chunks)); socket.end(reply)})
  })
  await new Promise<void>(resolve => callback.listen(0, '127.0.0.1', resolve))
  t.after(async () => {for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => callback.close(() => resolve()))})
  const lifetime = new AbortController(), forward = await owner.reversePort((callback.address() as {port: number}).port, lifetime.signal)
  const bridge = await owner.bridge(t.signal)
  t.after(() => forward.close())
  const client = connect({host: '127.0.0.1', port: forward.port, signal: t.signal})
  t.after(() => client.destroy())
  client.end(payload)
  const chunks: Buffer[] = []
  for await (const chunk of client) chunks.push(chunk)
  assert.deepEqual(await observed.promise, payload)
  assert.deepEqual(Buffer.concat(chunks), reply)
  const held = connect({host: '127.0.0.1', port: forward.port, signal: t.signal})
  held.resume()
  t.after(() => held.destroy())
  await once(held, 'connect', {signal: t.signal})
  const ended = disconnected(held)
  lifetime.abort()
  await Promise.all([forward.close(), ended])
  const next = await owner.reversePort((callback.address() as {port: number}).port, t.signal)
  const active = connect({host: '127.0.0.1', port: next.port, signal: t.signal})
  active.resume()
  t.after(() => active.destroy())
  await once(active, 'connect', {signal: t.signal})
  const lost = disconnected(active)
  if (reset) active.destroy(Object.assign(new Error('Controlled TCP reset'), {code: 'ECONNRESET'}))
  await Promise.all([lost, bridge.close()])
  await next.done
  await next.close()
  await assert.rejects(owner.reversePort(12345, t.signal), /Original sandbox connection is unavailable/)
  assert.equal(host.workers.length, 1)
})
