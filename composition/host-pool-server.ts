import {createServer, type Server, type IncomingMessage, type ServerResponse} from 'node:http'
import {randomUUID} from 'node:crypto'
import {totalmem} from 'node:os'
import {chmod, lstat, realpath, mkdir} from 'node:fs/promises'
import {dirname, isAbsolute, join} from 'node:path'
import {HostPool, type HostUse} from './host-pool.ts'
import type {HostStart, HostAnnouncement} from './run-host.ts'
import type {PooledStart, RuntimeSource} from './resident-hosts.ts'
import {readHostedAccount} from '@berry/cloud-client/machines'
import {address, immutable} from '../machine/memory/value.ts'
import {bodyBytes, HTTPError} from '../server/request.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {Logger} from '../utils/log.ts'
import {Deadlines} from '../utils/deadlines.ts'
import {AssemblySource} from './assembly.ts'
import type {CandidateInspection} from './runtime-inspection.ts'
import {processScope} from '../adapters/process/scope.ts'

export type PoolArtifact = Readonly<{bundle: Uint8Array | AssemblySource; directory: string}>
export type PoolOptions = Readonly<{
  artifacts: ReadonlyMap<string, PoolArtifact>
  root: string
  codeWorkers: number
  codeQueue: number
  storageWorkers?: number
  leaseMs?: number
  idleMs?: number
  residentLimit?: number
  components: Omit<HostStart['components'], 'state' | 'workspace' | 'workspaceIdentity' | 'hostedAccount' | 'codePool' | 'sandboxEndpoint'>
  // The host's sandbox socket. Each activation's programs run in a sandbox
  // scoped to its own storage; without it they would share this process tree.
  sandbox?: string
  bind?: HostStart['bind']
  clientOrigin?: string
}>
type Activation = {
  readonly id: string
  readonly owner: string
  readonly artifact: string
  readonly digest: string
  readonly start: PooledStart
  use?: HostUse
  endpoint?: HostAnnouncement
  phase: 'prepared' | 'starting' | 'readable' | 'running' | 'closed' | 'failed'
  stopping: boolean
  release: 'pending' | 'confirmed' | 'unconfirmed'
  deadline: number
  inspection?: {updateId: string; candidate: string; stop: AbortController;
    phase: 'pending' | 'closed' | 'unconfirmed'; result?: CandidateInspection}
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

// Private process control only. Fleet owns durable intent, placement and expiry.
// These bounded receipts survive connection loss, not loss of this process.
export class HostPoolServer {
  readonly incarnation = randomUUID()
  readonly startedAt = new Date().toISOString()
  readonly #process = processScope()
  readonly #pool: HostPool
  readonly #options: Omit<PoolOptions, 'artifacts'>
  readonly #artifacts = new Map<string, {bundle: AssemblySource; runtime: RuntimeSource}>()
  readonly #http: Server
  readonly #activations = new Map<number, Activation>()
  readonly #deadlines = new Deadlines<Activation>()
  readonly #changes = new Map<string, number>()
  #revision = 0
  #supervisor: string | undefined
  #generation = 0n
  #contactDeadline = 0
  #through = 0
  #listening = false
  #closing: Promise<void> | undefined
  #expiry: ReturnType<typeof setTimeout> | undefined
  #nextExpiry = Infinity

  constructor(options: PoolOptions, log = Logger.silent()) {
    if (!isAbsolute(options.root)) throw new Error('Host pool requires an absolute volume root')
    if (!Number.isSafeInteger(options.leaseMs ?? 30_000) || (options.leaseMs ?? 30_000) < 100 || (options.leaseMs ?? 30_000) > 120_000)
      throw new Error('Host pool lease must be 100..120000 milliseconds')
    const {artifacts, ...settings} = options, {keyProtection, ...components} = options.components
    this.#options = {...settings,
      components: {...immutable(components), ...(keyProtection ? {keyProtection} : {})}}
    this.configure(artifacts)
    // Unless configured, kernels may use half of host memory at a conservative
    // 64 MiB each (a minimal resident machine measured about 14 MiB, 2026-10-15).
    // An idle resident costs no CPU, and a wake about 75 ms of CPU, so machines
    // stay resident for five idle minutes; the bound evicts the least recently
    // used one earlier when memory is needed.
    this.#pool = new HostPool(options.root, options.codeWorkers, options.codeQueue, log, options.storageWorkers, options.idleMs ?? 300_000,
      options.residentLimit ?? Math.max(16, Math.floor(totalmem() / 2 ** 20 / 2 / 64)))
    this.#http = createServer({maxHeaderSize: 2048, headersTimeout: 5000, requestTimeout: 5000,
      connectionsCheckingInterval: 1000}, (request, response) => {
      void this.#request(request, response)
    })
    this.#http.maxConnections = 32
    this.#http.setTimeout(5000, socket => socket.destroy())
  }

  configure(artifacts: ReadonlyMap<string, PoolArtifact>): void {
    if (this.#closing || !artifacts.size || artifacts.size > 64) throw new Error('Pool requires one to 64 admitted runtime artifacts')
    const next = new Map<string, {bundle: AssemblySource; runtime: RuntimeSource}>()
    for (const [identity, artifact] of artifacts) {
      if (!/^sha256:[a-f0-9]{64}$/.test(identity) || !isAbsolute(artifact.directory)) throw new Error('Runtime artifact requires an exact identity and absolute source directory')
      const bundle = artifact.bundle instanceof AssemblySource ? artifact.bundle : new AssemblySource(artifact.bundle)
      const previous = this.#artifacts.get(identity)
      if (previous && (previous.bundle.root !== bundle.root || previous.runtime.directory !== artifact.directory)) throw new Error('An admitted artifact cannot change its source')
      next.set(identity, previous ?? {bundle, runtime: Object.freeze({identity, directory: artifact.directory})})
    }
    // Existing activations retain their captured source across withdrawal. New
    // prepares see the complete new admission set only after validation succeeds.
    this.#artifacts.clear()
    for (const [identity, artifact] of next) this.#artifacts.set(identity, artifact)
  }

  async listen(path: string): Promise<void> {
    if (this.#listening || this.#closing) throw new Error('Pool control listener already used')
    this.#listening = true
    if (!isAbsolute(path) || Buffer.byteLength(path) > 100 || process.platform === 'win32')
      throw new Error('Pool control requires a bounded Unix socket path')
    const parent = dirname(path), info = await lstat(parent)
    if (!info.isDirectory() || await realpath(parent) !== parent || info.uid !== process.getuid?.() || (info.mode & 0o077))
      throw new Error('Pool control requires a private owned directory')
    if (this.#closing) throw new Error('Pool control is closing')
    // Never unlink an existing socket: another incarnation may still own it.
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => {this.#http.off('listening', opened); reject(error)}
      const opened = () => {this.#http.off('error', failed); resolve()}
      this.#http.once('error', failed)
      this.#http.once('listening', opened)
      this.#http.listen(path)
    })
    await chmod(path, 0o600)
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      clearTimeout(this.#expiry)
      for (const record of this.#activations.values()) record.inspection?.stop.abort()
      this.#deadlines.clear()
      // No command waits for machine IO, so transport shutdown never owns or
      // cancels an accepted activation. Join the original pool separately.
      const listener = new Promise<void>((resolve, reject) => {
        if (!this.#http.listening) {resolve(); return}
        this.#http.close(error => error ? reject(error) : resolve())
        this.#http.closeAllConnections()
      })
      const results = await Promise.allSettled([listener, this.#pool.close()])
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Pool shutdown is unconfirmed')
    })
  }

  async #request(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader('content-type', 'application/json')
    response.setHeader('cache-control', 'no-store')
    response.setHeader('connection', 'close')
    try {
      if (this.#closing) throw new HTTPError(503, 'Pool is closing')
      if (request.method === 'GET' && request.url === '/') {
        response.end(JSON.stringify({contract: 'berry-host-pool-v5', incarnation: this.incarnation, startedAt: this.startedAt, process: this.#process,
          artifacts: [...this.#artifacts.keys()], supervisor: this.#supervisor ?? null, through: this.#through, retained: this.#activations.size}))
        return
      }
      if (request.method === 'GET' && request.url === '/residency') {
        const {machines, resident, sleeping} = await this.#pool.statistics()
        response.end(JSON.stringify({machines, resident, sleeping}))
        return
      }
      if (request.method !== 'POST' || !['/attach', '/contact', '/prepare', '/start', '/observe', '/close', '/acknowledge', '/inspect'].includes(request.url ?? ''))
        throw new HTTPError(404, 'Unknown pool operation')
      let value: unknown
      try {value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(await bodyBytes(request, 16_384)))}
      catch (error) {throw error instanceof HTTPError ? error : new HTTPError(400, 'Invalid UTF-8 JSON')}
      if (!isObject(value) || value.incarnation !== this.incarnation) throw new HTTPError(409, 'Pool incarnation differs')
      this.#expire(performance.now())
      if (request.url === '/attach') {
        if (!hasKeys(value, ['incarnation', 'previous']) || value.previous !== (this.#supervisor ?? null))
          throw new HTTPError(409, 'Pool supervisor changed before attachment')
        this.#supervisor = randomUUID()
        this.#changes.clear()
        for (const record of this.#activations.values()) this.#changed(record)
        response.end(JSON.stringify({incarnation: this.incarnation, supervisor: this.#supervisor}))
        return
      }
      if (!this.#supervisor || value.supervisor !== this.#supervisor) throw new HTTPError(409, 'Pool supervisor differs')
      if (request.url === '/contact') {
        response.end(JSON.stringify(this.#contact(value)))
        return
      }
      const sequence = value.sequence
      if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1) throw new HTTPError(400, 'Invalid pool sequence')
      if (request.url === '/prepare') await this.#prepare(sequence, value)
      else if (!hasKeys(value, ['incarnation', 'supervisor', 'sequence', 'id', ...(request.url === '/inspect' ? ['updateId', 'candidate'] : [])], request.url === '/inspect' ? ['cancelled'] : [])
        || typeof value.id !== 'string' || !uuid.test(value.id))
        throw new HTTPError(400, 'Expected exact activation identity')
      if (this.#closing) throw new HTTPError(503, 'Pool is closing')
      const record = this.#activations.get(sequence)
      if (!record) throw new HTTPError(sequence <= this.#through ? 410 : 404, 'Activation is not retained; no release is certified')
      if (request.url !== '/prepare' && value.id !== record.id) throw new HTTPError(409, 'Activation identity differs')
      if (request.url === '/start' && !record.use) {
        if (record.stopping || record.phase !== 'prepared' || this.#contactDeadline <= performance.now()) throw new HTTPError(409, 'Activation cannot start again')
        this.#deadlines.delete(record)
        record.phase = 'starting'
        try {record.use = this.#pool.open(record.id, record.start)}
        catch (error) {record.phase = 'failed'; record.release = 'unconfirmed'; throw error}
        void record.use.readable.then(endpoint => {
          record.endpoint = endpoint
          if (!record.stopping) record.phase = 'readable'
        }, () => {})
        void record.use.ready.then(endpoint => {
          record.endpoint = endpoint
          if (!record.stopping) record.phase = 'running'
        }, () => {})
        void record.use.closed.then(() => {record.phase = 'closed'; this.#changed(record)}, () => {record.phase = 'failed'; this.#changed(record)})
        void record.use.released.then(() => {record.release = 'confirmed'; this.#changed(record)}, () => {record.release = 'unconfirmed'; this.#changed(record)})
      }
      if (request.url === '/close') {
        this.#stop(record)
      }
      if (request.url === '/inspect') {
        if (typeof value.updateId !== 'string' || !uuid.test(value.updateId) || typeof value.candidate !== 'string'
          || !/^sha256:[a-f0-9]{64}$/.test(value.candidate) || value.cancelled !== undefined && value.cancelled !== true)
          throw new HTTPError(400, 'Expected the original update and candidate identities')
        if (record.release !== 'confirmed' || !record.stopping) throw new HTTPError(409, 'Candidate inspection requires original writer release')
        let job = record.inspection
        if (job && (job.updateId !== value.updateId || job.candidate !== value.candidate)) throw new HTTPError(409, 'Original inspection intent differs')
        if (!job) {
          const candidate = this.#artifacts.get(value.candidate)
          if (!candidate && !value.cancelled) throw new HTTPError(409, 'Candidate artifact is not admitted')
          const stop = new AbortController()
          const reading = value.cancelled ? Promise.resolve<CandidateInspection>({status: 'refused', reason: 'update_cancelled'})
            : this.#pool.inspect(record.start.components.state, candidate!.runtime, stop.signal)
          job = {updateId: value.updateId, candidate: value.candidate, stop, phase: 'pending'}
          record.inspection = job
          const original = job
          void reading.then(result => {original.result = result; original.phase = 'closed'}, () => {original.phase = 'unconfirmed'})
        }
        if (value.cancelled && job.phase === 'pending') job.stop.abort()
      }
      if (request.url === '/acknowledge') {
        if (record.release !== 'confirmed') throw new HTTPError(409, 'Original activation release is unconfirmed')
        if (record.inspection && record.inspection.phase !== 'closed') throw new HTTPError(409, 'Candidate inspection release is unconfirmed')
        // The supervisor first persists release. This monotone cursor refuses
        // every delayed prepare after receipt collection, without tombstones.
        this.#activations.delete(sequence)
        this.#changes.delete(record.owner)
        this.#deadlines.delete(record)
        this.#arm()
      }
      response.end(JSON.stringify({incarnation: this.incarnation, sequence, id: record.id, artifact: record.artifact, phase: record.phase,
        stopping: record.stopping, release: record.release,
        ...(record.inspection ? {inspection: {updateId: record.inspection.updateId, candidate: record.inspection.candidate,
          phase: record.inspection.phase, ...(record.inspection.result ? {result: record.inspection.result} : {})}} : {}),
        remainingMs: record.stopping ? 0 : Math.max(0, Math.floor((record.use ? this.#contactDeadline : record.deadline) - performance.now())),
        ...(record.phase === 'running' && record.endpoint && !record.stopping ? {ready: {
          contract: 'berry-host-pool-ready-v1', machineId: record.endpoint.machineId,
          ...(record.endpoint.account ? {account: record.endpoint.account} : {})}} : {}),
        ...(record.endpoint && !record.stopping && ['readable', 'running'].includes(record.phase) ? {endpoint: record.endpoint} : {})}))
    } catch (error) {
      response.statusCode = error instanceof HTTPError ? error.status : 500
      // Runtime/configuration errors can contain supplier or filesystem data.
      response.end(JSON.stringify({error: error instanceof HTTPError ? error.message : 'Pool operation failed'}))
    }
  }

  #stop(record: Activation): void {
    if (record.stopping) return
    record.stopping = true
    this.#deadlines.delete(record)
    this.#arm()
    if (record.use) void record.use.close().catch(() => {})
    else {record.phase = 'closed'; record.release = 'confirmed'}
    this.#changed(record)
  }

  #changed(record: Activation): void {
    this.#changes.delete(record.owner)
    this.#changes.set(record.owner, ++this.#revision)
  }

  #contact(value: Record<string, unknown>) {
    if (!hasKeys(value, ['incarnation', 'supervisor', 'generation', 'validForMs', 'after'])
      || typeof value.supervisor !== 'string' || !uuid.test(value.supervisor)
      || typeof value.generation !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value.generation)
      || typeof value.validForMs !== 'number' || !Number.isSafeInteger(value.validForMs) || value.validForMs < 1 || value.validForMs > 300000
      || typeof value.after !== 'number' || !Number.isSafeInteger(value.after) || value.after < 0 || value.after > this.#revision)
      throw new HTTPError(400, 'Invalid original pool contact')
    const generation = BigInt(value.generation)
    if (generation < this.#generation) throw new HTTPError(409, 'Original pool contact was superseded')
    if (generation > this.#generation) {
      this.#generation = generation
      for (const record of this.#activations.values()) this.#stop(record)
    }
    this.#contactDeadline = performance.now() + Math.min(value.validForMs, this.#options.leaseMs ?? 30000)
    this.#arm()
    // Acknowledged hints are derived, never release receipts. A new supervisor
    // receives the retained inventory once; normal contact visits changes only.
    for (const [owner, revision] of this.#changes) {
      if (revision > value.after) break
      this.#changes.delete(owner)
    }
    const changed: string[] = []
    let after = value.after
    for (const [owner, revision] of this.#changes) {
      changed.push(owner); after = revision
      if (changed.length === 100) break
    }
    const more = this.#changes.size > changed.length
    return {incarnation: this.incarnation, supervisor: this.#supervisor, generation: value.generation,
      remainingMs: Math.max(0, Math.floor(this.#contactDeadline - performance.now())), changed, more,
      after: more ? after : this.#revision}
  }

  #expire(now: number): void {
    if (this.#contactDeadline && this.#contactDeadline <= now) {
      this.#contactDeadline = 0
      for (const record of this.#activations.values()) this.#stop(record)
    }
    let record: Activation | undefined
    while ((record = this.#deadlines.take(now)) !== undefined) this.#stop(record)
  }

  // One process timer owns expiry. Contact cannot resurrect an expired use,
  // even if a busy event loop has not yet delivered the timer callback.
  #arm(changed?: Activation): void {
    if (this.#closing) return
    if (changed && !changed.stopping) this.#deadlines.set(changed, changed.deadline)
    const deadline = Math.min(this.#deadlines.next, this.#contactDeadline || Infinity)
    if (!Number.isFinite(deadline)) {
      clearTimeout(this.#expiry); this.#expiry = undefined; this.#nextExpiry = Infinity
      return
    }
    if (deadline >= this.#nextExpiry) return
    clearTimeout(this.#expiry)
    this.#nextExpiry = deadline
    this.#expiry = setTimeout(() => {
      this.#nextExpiry = Infinity
      this.#expire(performance.now())
      this.#arm()
    }, Math.max(1, deadline - performance.now()))
    this.#expiry.unref()
  }

  async #prepare(sequence: number, value: Record<string, unknown>): Promise<void> {
    if (!hasKeys(value, ['incarnation', 'supervisor', 'sequence', 'owner', 'artifact', 'volumeId', 'token'], ['account', 'workspaceIdentity'])
      || typeof value.owner !== 'string' || !uuid.test(value.owner)
      || typeof value.artifact !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.artifact)
      || typeof value.volumeId !== 'string' || !uuid.test(value.volumeId)
      || typeof value.token !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(value.token)
      || value.workspaceIdentity !== undefined && (typeof value.workspaceIdentity !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.workspaceIdentity)))
      throw new HTTPError(400, 'Invalid activation preparation')
    const {supervisor: _supervisor, ...preparation} = value
    const digest = address(preparation)
    const existing = this.#activations.get(sequence)
    if (existing) {
      if (existing.digest !== digest) throw new HTTPError(409, 'Original activation preparation differs')
      return
    }
    if (sequence <= this.#through) throw new HTTPError(410, 'Pool sequence is retired')
    if (this.#contactDeadline <= performance.now()) throw new HTTPError(409, 'Original pool contact is unavailable')
    const artifact = this.#artifacts.get(value.artifact)
    if (!artifact) throw new HTTPError(409, 'Runtime artifact is not admitted')
    let account: HostStart['components']['hostedAccount']
    try {account = value.account === undefined ? undefined : readHostedAccount(value.account)}
    catch {throw new HTTPError(400, 'Invalid hosted account projection')}
    const root = join(this.#options.root, value.volumeId)
    for (const path of [root, join(root, 'state'), join(root, 'workspace'), join(root, 'home')]) {
      await mkdir(path, {mode: 0o700}).catch(error => {if (error.code !== 'EEXIST') throw error})
      const info = await lstat(path)
      if (!info.isDirectory() || await realpath(path) !== path || info.uid !== process.getuid?.())
        throw new HTTPError(409, 'Activation paths require original owned directories')
    }
    // All admission checks repeat after filesystem IO. There is no await from
    // this point through receipt publication; concurrent commands cannot race.
    if (this.#closing) throw new HTTPError(503, 'Pool is closing')
    if (value.supervisor !== this.#supervisor || this.#contactDeadline <= performance.now()) throw new HTTPError(409, 'Pool contact changed during preparation')
    const raced = this.#activations.get(sequence)
    if (raced) {
      if (raced.digest !== digest) throw new HTTPError(409, 'Original activation preparation differs')
      return
    }
    if (sequence <= this.#through) throw new HTTPError(410, 'Pool sequence is retired')
    if (this.#artifacts.get(value.artifact) !== artifact) throw new HTTPError(409, 'Artifact admission changed during preparation')
    this.#through = sequence
    const deadline = performance.now() + (this.#options.leaseMs ?? 30_000)
    const record: Activation = {id: randomUUID(), owner: value.owner, artifact: value.artifact, digest, phase: 'prepared', stopping: false, release: 'pending', deadline,
      start: {bundle: artifact.bundle, runtime: artifact.runtime, token: value.token,
        ...(this.#options.bind ? {bind: this.#options.bind} : {}),
        ...(this.#options.clientOrigin ? {clientOrigin: this.#options.clientOrigin} : {}),
        components: {...this.#options.components, state: join(root, 'state', 'machine.sqlite'), workspace: join(root, 'workspace'),
          environment: {...this.#options.components.environment, HOME: join(root, 'home')},
          ...(value.workspaceIdentity === undefined ? {} : {workspaceIdentity: value.workspaceIdentity as string}),
          ...(this.#options.sandbox ? {sandboxEndpoint: {socket: this.#options.sandbox, scope: value.volumeId}} : {}),
          ...(account ? {hostedAccount: account} : {})}}}
    this.#activations.set(sequence, record)
    this.#arm(record)
  }
}
