import {SandboxConnection, type SandboxEndpoint} from '../sandbox/connection.ts'
import type {ForwardedPort} from './forwarded-port.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {ProcessContext, Environment, Launch, OwnedLaunch, ProcessFragment} from '../process/contract.ts'
import {HostProcess, hostProcessError} from './host-process.ts'
import type {Logger} from '../../utils/log.ts'

// The caller resolves credentials before sending a command to the selected
// execution. The sandbox runs the program and owns its process handles.
export class RemoteSandbox {
  readonly description = 'Commands run in the selected Linux sandbox. Stopping it ends its processes. Files in the mounted workspace and home directories persist.'
  readonly #connection: SandboxConnection
  constructor(pkg: string, endpoint: SandboxEndpoint, workspace: string, idleMs?: number, log?: Logger) {
    this.#connection = new SandboxConnection(pkg, endpoint, workspace, idleMs, log)
  }
  get version(): string {return this.#connection.version}
  // Acquisition configures this exact remote process scope. A supervisor can
  // distinguish failure here from a missing acknowledgement after dispatch.
  async connect(signal: AbortSignal): Promise<void> {await this.#connection.bridge(signal)}
  forwardApplication(id: string, signal: AbortSignal) {return this.#connection.forwardApplication(id, signal)}
  forwardPort(port: number, signal: AbortSignal): Promise<ForwardedPort> {return this.#connection.forwardPort(port, signal)}
  reversePort(port: number, signal: AbortSignal): Promise<ForwardedPort> {return this.#connection.reversePort(port, signal)}
  async #request<T>(value: Value, signal: AbortSignal, milliseconds?: number) {
    try {return await this.#connection.request<T>(value, signal, milliseconds)}
    catch (error) {throw hostProcessError(error)}
  }
  async #open(id: string, request: {action: 'start' | 'own' | 'attach'; [field: string]: Value}, signal: AbortSignal, emit?: (fragment: ProcessFragment) => Promise<void>): Promise<HostProcess> {
    const {bridge, value} = await this.#request<{context: ProcessContext | null}>(request, signal)
    // A finite command's output lives only with its connection; a durable
    // owner's journal lets a later read attach again.
    const durable = request.action === 'start' ? undefined : (signal: AbortSignal) => this.#connection.bridge(signal)
    return new HostProcess(bridge, id, value.context ?? undefined, durable, emit)
  }
  start(launch: Launch, environment: Environment, redactions: readonly string[], emit?: (fragment: ProcessFragment) => Promise<void>, signal = AbortSignal.timeout(35000)): Promise<HostProcess> {
    const id = crypto.randomUUID()
    return this.#open(id, {action: 'start', call: id, launch, environment, redactions}, signal, emit)
  }
  own(id: string, launch: OwnedLaunch, environment: Environment, redactions: readonly string[], signal = AbortSignal.timeout(35000), cleanup?: string): Promise<HostProcess> {
    return this.#open(id, {action: 'own', call: id, launch, environment, redactions, ...(cleanup ? {cleanup} : {})}, signal)
  }
  attach(id: string): Promise<HostProcess> {return this.#open(id, {action: 'attach', call: id}, AbortSignal.timeout(35000))}
  async inspect<T>(id: string): Promise<T | undefined> {
    return (await this.#request<T | null>({action: 'inspect', call: id}, AbortSignal.timeout(35000))).value ?? undefined
  }
  async termination<T>(id: string): Promise<T | undefined> {
    return (await this.#request<T | null>({action: 'termination', call: id}, AbortSignal.timeout(35000))).value ?? undefined
  }
  close(): Promise<void> {return this.#connection.close()}
}
