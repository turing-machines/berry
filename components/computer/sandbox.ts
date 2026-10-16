import {HostError} from '../../adapters/discovery/bridge.ts'
import {SandboxConnection, type SandboxEndpoint} from '../../adapters/sandbox/connection.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {Launch, ProcessHandle} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {HostProcess} from './host-process.ts'
import {OwnerUnavailable} from './owner.ts'
import {ProcessAbsent} from './contract.ts'
import {SandboxUncertain} from '../sandbox/contract.ts'

function rebuilt(error: unknown): unknown {
  if (!(error instanceof HostError)) return error
  return error.kind === 'refusal' ? new Refusal(error.message) : error.kind === 'owner-unavailable' ? new OwnerUnavailable(error.message)
    : error.kind === 'process-absent' ? new ProcessAbsent(error.message)
    : error.kind === 'sandbox-uncertain' ? new SandboxUncertain(error.message) : error
}

// Process execution for a hosted machine. Every program runs in the machine's
// own sandbox, which the host starts on first use and ends with the machine's
// connections; this process never launches tenant code. Credentials are
// resolved by the caller and only their values cross to the sandbox.
export class RemoteSandbox {
  readonly description = 'Execution uses this machine\'s isolated Linux sandbox. Only the workspace and home directories persist; the sandbox stops while the machine sleeps, ending its processes.'
  readonly #connection: SandboxConnection
  constructor(component: string, endpoint: SandboxEndpoint, workspace: string, idleMs?: number) {
    this.#connection = new SandboxConnection(component, endpoint, workspace, idleMs)
  }
  get version(): string {return this.#connection.version}
  async #request<T>(value: Json, signal: AbortSignal, milliseconds?: number) {
    try {return await this.#connection.request<T>(value, signal, milliseconds)}
    catch (error) {throw rebuilt(error)}
  }
  async #open(id: string, request: Json, signal: AbortSignal, emit?: Parameters<HostProcess['watch']>[0]): Promise<ProcessHandle> {
    const {bridge, value} = await this.#request<{context: {cwd: string; deadline: number | null} | null}>(request, signal)
    // A finite command's output lives only with its connection; a durable
    // owner's journal lets a later read attach again.
    const durable = id.startsWith('finite:') ? undefined : (signal: AbortSignal) => this.#connection.bridge(signal)
    const handle = new HostProcess(bridge, id, value.context ?? undefined, durable)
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
  close(): Promise<void> {return this.#connection.close()}
}
