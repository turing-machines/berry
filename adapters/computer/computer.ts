import type {Clock} from '../../machine/control/clock.ts'
import {address} from '../../machine/memory/value.ts'
import {Process, type Launch} from './process.ts'
import {SecretVault, validateEnvironment, type Environment} from '../secrets/vault.ts'
import {Refusal} from '../workspace/workspace.ts'
import {DockerSandbox} from './sandbox.ts'

// One host launch boundary shared by finite commands and owned services.
// Resource custody is configured by the host, never inferred from a caller ID.
export class Computer {
  readonly version: string
  readonly #environment: Readonly<Record<string, string>>
  readonly #clock: Clock
  readonly #secrets: SecretVault | undefined
  readonly #sandbox: DockerSandbox | undefined
  constructor(environment: Readonly<Record<string, string>>, clock: Clock, secrets?: SecretVault, sandbox?: DockerSandbox) {
    this.#environment = Object.freeze({...environment})
    this.#clock = clock
    this.#secrets = secrets
    this.#sandbox = sandbox
    this.version = address({implementation: 'computer-v1', environment, secrets: secrets?.version ?? null, sandbox: sandbox?.version ?? null})
  }
  get platform() {return this.#sandbox ? 'linux' : process.platform}
  get runtime() {return this.#sandbox ? 'node' : process.execPath}
  get sandboxed() {return this.#sandbox !== undefined}
  get description() {return this.#sandbox?.description ?? 'Execution uses the host account and is not an OS sandbox.'}
  async start(launch: Launch, added: Environment = [], emit?: ConstructorParameters<typeof Process>[3], signal?: AbortSignal): Promise<Process> {
    signal?.throwIfAborted()
    let environment = this.#sandbox ? {} : {...this.#environment}
    let filter: (() => {write(text: string): string; end(): string}) | undefined
    try {
      validateEnvironment(added)
      if (this.#secrets) {
        const resolved = await this.#secrets.environment(environment, added)
        environment = resolved.environment
        filter = () => resolved.guard.stream()
      } else for (const {name, value, secret} of added) {
        if (secret !== undefined) throw new Error('Secret custody is unavailable')
        environment[name] = value!
      }
    } catch (error) {throw new Refusal(error instanceof Error ? error.message : 'Environment resolution refused')}
    signal?.throwIfAborted()
    const prepared = await this.#sandbox?.prepare(launch, environment)
    try {signal?.throwIfAborted(); return new Process(prepared?.launch ?? launch, prepared?.environment ?? environment, this.#clock, emit, filter, prepared?.close)}
    catch (error) {await prepared?.close(); throw error}
  }
}
