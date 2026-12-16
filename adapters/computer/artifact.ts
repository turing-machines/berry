import type {ForwardedPort} from './forwarded-port.ts'
import {readFile} from 'node:fs/promises'
import {Revalidation} from '../clock/revalidation.ts'
import {Content} from '../../runtime/memory/content.ts'
import {readPackageProgress, type PackageProgress} from '../distribution/progress.ts'
import type {Computer} from './computer.ts'
import type {ProcessHandle} from '../process/contract.ts'
import {accountVariables, systemVariables} from '../secrets/environment.ts'
import {Refusal} from '../refusal.ts'
import {isObject} from '../../utils/object.ts'
import {JsonLines} from '../../utils/json-lines.ts'
import type {Feed} from '../distribution/feed.ts'
import type {Acquisition} from '../distribution/pull.ts'
import {PackageTransfer} from '../distribution/transfer.ts'
import {Logger, logError} from '../../utils/log.ts'

export async function artifactSources(): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all(Object.entries({
    'adapters/distribution/package.ts': new URL('../distribution/package.ts', import.meta.url),
    'adapters/distribution/pull.ts': new URL('../distribution/pull.ts', import.meta.url),
    'adapters/distribution/concurrency.ts': new URL('../distribution/concurrency.ts', import.meta.url),
    'adapters/distribution/cache.ts': new URL('../distribution/cache.ts', import.meta.url),
    'adapters/files/directory-sync.ts': new URL('../files/directory-sync.ts', import.meta.url),
    'utils/directory-name.ts': new URL('../../utils/directory-name.ts', import.meta.url),
    'adapters/files/physical-path.ts': new URL('../files/physical-path.ts', import.meta.url),
    'utils/semaphore.ts': new URL('../../utils/semaphore.ts', import.meta.url),
    'utils/string.ts': new URL('../../utils/string.ts', import.meta.url),
  }).map(async ([path, source]) => [path, await readFile(source, 'utf8')])))
}

// One installation's disposable vendor files, in its selected Computer. The
// process owner supervises preparation. The distribution adapter supplies
// resumable transfers and integrity checks.
export class PackageArtifact {
  readonly #key: string
  readonly #resource: Computer
  readonly #package: string
  readonly #compatibility: string
  readonly #updatesHost: Readonly<{feed?: () => Promise<Feed>; ready?(): void; log?: Logger}>
  readonly #revision: number
  #progress: PackageProgress | undefined
  #active: Readonly<{identity: string; build: number}> | undefined
  #process: ProcessHandle | undefined
  #uncertain: {error: unknown} | undefined
  #update: {phase: 'checking' | 'current' | 'ready' | 'failed'; build?: number; message?: string} | undefined
  readonly #updates = new Revalidation({interval: 4 * 60 * 60 * 1000, timeout: 30 * 60 * 1000, read: async signal => {
    if (this.#update?.phase !== 'ready') this.#update = {phase: 'checking'}
    try {
      await this.#transfer('update', signal)
      if (this.update?.phase === 'ready') this.#updatesHost.ready?.()
    }
    catch (error) {
      this.#update = {...this.#update?.phase === 'ready' ? this.#update : {phase: 'failed'},
        message: error instanceof Error ? error.message : 'Package update could not finish'}
      throw error
    }
  }})

  constructor(runtime: string, pkg: string, revision: number, resource: Computer, name: string, compatibility: string,
    updates: Readonly<{feed?: () => Promise<Feed>; ready?(): void; log?: Logger}> = {}) {
    // Keep the full digest without spending native executable path length on
    // hex expansion. The same key owns the directory, fence and marker.
    this.#key = Buffer.from(new Content([runtime, pkg], 8192).ref.slice(7), 'hex').toString('base64url')
    this.#resource = resource; this.#revision = revision; this.#package = name; this.#updatesHost = updates
    this.#compatibility = compatibility
  }
  get progress(): PackageProgress | undefined {return this.#progress}
  get identity(): string | undefined {return this.#active?.identity}
  get build(): number | undefined {return this.#active?.build}
  get update() {return this.#update}
  async prepare(signal: AbortSignal): Promise<string> {
    this.#progress = {stage: 'preparing'}
    const command = await this.#transfer('install', signal)
    if (!command) throw new Error('Package installation returned no executable')
    // Acquisition never blocks an accepted compatible installation. New
    // immutable files apply on its next activation; open documents keep using
    // the captured command and binding identity for their entire lifetime.
    this.#updates.watch(signal)
    return command
  }
  async #transfer(action: 'install' | 'update', signal: AbortSignal): Promise<string | undefined> {
    const resource = this.#resource
    if (!this.#updatesHost.feed) throw new Error('This runtime has no package release store configured')
    const network = resource.forwarding
    if (!network) throw new Error('Package installation requires Computer callback access')
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)])
    // Resolve lazily: a compatible accepted installation starts offline.
    const transfer = new PackageTransfer(this.#updatesHost.feed, this.#package, this.#compatibility, lifetime)
    let forward: ForwardedPort | undefined
    const log = this.#updatesHost.log, started = log?.time() ?? 0
    let outcome = 'failed'
    try {
      forward = await network.reversePort(await transfer.open(), lifetime)
      const command = await this.#run({action, revision: this.#revision, compatibility: this.#compatibility,
        ...action === 'update' ? {active: this.identity} : {},
        source: 'http://127.0.0.1:' + forward!.port + transfer.path}, lifetime)
      outcome = action === 'update' ? this.#update!.phase : 'installed'
      return command
    } catch (error) {
      if (signal.aborted && error === signal.reason) outcome = 'cancelled'
      else log?.emit('warn', 'package.transfer-failed', {operation: action, ...logError(error)})
      throw error
    }
    finally {
      try {await forward?.close()} finally {
        await transfer.close()
        log?.emit('info', 'package.transfer', {operation: action, outcome, durationMs: log.elapsed(started),
          artifactId: this.identity, revision: action === 'update' ? this.#update?.build : this.build})
      }
    }
  }
  async remove(revision: number, signal: AbortSignal): Promise<void> {await this.#run({action: 'remove', revision}, signal)}
  async close(): Promise<void> {
    await this.#updates.close()
    await this.#stop()
  }
  async #stop(): Promise<void> {
    if (this.#uncertain) throw new Error('Package preparation launch is unconfirmed; its files are retained', {cause: this.#uncertain.error})
    if (!this.#process) return
    await this.#process.stop()
    if (this.#process.cleanupFailure) throw this.#process.cleanupFailure
    await this.#process.release?.()
    this.#process = undefined
  }

  async #run(input: object, signal: AbortSignal): Promise<string | undefined> {
    if (this.#process || this.#uncertain) throw new Error('The previous package preparation has not stopped')
    const computer = this.#resource
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)])
    const files = await artifactSources()
    const frames = new JsonLines(16384)
    let command: string | undefined, complete = false, installed: {identity: string; build: number} | undefined
    let updated: {phase: 'ready' | 'current'; build: number} | undefined
    let acquisition: Acquisition | undefined
    const consume = (text: string) => {
      for (const value of frames.push(text)) {
        if (!isObject(value)) throw new Error('Invalid package installation response')
        if (value.stage !== undefined) {
          this.#progress = readPackageProgress(value)
        } else if (value.complete === true && (value.command === undefined || typeof value.command === 'string')) {
          command = value.command; complete = true
          if (value.acquisition !== undefined) {
            const held = value.acquisition
            if (!isObject(held) || !Number.isSafeInteger(held.bytes) || Number(held.bytes) < 0
              || !Number.isSafeInteger(held.cacheBytes) || Number(held.cacheBytes) < 0
              || typeof held.durationMs !== 'number' || !Number.isFinite(held.durationMs) || held.durationMs < 0)
              throw new Error('Invalid package acquisition measurements')
            acquisition = {bytes: Number(held.bytes), cacheBytes: Number(held.cacheBytes), durationMs: held.durationMs}
          }
          if ((command || value.updated !== undefined) && (!Number.isSafeInteger(value.build) || Number(value.build) < 1))
            throw new Error('Invalid installed package build')
          if (typeof value.updated === 'boolean') updated = {phase: value.updated ? 'ready' : 'current', build: Number(value.build)}
          if (command) {
            if (typeof value.identity !== 'string' || !/^[a-f0-9]{64}$/.test(value.identity)) throw new Error('Invalid installed package identity')
            installed = {identity: value.identity, build: Number(value.build)}
          }
        }
        else throw new Error('Invalid package installation response')
      }
    }
    const source = await readFile(new URL('./artifact.mjs', import.meta.url), 'utf8'), cwd = await computer.directory('.')
    let child: ProcessHandle
    try {
      child = this.#process = await computer.start({command: computer.runtime, args: ['--input-type=module', '-e', source],
        cwd, timeout: 30 * 60 * 1000, bytes: 1024 * 1024, inputBytes: 1024 * 1024, inheritEnvironment: [...systemVariables, ...accountVariables, 'BERRY_COMPONENTS']},
      undefined, async fragment => {if (fragment.stream === 'stdout') consume(fragment.text)}, lifetime)
    } catch (error) {
      if (!(error instanceof Refusal)) this.#uncertain = {error}
      throw error
    }
    // Cancellation is cooperative: the current bounded write finishes before
    // removal can touch its files. The process owner's
    // deadline still bounds an unresponsive helper.
    const log = this.#updatesHost.log
    let cancelledAt: number | undefined
    const stop = () => {
      cancelledAt = log?.time()
      void child.write('{"cancel":true}\n', false, AbortSignal.timeout(2000)).catch(() => {})
    }
    lifetime.addEventListener('abort', stop, {once: true})
    if (lifetime.aborted) stop()
    let failure: {error: unknown} | undefined
    try {
      await child.ready
      lifetime.throwIfAborted()
      await child.write(JSON.stringify({...input, package: this.#package, key: this.#key, computer: computer.identity,
        storage: computer.sandboxed ? 'workspace' : 'account', files}) + '\n', false, lifetime)
      await child.done
      lifetime.throwIfAborted()
      const result = await child.read()
      if (child.cleanupFailure || result.exitCode !== 0 || result.timedOut || result.truncated || frames.pending || !complete)
        throw new Error('Package installation could not finish: ' + (result.stderr.slice(-4096)
          || (result.truncated ? 'Process output exceeded its limit' : result.timedOut ? 'Process timed out' : 'Process exited with code ' + result.exitCode)))
      // A completion frame alone is not process success. Publish the captured
      // build only after the helper confirms its transaction and exits cleanly.
      if (installed) this.#active = installed
      if (updated) this.#update = updated
      if (acquisition) log?.emit('info', 'package.acquired', {...acquisition, revision: installed?.build ?? updated?.build})
      return command
    } catch (error) {failure = {error}; throw error} finally {
      lifetime.removeEventListener('abort', stop)
      this.#progress = undefined
      try {
        await this.#stop()
        if (cancelledAt !== undefined) log?.emit('info', 'package.preparation-stopped', {outcome: 'cancelled', durationMs: log.elapsed(cancelledAt)})
      }
      catch (cleanup) {throw failure ? new AggregateError([failure.error, cleanup], 'Package installation and process cleanup could not finish') : cleanup}
    }
  }
}
