import type {Environment} from '../../machine/secrets.ts'
import {mkdtemp, writeFile, rm, realpath} from 'node:fs/promises'
import {join, isAbsolute} from 'node:path'
import {tmpdir} from 'node:os'
import {DockerClient, DockerFailure} from '../../adapters/docker/client.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {resolveEnvironment, validateEnvironment} from '../../adapters/secrets/environment.ts'
import type {ComponentState} from '../contracts.ts'
import type {ServiceDriver, ServiceHandle, Service} from '../../machine/services.ts'
import {ServiceUncertain} from '../../machine/services.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {Resource, type ResourceInterface} from '../../machine/resource.ts'

type Configuration = Readonly<{image: string; command?: readonly string[]; environment?: Environment;
  ports?: readonly Readonly<{host: number; container: number}>[];
  mounts?: readonly Readonly<{source: string; target: string; readOnly: boolean}>[];
  memoryMB?: number; cpus?: number; gpus?: 'all'}>
type Receipt = Readonly<{configuration: string; endpoint: string; container: string | null; closed: boolean}>
type Observation = Readonly<{id: string; image: string; state: string; running: boolean; exitCode: number; oomKilled: boolean; service: string; configuration: string}>
const image = /^(?:sha256:|[^\s@]+@sha256:)[a-f0-9]{64}$/
const port = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= 65535
const interfaces = Object.freeze([Object.freeze({name: 'berry.service-driver', version: 1})])

function configuration(value: Json): Configuration {
  if (!isObject(value) || !hasKeys(value, ['image', ...['command', 'environment', 'ports', 'mounts', 'memoryMB', 'cpus', 'gpus'].filter(key => key in value)])
    || typeof value.image !== 'string' || !image.test(value.image)) throw new Error('Container requires an immutable image ID or repository@sha256 digest')
  if (value.command !== undefined && (!Array.isArray(value.command) || !value.command.length || value.command.length > 128 || value.command.some(arg => typeof arg !== 'string' || arg.includes('\0')))) throw new Error('Invalid container command')
  if (value.ports !== undefined && (!Array.isArray(value.ports) || value.ports.length > 16
    || value.ports.some(item => !isObject(item) || !hasKeys(item, ['host', 'container']) || !port(item.host) || !port(item.container)))) throw new Error('Invalid container ports')
  if (value.mounts !== undefined && (!Array.isArray(value.mounts) || value.mounts.length > 16
    || value.mounts.some(item => !isObject(item) || !hasKeys(item, ['source', 'target', 'readOnly']) || typeof item.source !== 'string' || !isAbsolute(item.source)
      || typeof item.target !== 'string' || !item.target.startsWith('/') || /[,\r\n\0]/.test(item.source + item.target) || typeof item.readOnly !== 'boolean'))) throw new Error('Container mounts require explicit absolute paths and readOnly')
  if (value.memoryMB !== undefined && (!Number.isSafeInteger(value.memoryMB) || Number(value.memoryMB) < 32 || Number(value.memoryMB) > 65536)
    || value.cpus !== undefined && (typeof value.cpus !== 'number' || !Number.isFinite(value.cpus) || value.cpus < 0.1 || value.cpus > 8)
    || value.gpus !== undefined && value.gpus !== 'all') throw new Error('Invalid container resource limits')
  validateEnvironment(value.environment as Environment | undefined ?? [])
  return immutable(value) as Configuration
}

// This resource is configured runtime access, not a created container. The Docker
// configuration identity does not attest the daemon incarnation. Services owns
// intent and handle cleanup; exact object receipts and labels constrain recovery.
// Releasing the component does not independently delete containers or images.
export class ContainerServiceDriver extends Resource implements ServiceDriver {
  readonly name = 'container'
  readonly #docker: DockerClient
  readonly #state: ComponentState
  readonly #secrets: SecretResolver
  readonly #owner: string
  constructor(component: string, docker: DockerClient, state: ComponentState, secrets: SecretResolver, owner: string, client = docker.version) {
    super(component, 'container', address({implementation: 'docker-container-v1', component, custody: secrets.version, docker: client, owner}))
    this.#docker = docker; this.#state = state; this.#secrets = secrets
    this.#owner = owner
  }
  get interfaces(): readonly ResourceInterface[] {return interfaces}
  get version(): string {return this.identity}
  // A service accepted while its Docker client was named by the whole launch
  // environment continues on the same receipts, which pin its daemon endpoint.
  retained(): ContainerServiceDriver {
    return new ContainerServiceDriver(this.component, this.#docker, this.#state, this.#secrets, this.#owner, this.#docker.predecessor)
  }
  async validate(value: Json): Promise<void> {configuration(value)}
  async #receipt(id: string, value: Json) {
    const held = await this.#state.get('containers', id)
    const receipt = held.value as Receipt | null
    if (receipt && (receipt.configuration !== address(value) || typeof receipt.closed !== 'boolean'
      || receipt.container !== null && !/^[a-f0-9]{64}$/.test(receipt.container))) throw new ServiceUncertain('Container ownership receipt does not match this service')
    if (receipt) {
      if (typeof receipt.endpoint !== 'string') throw new ServiceUncertain('Retained container has no accepted endpoint; no daemon was contacted or object adopted')
      await this.#docker.local()
      if (receipt.endpoint !== this.#docker.endpoint) throw new ServiceUncertain('Container endpoint differs from its original receipt; no replacement daemon was contacted')
    }
    return {held, receipt}
  }
  async #observe(id: string, value: Json): Promise<Observation> {
    const {receipt} = await this.#receipt(id, value)
    if (!receipt?.container || receipt.closed) throw new ServiceUncertain('Original container is not available; no replacement was started')
    const observed = JSON.parse(await this.#docker.run(['container', 'inspect', receipt.container, '--format',
      '{"id":{{json .Id}},"image":{{json .Image}},"state":{{json .State.Status}},"running":{{json .State.Running}},"exitCode":{{json .State.ExitCode}},"oomKilled":{{json .State.OOMKilled}},"service":{{json (index .Config.Labels "berry.service")}},"configuration":{{json (index .Config.Labels "berry.configuration")}}}'])) as Observation
    if (observed.id !== receipt.container || observed.service !== id || observed.configuration !== receipt.configuration)
      throw new ServiceUncertain('Container identity differs from the retained ownership receipt')
    return observed
  }
  async start(id: string, value: Json, signal: AbortSignal): Promise<ServiceHandle> {
    const selected = configuration(value)
    await this.#docker.local(signal)
    const prior = await this.#receipt(id, selected)
    if (prior.receipt && !prior.receipt.closed) throw new ServiceUncertain('An earlier container start is unconfirmed; inspect its original identity')
    const system = JSON.parse(await this.#docker.run(['info', '--format', '{{json .}}'], signal)) as {OSType?: string; MemoryLimit?: boolean; PidsLimit?: boolean; CpuCfsQuota?: boolean}
    if (system.OSType !== 'linux' || !system.MemoryLimit || !system.PidsLimit || !system.CpuCfsQuota) throw new Error('Container services require a Linux engine with memory, PID and CPU limits')
    const resolved = await resolveEnvironment(this.#secrets, {}, selected.environment, 'container')
    if (Object.values(resolved.environment).some(value => /[\r\n\0]/.test(value))) throw new Error('Container environment values must be single-line strings')
    const mounts = await Promise.all((selected.mounts ?? []).map(async mount => ({...mount, source: await realpath(mount.source)})))
    if (mounts.some(mount => /[,\r\n\0]/.test(mount.source))) throw new Error('Resolved container mount paths must not contain separators or control characters')
    // Image acquisition is repeatable by content digest. No container exists yet.
    try {await this.#docker.run(['image', 'inspect', selected.image, '--format', '{{json .Id}}'], signal)}
    catch (error) {
      if (!(error instanceof DockerFailure) || !error.absent || !selected.image.includes('@sha256:')) throw error
      await this.#docker.run(['image', 'pull', '--quiet', selected.image], signal, 1800000)
    }
    const pending = await this.#state.set('containers', id, prior.held.version, {configuration: address(selected), endpoint: this.#docker.endpoint, container: null, closed: false}, signal)
    const directory = await mkdtemp(join(tmpdir(), 'berry-container-env-'))
    try {
      await writeFile(join(directory, 'environment'), Object.entries(resolved.environment).map(([key, value]) => key + '=' + value).join('\n'), {flag: 'wx', mode: 0o600})
      const memory = String(selected.memoryMB ?? 2048) + 'm'
      const args = ['container', 'create', '--pull=never', '--name', 'berry-service-' + address([this.#owner, id]).slice(7, 39),
        '--label', 'berry.service=' + id, '--label', 'berry.configuration=' + address(selected), '--init', '--restart=no',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory', memory, '--memory-swap', memory,
        '--cpus', String(selected.cpus ?? 1), '--pids-limit', '256', '--log-driver=local', '--log-opt=max-size=10m', '--log-opt=max-file=2',
        '--env-file', join(directory, 'environment')]
      for (const port of selected.ports ?? []) args.push('--publish', `127.0.0.1:${port.host}:${port.container}`)
      for (const mount of mounts) args.push('--mount', `type=bind,source=${mount.source},target=${mount.target}${mount.readOnly ? ',readonly' : ''}`)
      if (selected.gpus) args.push('--gpus', selected.gpus)
      args.push(selected.image, ...selected.command ?? [])
      const container = (await this.#docker.run(args, signal)).trim()
      if (!/^[a-f0-9]{64}$/.test(container)) throw new ServiceUncertain('Container creation returned no exact identity')
      await this.#state.set('containers', id, pending.version, {configuration: address(selected), endpoint: this.#docker.endpoint, container, closed: false}, signal)
      await this.#docker.run(['container', 'start', container], signal)
      return await this.#handle(id, selected, signal)
    } catch (error) {
      throw new ServiceUncertain('Container start is unconfirmed; no replay is allowed. ' + (error instanceof Error ? error.message : 'Missing acknowledgement'))
    } finally {await rm(directory, {recursive: true, force: true})}
  }
  async recover(id: string, value: Json, signal: AbortSignal, desired: Service['desired']): Promise<ServiceHandle> {
    value = immutable(value)
    const {receipt} = await this.#receipt(id, value)
    const absent = (): ServiceHandle => ({read: () => ({id: receipt!.container, state: 'absent'}), close: () => this.#close(id, value)})
    if (desired === 'stopped' && receipt?.closed) return absent()
    let observed: Observation
    try {observed = await this.#observe(id, value)}
    catch (error) {
      if (desired === 'stopped' && error instanceof DockerFailure && error.absent) return absent()
      throw error
    }
    if (desired === 'running' && observed.state === 'created') throw new ServiceUncertain('Original container exists but its start was not observed; recovery does not start it')
    return this.#handle(id, value, signal)
  }
  async inspect(id: string, value: Json): Promise<Json> {return this.#observe(id, immutable(value))}
  async #close(id: string, value: Json): Promise<void> {
    const {receipt, held} = await this.#receipt(id, value)
    if (receipt?.closed) return
    if (!receipt?.container) throw new ServiceUncertain('Container creation has no exact identity; cleanup is unconfirmed')
    try {
      await this.#observe(id, value)
      await this.#docker.remove(receipt.container)
    } catch (error) {if (!(error instanceof DockerFailure) || !error.absent) throw error}
    await this.#state.set('containers', id, held.version, {...receipt, closed: true})
  }
  async #handle(id: string, value: Json, signal: AbortSignal): Promise<ServiceHandle> {
    const observed = await this.#observe(id, value), lifetime = new AbortController()
    const done = this.#docker.run(['container', 'wait', observed.id], AbortSignal.any([signal, lifetime.signal]), 0)
      .catch(() => {throw new ServiceUncertain('Container exit observation ended; the container may still be running')}).then(code => {
      if (!/^\d{1,3}$/.test(code.trim())) throw new ServiceUncertain('Container exit code is unconfirmed')
      if (code.trim() !== '0') throw new Error('Container exited with code ' + code.trim())
    })
    void done.catch(() => {})
    let closing: Promise<void> | undefined
    return {read: () => this.#observe(id, value), done, close: () => closing ??= (async () => {
      try {
        await this.#close(id, value)
      } finally {lifetime.abort(); await done.catch(() => {})}
    })()}
  }
}
