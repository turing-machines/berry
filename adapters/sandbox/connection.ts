import {connect, createServer, type Server, type Socket} from 'node:net'
import {isAbsolute} from 'node:path'
import {HostBridge} from '../discovery/bridge.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {Refusal} from '../workspace/workspace.ts'
import {isObject, hasKeys} from '../../utils/object.ts'

/** Where a hosted machine's sandbox is reached: the host's private socket and
 * the machine storage scope the host isolates. Plain data, so it crosses the
 * pool's process boundary like every other activation setting. */
export type SandboxEndpoint = Readonly<{socket: string; scope: string}>
export const sandboxContract = 'berry-sandbox-v1'

export function sandboxEndpoint(value: unknown): SandboxEndpoint {
  if (!isObject(value) || !hasKeys(value, ['socket', 'scope']) || typeof value.socket !== 'string' || !isAbsolute(value.socket)
    || typeof value.scope !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.scope))
    throw new Error('A sandbox endpoint requires an absolute socket path and a storage scope UUID')
  return immutable({socket: value.socket, scope: value.scope})
}

// One line each way, then the stream belongs to a process in the sandbox: its
// Computer worker, or a tunnel to one port in the sandbox's own network. The
// host refuses before any byte of either is exchanged.
async function handshake(endpoint: SandboxEndpoint, signal: AbortSignal, port?: number): Promise<Socket> {
  const socket = connect(endpoint.socket), cancel = () => socket.destroy(new Error('Sandbox acquisition exceeded its bound'))
  signal.addEventListener('abort', cancel, {once: true})
  try {
    await new Promise<void>((resolve, reject) => {socket.once('connect', resolve); socket.once('error', reject)})
    socket.write(JSON.stringify({contract: sandboxContract, scope: endpoint.scope, ...(port === undefined ? {} : {port})}) + '\n')
    const line = await new Promise<string>((resolve, reject) => {
      let buffer = Buffer.alloc(0)
      const abort = () => reject(new Error('Sandbox acquisition was cancelled'))
      const data = (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk])
        const end = buffer.indexOf(10)
        if (end < 0) {if (buffer.length > 4096) reject(new Error('Sandbox host response exceeds its bound')); return}
        socket.off('data', data); socket.off('end', ended); signal.removeEventListener('abort', abort)
        // Anything after the line is already the process's own protocol.
        if (end + 1 < buffer.length) socket.unshift(buffer.subarray(end + 1))
        resolve(buffer.subarray(0, end).toString('utf8'))
      }
      const ended = () => reject(new Error('Sandbox host closed the connection'))
      socket.on('data', data); socket.once('end', ended); socket.once('error', reject)
      signal.addEventListener('abort', abort, {once: true})
    })
    const response: unknown = JSON.parse(line)
    if (!isObject(response) || response.contract !== sandboxContract) throw new Error('Unsupported sandbox host response')
    if (typeof response.error === 'string') throw new Refusal(response.error)
    if (response.ready !== true) throw new Error('Sandbox host did not admit this machine')
    socket.removeAllListeners('error')
    return socket
  } catch (error) {socket.destroy(); throw error}
  finally {signal.removeEventListener('abort', cancel)}
}

type Browser = Readonly<{bridge: HostBridge; server: Server; connections: Set<Socket>; endpoint: string}>

// One component's connection to its machine's sandbox: a Computer worker
// there, reached on first use and again after a lost or idle connection. The
// host starts the sandbox for the machine's first connection and ends it a
// short grace after the last, so an idle machine holds no sandbox even while
// it stays awake for its next turn.
export class SandboxConnection {
  readonly version: string
  readonly #component: string
  readonly #endpoint: SandboxEndpoint
  readonly #workspace: string
  readonly #idleMs: number
  #bridge: HostBridge | undefined
  #connecting: Promise<HostBridge> | undefined
  #browser: Promise<Browser> | undefined
  #idle: ReturnType<typeof setTimeout> | undefined
  #closed = false
  constructor(component: string, endpoint: SandboxEndpoint, workspace: string, idleMs = 120_000) {
    this.#component = component; this.#endpoint = sandboxEndpoint(endpoint); this.#workspace = workspace; this.#idleMs = idleMs
    this.version = address({implementation: sandboxContract, component, scope: this.#endpoint.scope, workspace})
  }
  // A connection with no request in flight, including no process's wait for
  // its end, and no browser in use for the idle period is released; its next
  // use reconnects. A running process always keeps a wait in flight.
  #touch(): void {
    clearTimeout(this.#idle)
    this.#idle = setTimeout(() => {void this.#rest()}, this.#idleMs)
    this.#idle.unref()
  }
  async #rest(): Promise<void> {
    const bridge = this.#bridge, browser = await this.#browser?.catch(() => undefined)
    if (!bridge || this.#closed || bridge.pending || browser?.connections.size) {if (bridge && !bridge.failed && !this.#closed) this.#touch(); return}
    this.#bridge = undefined; this.#browser = undefined
    if (browser) await SandboxConnection.#release(browser)
    await bridge.close().catch(() => {})
  }
  get closed(): boolean {return this.#closed}
  async bridge(signal: AbortSignal): Promise<HostBridge> {
    if (this.#closed) throw new Refusal('This sandbox connection is closed; nothing was started')
    if (this.#bridge && !this.#bridge.failed) return this.#bridge
    // Acquisition is shared by concurrent callers, so it has its own bound;
    // a caller that gives up does not cancel the sandbox another one awaits.
    const connecting = this.#connecting ??= (async () => {
      const bounded = AbortSignal.timeout(60000), bridge = new HostBridge(await handshake(this.#endpoint, bounded))
      try {
        await bridge.request({action: 'configure', component: this.#component, workspace: this.#workspace,
          scope: address({component: this.#component, workspace: this.#workspace}).slice(7)}, bounded, 30000)
        if (this.#closed) throw new Refusal('This sandbox connection is closed; nothing was started')
      } catch (error) {await bridge.close().catch(() => {}); throw error}
      return this.#bridge = bridge
    })().finally(() => {this.#connecting = undefined})
    const bridge = await connecting
    signal.throwIfAborted()
    return bridge
  }
  async request<T>(value: Json, signal: AbortSignal, milliseconds = 35000): Promise<{bridge: HostBridge; value: T}> {
    const bridge = await this.bridge(signal)
    this.#touch()
    try {return {bridge, value: await bridge.request<T>(value, signal, milliseconds)}}
    finally {if (!this.#closed) this.#touch()}
  }
  /** A DevTools endpoint on this host's loopback for the browser running in
   * the sandbox. Each connection to it is a tunnel to the browser's port; the
   * browser and its profile stay in the sandbox and its home. */
  async browser(): Promise<string> {
    const held = await this.#browser?.catch(() => undefined)
    if (held && !held.bridge.failed) return held.endpoint
    if (held) void SandboxConnection.#release(held)
    this.#browser = (async () => {
      const {bridge, value} = await this.request<{endpoint: string}>({action: 'browser'}, AbortSignal.timeout(60000), 60000)
      const inside = new URL(value.endpoint), port = Number(inside.port)
      if (inside.protocol !== 'ws:' || inside.hostname !== '127.0.0.1' || !Number.isSafeInteger(port) || !inside.pathname.startsWith('/devtools/browser/'))
        throw new Error('Sandbox browser published an unexpected endpoint')
      const connections = new Set<Socket>(), server = createServer(local => {
        connections.add(local); local.once('close', () => connections.delete(local))
        void handshake(this.#endpoint, AbortSignal.timeout(30000), port).then(remote => {
          local.pipe(remote); remote.pipe(local)
          local.once('close', () => remote.destroy()); remote.once('close', () => local.destroy())
          local.on('error', () => remote.destroy()); remote.on('error', () => local.destroy())
        }, () => local.destroy())
      })
      await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve)})
      if (this.#closed) {server.close(); throw new Refusal('Browser is closed')}
      return {bridge, server, connections, endpoint: `ws://127.0.0.1:${(server.address() as {port: number}).port}${inside.pathname}`}
    })()
    return (await this.#browser).endpoint
  }
  async close(): Promise<void> {
    this.#closed = true
    clearTimeout(this.#idle)
    await this.#connecting?.catch(() => {})
    const browser = await this.#browser?.catch(() => undefined)
    if (browser) await SandboxConnection.#release(browser)
    await this.#bridge?.close()
  }
  static #release(browser: Browser): Promise<void> {
    const closed = new Promise<void>(resolve => browser.server.close(() => resolve()))
    for (const connection of browser.connections) connection.destroy()
    return closed
  }
}
