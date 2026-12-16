import {connect, createServer} from 'node:net'
import {connect as connectHTTP2, type ClientHttp2Session, type ClientHttp2Stream} from 'node:http2'
import {once} from 'node:events'
import type {Duplex} from 'node:stream'
import {finished} from 'node:stream/promises'
import {isAbsolute} from 'node:path'
import {sandboxContract, sandboxProgram, sandboxAllocation, sandboxUUID, type SandboxAllocation, type SandboxProgram} from './wire.ts'
import {HostBridge, hostFrames} from '../computer/host-bridge.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {Content} from '../../runtime/memory/content.ts'
import {AdmissionPending, Refusal} from '../refusal.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {Logger, logError} from '../../utils/log.ts'
import type {ForwardedPort} from '../computer/forwarded-port.ts'

/** Where a hosted runtime's sandbox is reached: the host's private socket and
 * the runtime storage scope the host isolates. Plain data, so it crosses the
 * pool's process boundary like every other activation setting. */
export type SandboxEndpoint = Readonly<{socket: string; scope: string; execution?: string; revision?: string; requireTenantIsolation?: true; program?: SandboxProgram; allocation?: SandboxAllocation}>
export class SandboxStopped extends Refusal {}

export function sandboxEndpoint(value: unknown): SandboxEndpoint {
  if (!isObject(value) || !hasKeys(value, ['socket', 'scope'], ['execution', 'revision', 'requireTenantIsolation', 'program', 'allocation'])
    || value.revision !== undefined && (typeof value.revision !== 'string' || !value.execution)
    || value.execution !== undefined && (!sandboxUUID(value.execution) || value.program !== undefined)
    || value.allocation !== undefined && !sandboxAllocation(value.allocation)
    || value.program !== undefined && !sandboxProgram(value.program)
    || value.requireTenantIsolation !== undefined && value.requireTenantIsolation !== true || typeof value.socket !== 'string' || !isAbsolute(value.socket)
    || !sandboxUUID(value.scope))
    throw new Error('A sandbox endpoint requires an absolute socket path and a storage scope UUID')
  return Object.freeze({socket: value.socket, scope: value.scope, ...(value.execution && {execution: value.execution}), ...(value.revision && {revision: value.revision}), ...(value.program !== undefined && {program: value.program}),
    ...(value.allocation && {allocation: Object.freeze({...value.allocation})}),
    ...(value.requireTenantIsolation && {requireTenantIsolation: true as const})})
}

// One line each way, then the stream belongs to a process in the sandbox: its
// Computer worker, or HTTP/2 CONNECT streams in the sandbox's own network. The
// host refuses before any byte of either is exchanged.
async function handshake(endpoint: SandboxEndpoint, signal: AbortSignal, operation?: 'tunnel' | 'check' | 'template' | 'start' | 'stop') {
  signal.throwIfAborted()
  const socket = connect({path: endpoint.socket}), cancel = () => socket.destroy(new Error('Sandbox acquisition exceeded its bound'))
  // Keep a baseline error listener across microtasks and teardown so a peer
  // reset after the ready line never crashes the pool process with ECONNRESET.
  socket.on('error', () => socket.destroy())
  let connected = false
  signal.addEventListener('abort', cancel, {once: true})
  try {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => {connected = true; socket.off('error', onError); resolve()}
      const onError = (error: Error) => {socket.off('connect', onConnect); reject(error)}
      socket.once('connect', onConnect); socket.once('error', onError)
    })
    socket.write(JSON.stringify({contract: sandboxContract, scope: endpoint.scope, execution: endpoint.execution,
      allocation: endpoint.allocation, revision: endpoint.revision, program: endpoint.program, requireTenantIsolation: endpoint.requireTenantIsolation, operation}) + '\n')
    const line = await new Promise<string>((resolve, reject) => {
      let buffer = Buffer.alloc(0)
      const abort = () => reject(new Error('Sandbox acquisition was cancelled'))
      const data = (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk])
        const end = buffer.indexOf(10)
        if (end > 4096 || end < 0 && buffer.length > 4096) {reject(new Error('Sandbox host response exceeds its bound')); return}
        if (end < 0) return
        socket.pause()
        socket.off('data', data); socket.off('end', ended); socket.off('error', reject); signal.removeEventListener('abort', abort)
        // Anything after the line is already the process's own protocol.
        if (end + 1 < buffer.length) socket.unshift(buffer.subarray(end + 1))
        resolve(buffer.subarray(0, end).toString('utf8'))
      }
      // Once a payable start request was written, a closed socket does not prove
      // the host never launched the guest. Only pre-connect errors remain safe retries.
      const ended = () => reject(operation === 'start'
        ? new Error('Sandbox start outcome is unconfirmed')
        : new AdmissionPending('Waiting for the sandbox host'))
      socket.on('data', data); socket.once('end', ended); socket.once('error', reject)
      signal.addEventListener('abort', abort, {once: true})
    })
    const response: unknown = JSON.parse(line)
    if (!isObject(response) || response.contract !== sandboxContract) throw new Error('Unsupported sandbox host response')
    if (typeof response.error === 'string') {
      if (response.uncertain === true) throw new Error(response.error)
      if (response.stopped === true) throw new SandboxStopped(response.error)
      if (response.awaitingAdmission === true) throw new AdmissionPending(response.error)
      throw new Refusal(response.error)
    }
    if (response.ready !== true) throw new Error('Sandbox host did not admit this runtime')
    if (endpoint.allocation && (!sandboxAllocation(response.allocation) || response.allocation.cpus !== endpoint.allocation.cpus
      || response.allocation.memoryMiB !== endpoint.allocation.memoryMiB)) throw new Refusal('The host did not supply the selected sandbox allocation')
    // Only the peer owns the active container's policy. A development Computer
    // can serve a trusted command yet cannot admit authored tenant code.
    if (endpoint.requireTenantIsolation && response.tenantIsolation !== true) throw new Refusal('Sandbox host has not established tenant isolation')
    if (endpoint.revision && operation !== 'stop' && response.revision !== endpoint.revision) throw new Refusal('The host did not supply the original sandbox Template')
    return {socket, revision: typeof response.revision === 'string' ? response.revision : undefined}
  } catch (error) {
    socket.destroy()
    if (!connected && (signal.aborted || isObject(error) && ['ENOENT', 'ECONNREFUSED'].includes(String(error.code))))
      throw new AdmissionPending('Waiting for the sandbox host', {cause: error})
    if (operation !== 'start' && (signal.aborted || isObject(error) && ['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(String(error.code))))
      throw new AdmissionPending('Waiting for the sandbox host', {cause: error})
    throw error
  }
  finally {signal.removeEventListener('abort', cancel)}
}

export async function openSandboxProgram(endpoint: SandboxEndpoint, program: SandboxProgram, signal: AbortSignal) {
  const {socket} = await handshake({...endpoint, program, requireTenantIsolation: true}, signal)
  return socket
}

/** Only the lifecycle owner may start or release the specified execution. */
export async function changeSandbox(endpoint: SandboxEndpoint, operation: 'start' | 'stop' | 'check' | 'template', signal: AbortSignal) {
  if (!sandboxUUID(endpoint.execution)) throw new Refusal('An exact sandbox execution is required')
  const {socket, revision} = await handshake(endpoint, signal, operation)
  socket.destroy()
  return revision
}

// Each caller can stop waiting without cancelling another caller's acquisition.
async function waitForAcquisition<T>(opening: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>(), abort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', abort, {once: true})
  try {const value = await Promise.race([opening, cancelled.promise]); signal.throwIfAborted(); return value}
  finally {signal.removeEventListener('abort', abort)}
}

type Forward = Readonly<{connections: Set<Duplex>; close(): Promise<void>}>
type Browser = Readonly<{bridge: HostBridge; forward: ForwardedPort; endpoint: string}>
type Tunnel = Readonly<{bridge: HostBridge; stop: AbortController; opened: Promise<Readonly<{session: ClientHttp2Session; closed: Promise<void>}>>}>

// Idle connections release their worker. Reconnection addresses the same
// execution, whose lifetime is controlled by its host.
export class SandboxConnection {
  readonly version: string
  readonly #pkg: string
  readonly #endpoint: SandboxEndpoint
  readonly #workspace: string
  readonly #idleMs: number
  readonly #log: Logger
  #bridge: HostBridge | undefined
  #connecting: Promise<HostBridge> | undefined
  #tunnel: Tunnel | undefined
  readonly #browsers = new Map<string | undefined, Promise<Browser>>()
  readonly #forwards = new Set<Forward>()
  #idle: ReturnType<typeof setTimeout> | undefined
  #resting: Promise<void> | undefined
  #closing: Promise<void> | undefined
  constructor(pkg: string, endpoint: SandboxEndpoint, workspace: string, idleMs = 120_000, log = Logger.silent()) {
    this.#pkg = pkg; this.#endpoint = sandboxEndpoint(endpoint); this.#workspace = workspace; this.#idleMs = idleMs
    this.#log = log
    this.version = new Content({implementation: sandboxContract, component: pkg, scope: this.#endpoint.scope,
      ...(this.#endpoint.execution && {execution: this.#endpoint.execution}), workspace}, hostFrames.request).ref
  }
  // Requests and retained finite results keep their connection. Durable
  // results can be read from their journal after an idle connection retires.
  #touch(): void {
    clearTimeout(this.#idle)
    this.#idle = setTimeout(() => {
      this.#resting ??= this.#rest().finally(() => {
        this.#resting = undefined
        if (this.#bridge && !this.#bridge.failed && !this.closed) this.#touch()
      })
    }, this.#idleMs)
    this.#idle.unref()
  }
  async #rest(): Promise<void> {
    const bridge = this.#bridge, pending = [...this.#browsers]
    await Promise.allSettled(pending.map(([, browser]) => browser))
    if (this.#bridge !== bridge || this.#browsers.size !== pending.length || pending.some(([scope, browser]) => this.#browsers.get(scope) !== browser)) return
    if (!bridge || this.closed || bridge.inUse || [...this.#forwards].some(forward => forward.connections.size)) return
    const started = this.#log.time()
    this.#bridge = undefined; this.#browsers.clear()
    // Capture every retiring use before yielding: a replacement connection
    // may acquire its own tunnel while these original listeners are closing.
    const released = await Promise.allSettled([...this.#forwards].map(forward => forward.close()).concat(this.#closeTunnel(), bridge.close()))
    const failures = released.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    this.#log.emit(failures.length ? 'warn' : 'debug', 'sandbox.connection.release', {
      sourceId: this.#pkg, outcome: failures.length ? 'unknown' : 'completed', durationMs: this.#log.elapsed(started),
      ...failures.length ? logError(new AggregateError(failures, 'Sandbox connection release is unconfirmed')) : {}})
  }
  get closed(): boolean {return this.#closing !== undefined}
  async bridge(signal: AbortSignal): Promise<HostBridge> {
    signal.throwIfAborted()
    if (this.closed) throw new Refusal('This sandbox connection is closed; nothing was started')
    if (this.#bridge && !this.#bridge.failed) return this.#bridge
    // Acquisition is shared by concurrent callers, so it has its own bound;
    // a caller that gives up does not cancel the sandbox another one awaits.
    const connecting = this.#connecting ??= (async () => {
      const bounded = AbortSignal.timeout(60000), {socket} = await handshake(this.#endpoint, bounded), bridge = new HostBridge(socket, this.#log)
      socket.once('close', () => {if (this.#tunnel?.bridge === bridge) void this.#closeTunnel()})
      // The framing reader leaves the stream paused until its sole consumer
      // owns all following bytes, including bytes coalesced with admission.
      socket.resume()
      try {
        await bridge.request({action: 'configure', package: this.#pkg, workspace: this.#workspace, guest: true,
          scope: new Content({component: this.#pkg, workspace: this.#workspace}, hostFrames.request).ref.slice('sha256:'.length)}, bounded, 30000)
        if (this.closed) throw new Refusal('This sandbox connection is closed; nothing was started')
      } catch (error) {await bridge.close().catch(() => {}); throw error}
      this.#bridge = bridge
      this.#touch()
      return bridge
    })().finally(() => {this.#connecting = undefined})
    return waitForAcquisition(connecting, signal)
  }
  async request<T>(value: Value, signal: AbortSignal, milliseconds = 35000): Promise<{bridge: HostBridge; value: T}> {
    const previous = this.#bridge
    const bridge = await this.bridge(signal)
    // A retained worker may finish an accepted command across a Template change.
    // Explicit executions pin their revision at creation and check liveness at their lifecycle owner.
    if (previous === bridge && this.#endpoint.program === undefined && this.#endpoint.execution === undefined && isObject(value)
      && (value.action === 'start' || value.action === 'own' || value.action === 'browser')) {
      const {socket: check} = await handshake(this.#endpoint, AbortSignal.any([signal, AbortSignal.timeout(milliseconds)]), 'check')
      check.destroy()
    }
    try {return {bridge, value: await bridge.request<T>(value, signal, milliseconds)}}
    finally {if (!this.closed) this.#touch()}
  }
  // A port is borrowed from the already running Computer. Forwarding never
  // starts or reconnects a worker, or substitutes the host's loopback address.
  forwardPort(port: number, signal: AbortSignal): Promise<ForwardedPort> {
    if (!this.#bridge) return Promise.reject(new Refusal('Port forwarding requires the original running sandbox connection'))
    return this.#forward(port, this.#bridge, signal)
  }
  forwardApplication(id: string, signal: AbortSignal): Promise<ForwardedPort> {
    if (!/^[a-f0-9]{32}$/.test(id) || !this.#bridge) throw new Refusal('The original application connection is unavailable')
    return this.#forward('app-' + id, this.#bridge, signal)
  }
  async #stream(port: number | string, bridge: HostBridge, signal: AbortSignal): Promise<ClientHttp2Stream> {
    signal.throwIfAborted()
    if (this.closed || bridge.failed || this.#bridge !== bridge) throw new Refusal('Original sandbox connection is unavailable')
    if (this.#tunnel && this.#tunnel.bridge !== bridge) await this.#closeTunnel()
    if (!this.#tunnel) {
      const stop = new AbortController()
      const tunnel: Tunnel = {bridge, stop, opened: (async () => {
        const {socket} = await handshake(this.#endpoint, AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]), 'tunnel')
        if (this.closed || bridge.failed || stop.signal.aborted) {socket.destroy(); throw new Refusal('Original sandbox connection is unavailable')}
        const session = connectHTTP2('http://sandbox', {createConnection: () => socket, settings: {enablePush: false}})
        const closed = new Promise<void>(resolve => session.once('close', resolve))
        const cancel = () => session.destroy()
        stop.signal.addEventListener('abort', cancel, {once: true})
        session.on('error', error => {
          if (!stop.signal.aborted) this.#log.emit('warn', 'sandbox.tunnel-failed', {...logError(error)})
          cancel()
        })
        session.once('close', () => {
          stop.signal.removeEventListener('abort', cancel)
          if (this.#tunnel === tunnel) this.#tunnel = undefined
        })
        socket.resume()
        try {await once(session, 'remoteSettings', {signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30000)])}); return {session, closed}}
        catch (error) {session.destroy(); await closed; throw error}
      })()}
      this.#tunnel = tunnel
      void tunnel.opened.catch(() => {if (this.#tunnel === tunnel) this.#tunnel = undefined})
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    const {session} = await waitForAcquisition(this.#tunnel.opened, bounded)
    if (bridge.failed || this.#bridge !== bridge) throw new Refusal('Original sandbox connection is unavailable')
    const stream = session.request({':method': 'CONNECT', ':authority': typeof port === 'number' ? '127.0.0.1:' + port : port}, {endStream: false, signal})
    stream.on('error', () => stream.destroy())
    try {
      const [headers] = await once(stream, 'response', {signal: bounded})
      if (headers[':status'] !== 200) throw new Refusal('Sandbox port connection was refused')
      return stream
    } catch (error) {stream.destroy(); throw error}
  }
  async #closeTunnel(): Promise<void> {
    const tunnel = this.#tunnel
    if (!tunnel) return
    this.#tunnel = undefined
    tunnel.stop.abort()
    const use = await tunnel.opened.catch(() => undefined)
    if (use) {use.session.destroy(); await use.closed}
  }
  // A new host callback acquires this Computer when necessary. Its original
  // worker owns the listener; losing it ends the use without reconnect/replay.
  async reversePort(port: number, signal: AbortSignal): Promise<ForwardedPort> {
    signal.throwIfAborted()
    if (typeof port === 'number' && (!Number.isSafeInteger(port) || port < 1 || port > 65535)) throw new Refusal('Invalid sandbox port')
    const bridge = this.#bridge ?? await this.bridge(signal)
    signal.throwIfAborted()
    if (this.closed || bridge.failed) throw new Refusal('Original sandbox connection is unavailable')
    const stop = new AbortController(), connections = new Set<Duplex>(), transfers = new Set<Promise<void>>()
    const ready = Promise.withResolvers<number>()
    let pairing: number | undefined, observing: Promise<void>
    const cancel = () => {stop.abort(); for (const socket of connections) socket.destroy()}
    const forward: Forward = {connections, close: async () => {cancel(); await observing; await Promise.all(transfers)}}
    this.#forwards.add(forward)
    signal.addEventListener('abort', cancel, {once: true})
    observing = (async () => {
      for await (const value of bridge.stream({action: 'reverse-port'}, stop.signal)) {
        if (!isObject(value)) throw new Error('Invalid reverse port observation')
        if (pairing === undefined) {
          if (!Number.isSafeInteger(value.port) || Number(value.port) < 1 || Number(value.port) > 65535
            || !Number.isSafeInteger(value.pairing) || Number(value.pairing) < 1 || Number(value.pairing) > 65535)
            throw new Error('Invalid reverse port observation')
          pairing = Number(value.pairing); ready.resolve(Number(value.port)); continue
        }
        if (typeof value.token !== 'string' || !/^[0-9a-f-]{36}$/.test(value.token)) throw new Error('Invalid reverse port token')
        const token = value.token, remotePort = pairing, started = this.#log.time()
        const transfer = (async () => {
          const remote = await this.#stream(remotePort, bridge, stop.signal)
          if (stop.signal.aborted || bridge.failed) {remote.destroy(); return}
          const local = connect({host: '127.0.0.1', port, allowHalfOpen: true})
          connections.add(remote); connections.add(local)
          const timer = setTimeout(() => local.destroy(), 30000)
          local.once('connect', () => clearTimeout(timer))
          try {
            const streams = [finished(local, {cleanup: true}), finished(remote, {cleanup: true})]
            remote.write(token + '\n')
            remote.pipe(local); local.pipe(remote)
            await Promise.all(streams)
          } finally {clearTimeout(timer); remote.destroy(); local.destroy(); connections.delete(remote); connections.delete(local)}
        })().catch(error => {
          if (!stop.signal.aborted) this.#log.emit('warn', 'sandbox.port-failed', {mode: 'reverse',
            ...logError(error), durationMs: this.#log.elapsed(started)})
        }).finally(() => transfers.delete(transfer))
        transfers.add(transfer)
      }
    })().catch(error => {
      if (!stop.signal.aborted) this.#log.emit('warn', 'sandbox.port-failed', {mode: 'reverse', phase: 'observation', ...logError(error)})
      ready.reject(error)
    }).finally(() => {
      ready.reject(new Error('Original sandbox connection is unavailable'))
      cancel(); signal.removeEventListener('abort', cancel); this.#forwards.delete(forward)
    })
    try {
      const remotePort = await ready.promise
      signal.throwIfAborted()
      if (stop.signal.aborted || bridge.failed) throw new Refusal('Original sandbox connection is unavailable')
      return {port: remotePort, done: observing, close: forward.close}
    }
    catch (error) {await forward.close(); throw error}
  }
  async #forward(port: number | string, bridge: HostBridge, signal: AbortSignal): Promise<ForwardedPort> {
    signal.throwIfAborted()
    if (typeof port === 'number' && (!Number.isSafeInteger(port) || port < 1 || port > 65535)) throw new Refusal('Invalid sandbox port')
    if (this.closed || bridge.failed) throw new Refusal('Original sandbox connection is unavailable')
    const stop = new AbortController(), connections = new Set<Duplex>(), transfers = new Set<Promise<void>>()
    const server = createServer({allowHalfOpen: true}, local => {
      if (stop.signal.aborted || bridge.failed) {local.destroy(); return}
      const lifetime = new AbortController()
      connections.add(local)
      local.once('close', () => {connections.delete(local); lifetime.abort()})
      local.on('error', () => local.destroy())
      const transfer = this.#stream(port, bridge, AbortSignal.any([stop.signal, lifetime.signal])).then(async remote => {
        if (local.destroyed || stop.signal.aborted || bridge.failed) {remote.destroy(); return}
        try {
          // Each socket has one completion owner for both directions. Native
          // pipes retain backpressure and half-close until the peer finishes.
          const streams = [finished(local, {cleanup: true}), finished(remote, {cleanup: true})]
          local.pipe(remote); remote.pipe(local)
          await Promise.all(streams)
        } finally {remote.destroy(); local.destroy()}
      }).catch(() => {local.destroy()}).finally(() => transfers.delete(transfer))
      transfers.add(transfer)
    })
    const opened = new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve)})
    let closing: Promise<void> | undefined
    const cancel = () => {void forward.close()}
    const forward: Forward = {connections, close: () => closing ??= (async () => {
      signal.removeEventListener('abort', cancel)
      stop.abort()
      await opened.catch(() => {})
      for (const socket of connections) socket.destroy()
      await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), ...transfers])
      this.#forwards.delete(forward)
    })()}
    this.#forwards.add(forward)
    signal.addEventListener('abort', cancel, {once: true})
    server.on('error', cancel)
    try {
      await opened
      signal.throwIfAborted()
      if (this.closed || bridge.failed || closing) throw new Refusal('Original sandbox connection is unavailable')
      return {port: (server.address() as {port: number}).port, close: forward.close}
    } catch (error) {await forward.close(); throw error}
  }
  /** A DevTools endpoint on this host's loopback for the browser running in
   * the sandbox. Each connection to it is a tunnel to the browser's port; the
   * browser and its profile stay in the sandbox and its home. */
  async browser(scope?: string): Promise<string> {
    const previous = this.#browsers.get(scope), held = await previous?.catch(() => undefined)
    if (this.closed) throw new Refusal('Browser is closed')
    // Another caller may have admitted an opening while this observation was
    // pending. Join it; never replace the only handle to an owned listener.
    if (this.#browsers.get(scope) !== previous) return this.browser(scope)
    if (held && !held.bridge.failed) return held.endpoint
    const pending = (async () => {
      if (held) await held.forward.close()
      const {bridge, value} = await this.request<{endpoint: string}>({action: 'browser', ...scope === undefined ? {} : {scope}}, AbortSignal.timeout(60000), 60000)
      const inside = new URL(value.endpoint), port = Number(inside.port)
      if (inside.protocol !== 'ws:' || inside.hostname !== '127.0.0.1' || !Number.isSafeInteger(port) || !inside.pathname.startsWith('/devtools/browser/'))
        throw new Error('Sandbox browser published an unexpected endpoint')
      const forward = await this.#forward(port, bridge, new AbortController().signal)
      return {bridge, forward, endpoint: `ws://127.0.0.1:${forward.port}${inside.pathname}`}
    })()
    this.#browsers.set(scope, pending)
    return (await pending).endpoint
  }
  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      clearTimeout(this.#idle)
      await this.#resting
      await this.#connecting?.catch(() => {})
      await Promise.allSettled(this.#browsers.values())
      await Promise.all([...this.#forwards].map(forward => forward.close()))
      await this.#closeTunnel()
      await this.#bridge?.close()
    })
  }
}
