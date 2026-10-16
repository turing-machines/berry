import {connect, createServer, type Server, type Socket} from 'node:net'
import {isAbsolute} from 'node:path'
import {HostBridge, HostError} from '../../adapters/discovery/bridge.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import type {Launch, ProcessHandle} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {HostProcess} from './host-process.ts'
import {OwnerUnavailable} from './owner.ts'
import {SandboxUncertain} from '../sandbox/contract.ts'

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
        // Anything after the line is already worker protocol.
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

function rebuilt(error: unknown): unknown {
  if (!(error instanceof HostError)) return error
  return error.kind === 'refusal' ? new Refusal(error.message) : error.kind === 'owner-unavailable' ? new OwnerUnavailable(error.message)
    : error.kind === 'sandbox-uncertain' ? new SandboxUncertain(error.message) : error
}

// Process execution for a hosted machine. Every program runs in the machine's
// own sandbox, which the host starts on first use and ends with this
// connection; this process never launches tenant code. Credentials are
// resolved by the caller and only their values cross to the sandbox.
export class RemoteSandbox {
  readonly version: string
  readonly description = 'Execution uses this machine\'s isolated Linux sandbox. Only the workspace and home directories persist; the sandbox stops while the machine sleeps, ending its processes.'
  readonly #component: string
  readonly #endpoint: SandboxEndpoint
  readonly #workspace: string
  #bridge: HostBridge | undefined
  #connecting: Promise<HostBridge> | undefined
  #browser: Promise<Readonly<{bridge: HostBridge; server: Server; connections: Set<Socket>; endpoint: string}>> | undefined
  #closed = false
  constructor(component: string, endpoint: SandboxEndpoint, workspace: string) {
    this.#component = component; this.#endpoint = sandboxEndpoint(endpoint); this.#workspace = workspace
    this.version = address({implementation: sandboxContract, component, scope: this.#endpoint.scope, workspace})
  }
  async #connected(signal: AbortSignal): Promise<HostBridge> {
    if (this.#closed) throw new Refusal('Computer resource is closed; no process was launched')
    if (this.#bridge && !this.#bridge.failed) return this.#bridge
    // Acquisition is shared by concurrent callers, so it has its own bound;
    // a caller that gives up does not cancel the sandbox another one awaits.
    const connecting = this.#connecting ??= (async () => {
      const bounded = AbortSignal.timeout(60000), bridge = new HostBridge(await handshake(this.#endpoint, bounded))
      try {
        await bridge.request({action: 'configure', component: this.#component, workspace: this.#workspace,
          scope: address({component: this.#component, workspace: this.#workspace}).slice(7)}, bounded, 30000)
        if (this.#closed) throw new Refusal('Computer resource is closed; no process was launched')
      } catch (error) {await bridge.close().catch(() => {}); throw rebuilt(error)}
      return this.#bridge = bridge
    })().finally(() => {this.#connecting = undefined})
    const bridge = await connecting
    signal.throwIfAborted()
    return bridge
  }
  async #request<T>(value: Json, signal: AbortSignal, milliseconds = 35000): Promise<{bridge: HostBridge; value: T}> {
    const bridge = await this.#connected(signal)
    try {return {bridge, value: await bridge.request<T>(value, signal, milliseconds)}}
    catch (error) {throw rebuilt(error)}
  }
  async #open(id: string, request: Json, signal: AbortSignal, emit?: Parameters<HostProcess['watch']>[0]): Promise<ProcessHandle> {
    const {bridge, value} = await this.#request<{context: {cwd: string; deadline: number | null} | null}>(request, signal)
    const handle = new HostProcess(bridge, id, value.context ?? undefined)
    handle.watch(emit)
    return handle
  }
  start(launch: Launch, environment: Environment, redactions: readonly string[], emit: Parameters<HostProcess['watch']>[0], signal = AbortSignal.timeout(35000)): Promise<ProcessHandle> {
    const id = 'finite:' + crypto.randomUUID()
    return this.#open(id, {action: 'start', call: id, launch, environment, redactions} as unknown as Json, signal, emit)
  }
  own(id: string, launch: Launch, environment: Environment, redactions: readonly string[], signal = AbortSignal.timeout(35000)): Promise<ProcessHandle> {
    return this.#open(id, {action: 'own', call: id, launch, environment, redactions} as unknown as Json, signal)
  }
  attach(id: string): Promise<ProcessHandle> {return this.#open(id, {action: 'attach', call: id}, AbortSignal.timeout(35000))}
  async inspect<T>(id: string): Promise<T | undefined> {
    return (await this.#request<T | null>({action: 'inspect', call: id}, AbortSignal.timeout(35000))).value ?? undefined
  }
  async termination<T>(id: string): Promise<T | undefined> {
    return (await this.#request<T | null>({action: 'termination', call: id}, AbortSignal.timeout(35000))).value ?? undefined
  }
  /** A DevTools endpoint on this host's loopback for the browser running in
   * the sandbox. Each connection to it is a tunnel to the browser's port; the
   * browser and its profile stay in the sandbox and its home. */
  async browser(): Promise<string> {
    const held = await this.#browser?.catch(() => undefined)
    if (held && !held.bridge.failed) return held.endpoint
    if (held) RemoteSandbox.#release(held)
    this.#browser = (async () => {
      const {bridge, value} = await this.#request<{endpoint: string}>({action: 'browser'}, AbortSignal.timeout(60000), 60000)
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
    await this.#connecting?.catch(() => {})
    const browser = await this.#browser?.catch(() => undefined)
    if (browser) await RemoteSandbox.#release(browser)
    await this.#bridge?.close()
  }
  static #release(browser: Readonly<{server: Server; connections: Set<Socket>}>): Promise<void> {
    const closed = new Promise<void>(resolve => browser.server.close(() => resolve()))
    for (const connection of browser.connections) connection.destroy()
    return closed
  }
}
