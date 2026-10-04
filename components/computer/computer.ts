import {realpathSync} from 'node:fs'
import {delimiter, join} from 'node:path'
import type {Clock} from '../../machine/control/clock.ts'
import {address} from '../../machine/memory/value.ts'
import {Process} from './process.ts'
import type {Launch, ProcessHandle} from './contract.ts'
import {Pty} from './pty.ts'
import {SecretVault, validateEnvironment, type Environment} from '../../adapters/secrets/vault.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {DockerSandbox} from '../sandbox/component.ts'
import {ProcessOwners} from './owner.ts'

// The name a launched command uses for this host's Node executable. `node` is
// that name whenever the configured PATH resolves it to this very executable,
// which the desktop host arranges; otherwise only the absolute path is true.
// A model that had to copy a 150-character path with a content hash into
// every command once dropped ten of its characters.
function runtimeName(environment: Readonly<Record<string, string>>): string {
  const path = Object.entries(environment).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  const real = (file: string) => { try { return realpathSync(file) } catch { return undefined } }
  const own = real(process.execPath)
  for (const directory of path.split(delimiter)) {
    const found = directory ? real(join(directory, process.platform === 'win32' ? 'node.exe' : 'node')) : undefined
    if (found !== undefined) return own !== undefined && (process.platform === 'win32' ? found.toLowerCase() === own.toLowerCase() : found === own) ? 'node' : process.execPath
  }
  return process.execPath
}

// One host launch boundary shared by finite commands and owned services.
// Resource custody is configured by the host, never inferred from a caller ID.
export class Computer {
  readonly version: string
  readonly #environment: Readonly<Record<string, string>>
  readonly #clock: Clock
  readonly #secrets: SecretVault | undefined
  readonly #sandbox: DockerSandbox | undefined
  readonly #owners: ProcessOwners | undefined
  readonly #owned = new Map<string, Promise<ProcessHandle>>()
  readonly #reservations = new Map<string, () => void>()
  readonly #runtime: string
  constructor(environment: Readonly<Record<string, string>>, clock: Clock, secrets?: SecretVault, sandbox?: DockerSandbox, directory?: string) {
    this.#environment = Object.freeze({...environment})
    this.#clock = clock
    this.#secrets = secrets
    this.#sandbox = sandbox
    this.#runtime = sandbox ? 'node' : runtimeName(environment)
    this.version = address({implementation: 'computer-v2', environment, secrets: secrets?.version ?? null, sandbox: sandbox?.version ?? null})
    if (directory) this.#owners = new ProcessOwners(directory, {version: this.version, environment,
      ...(secrets ? {secrets: secrets.directory} : {}), ...(sandbox ? {sandbox: sandbox.ownerConfiguration} : {})}, clock)
  }
  get platform() {return this.#sandbox ? 'linux' : process.platform}
  get runtime() {return this.#runtime}
  get sandboxed() {return this.#sandbox !== undefined}
  get durable() {return this.#owners !== undefined}
  get description() {return this.#sandbox?.description ?? 'Execution uses the host account and is not an OS sandbox.'}
  async own(id: string, launch: Launch, added: Environment = [], signal?: AbortSignal, cleanup?: string): Promise<ProcessHandle> {
    if (!this.#owners) return this.start(launch, added, undefined, signal)
    return this.#hold(id, () => this.#owners!.start(id, launch, added, signal, cleanup))
  }
  async attach(id: string): Promise<ProcessHandle> {
    if (!this.#owners) throw new Error('Durable process ownership is not configured')
    return this.#hold(id, () => this.#owners!.attach(id))
  }
  async inspect(id: string) {
    if (!this.#owners) return undefined
    return this.#owners.inspect(id)
  }
  #hold(id: string, operation: () => Promise<ProcessHandle>): Promise<ProcessHandle> {
    const held = this.#owned.get(id)
    if (held) return held
    const key = address(id).slice(7)
    const pending = (async () => {
      await this.#capacity(key)
      if (this.#sandbox && !this.#reservations.has(key)) this.#reservations.set(key, this.#sandbox.reserve())
      return operation()
    })().then(handle => {
      void handle.done.then(() => {this.#reservations.get(key)?.(); this.#reservations.delete(key); this.#owned.delete(id)}, () => {this.#owned.delete(id)})
      return handle
    }, error => {this.#owned.delete(id); throw error})
    this.#owned.set(id, pending)
    return pending
  }
  async #capacity(adopting?: string) {
    if (!this.#sandbox || !this.#owners) return
    const active = await this.#owners.active()
    this.#sandbox.inherit([...active.keys()].filter(key => key !== adopting && !this.#reservations.has(key)).length)
  }
  async start(launch: Launch, added: Environment = [], emit?: ConstructorParameters<typeof Process>[3], signal?: AbortSignal): Promise<ProcessHandle> {
    signal?.throwIfAborted()
    await this.#capacity()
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
    try {
      signal?.throwIfAborted()
      return launch.terminal ? new Pty(prepared?.launch ?? launch, prepared?.environment ?? environment, this.#clock, filter, prepared?.close)
        : new Process(prepared?.launch ?? launch, prepared?.environment ?? environment, this.#clock, emit, filter, prepared?.close)
    }
    catch (error) {await prepared?.close(); throw error}
  }
}
