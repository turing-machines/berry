import {hash, randomBytes, randomUUID} from 'node:crypto'
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {databaseLease, databaseLeaseHeld} from '../adapters/storage/sqlite-lease.ts'
import {operatorDirectory} from '../host/operator-directory.ts'
import {Berry} from '../sdk/client/api.ts'
import {connection} from '../sdk/client/connection.ts'
import {startLocalProcess, type StartupStage} from './local-process.ts'

export type LocalAccess = Readonly<{url: string; token: string; managementToken: string; store?: string; restartable?: boolean}>
export type LocalCredentials = Pick<LocalAccess, 'token' | 'managementToken'>

// The supervisor owns discovery across coordinator replacements. Its child
// holds physical custody until exit, including if the supervisor dies first.
export class LocalEndpoint {
  static readonly restartTimeout = 60000
  static readonly workspaceHeader = 'x-berry-workspace'
  static readonly terminalPath = '/local/terminal'
  static readonly stopPath = '/local/stop'
  static readonly stopIdlePath = this.stopPath + '?idle'
  static get directory() {return join(operatorDirectory(), 'runtime')}
  static get store() {return join(this.directory, 'runtime.sqlite')}
  static get log() {return join(operatorDirectory('logs'), 'host.log')}
  static get file() {return join(this.directory, 'connection.json')}
  static get #lock() {return join(this.directory, 'listener.lock')}
  static get #custody() {return join(this.directory, 'coordinator.lock')}

  // A checkout launches its own host. It must never discover the installed
  // host's internal endpoints or share state with another worktree.
  static useSourceProfile(root: string) {
    process.env.BERRY_CONFIG_DIR ??= join(operatorDirectory(), 'development', hash('sha256', root))
  }

  static async current(): Promise<LocalAccess | undefined> {
    try {
      // A discovery file can outlive its listener. An unowned profile has
      // no endpoint, regardless of the bytes left by the last process.
      if (!databaseLeaseHeld(this.#lock)) return undefined
      const text = await readFile(this.file, 'utf8')
      let record
      try {record = JSON.parse(text)}
      catch {throw new Error('Invalid local runtime connection file. Check the local host log at ' + this.log)}
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(record?.url)) throw new Error('Invalid local runtime address')
      connection({url: record.url, token: record.token})
      connection({url: record.url, token: record.managementToken})
      return {url: record.url, token: record.token, managementToken: record.managementToken, store: record.store, restartable: record.restartable}
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return undefined
    }
  }

  static projectClient({url, managementToken}: LocalAccess, root: string) {
    const directory = encodeURIComponent(root)
    return new Berry({url, token: managementToken}, undefined, (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set(this.workspaceHeader, directory)
      return fetch(input, {...init, headers})
    })
  }

  static async read(): Promise<LocalAccess> {
    const access = await this.current()
    if (!access) throw new Error('Local runtime is stopped. Start it with berry runtime start.')
    return access
  }

  // The host decides whether it can stop. Keep startup fenced until the
  // caller has inspected the released store and committed its selection.
  static async whileStopped(signal: AbortSignal, use: (store: string) => Promise<void>, interrupt?: () => Promise<boolean>) {
    let restarting = false
    try {
      return await this.withProfile(signal, async access => {
        if (access) {
          if (!await this.stop(signal, {access, idleOnly: true, restart: true})) {
            if (!interrupt || !await interrupt()) return false
            await this.stop(signal, {access, restart: true})
          }
          restarting = !!access.restartable
        }
        await use(access?.store ?? this.store)
        return true
      })
    } finally {
      if (restarting) {
        const opening = AbortSignal.timeout(this.restartTimeout)
        while (!await this.current()) await wait(100, undefined, {signal: opening})
      }
    }
  }

  static async stoppedId(store = this.store) {
    if (!await stat(store, {throwIfNoEntry: false})) return
    const {readVolumeId} = await import('../adapters/storage/sqlite-runtime.ts')
    return readVolumeId(store)
  }

  static async inspectStore(store: string, signal: AbortSignal) {
    if (!await stat(store, {throwIfNoEntry: false})) return
    try {
      const {checkStoppedRuntimeState} = await import('../host/inspect-runtime-state.ts')
      await checkStoppedRuntimeState(store, signal)
    } catch (cause) {
      throw new Error('The new runtime could not open your saved work. Your current build remains selected. ' + (cause instanceof Error ? cause.message : ''), {cause})
    }
  }

  // Cold configuration and background startup share one profile lock. A live
  // endpoint owns its own store and may have been started with a custom path.
  static async withProfile<T>(signal: AbortSignal, use: (current: LocalAccess | undefined) => Promise<T>) {
    await mkdir(this.directory, {recursive: true, mode: 0o700})
    const release = await databaseLease(join(this.directory, 'startup.lock'), signal)
    try {
      const current = await this.current()
      if (!current) await this.withCustody(signal, async () => {})
      return await use(current)
    } finally {release()}
  }

  static async ensure(signal: AbortSignal, hostArgs: readonly string[] = [], onStage?: (stage: StartupStage) => void): Promise<{url: string; entries: Readonly<Record<string, string>>}> {
    return this.withProfile(signal, async current => {
      if (current) {
        if (hostArgs.length) throw new Error('The local runtime is already running. Use berry deploy for a project, or stop it with berry runtime stop before changing host settings.')
        return {url: current.url, entries: {}}
      }
      const {entries} = await startLocalProcess({entry: process.argv[1]!, args: ['--serve-local', ...hostArgs], log: this.log}, signal, onStage)
      return {url: (await this.read()).url, entries}
    })
  }

  static async stop(signal: AbortSignal, {idleOnly, access, restart}: {idleOnly?: boolean; access?: LocalAccess; restart?: boolean} = {}) {
    access ??= await this.read()
    for (;;) {
      const result = await fetch(access.url + (idleOnly ? this.stopIdlePath : this.stopPath), {method: 'POST', redirect: 'error', signal,
        headers: {authorization: 'Bearer ' + access.managementToken, ...(restart && {'x-berry-restart': '1'})}}).catch(error => {
        signal.throwIfAborted()
        if (!(error instanceof TypeError)) throw error
      })
      if (result) {
        await result.body?.cancel()
        if (idleOnly && result.status === 409) return false
        if (result.status !== 204) throw new Error('Local host refused shutdown (HTTP ' + result.status + ')')
        break
      }
      // During replacement the original endpoint can be briefly unreachable.
      // Only the same logical runtime may receive this idempotent shutdown.
      const current = await this.current()
      if (!current || current.managementToken !== access.managementToken || current.url !== access.url) break
      await wait(50, undefined, {signal})
    }
    const release = await databaseLease(this.#lock, signal)
    release()
    return true
  }

  static credentials(): LocalCredentials {
    const key = () => randomBytes(32).toString('base64url')
    const access = {token: process.env.BERRY_SERVER_TOKEN || key(), managementToken: process.env.BERRY_MANAGEMENT_TOKEN || key()}
    for (const token of Object.values(access)) connection({url: 'http://127.0.0.1', token})
    return access
  }

  static async withCustody<T>(signal: AbortSignal, run: () => Promise<T>, mode: 'exclusive' | 'shared' = 'exclusive') {
    const release = await databaseLease(this.#custody, signal, mode)
    try {return await run()} finally {release()}
  }

  static async serve(restartable: boolean, access: LocalCredentials, signal: AbortSignal, start: (publish: (url: string, store: string, pid: number) => Promise<void>) => Promise<void>) {
    await mkdir(this.directory, {recursive: true, mode: 0o700})
    const timeout = AbortSignal.timeout(1000)
    const release = await databaseLease(this.#lock, AbortSignal.any([signal, timeout])).catch(error => {
      if (timeout.aborted && !signal.aborted) throw new Error('A local runtime is already using this profile.')
      throw error
    })
    const temporary = this.file + '.' + randomUUID()
    try {
      await rm(this.file, {force: true})
      await start(async (url, store, pid) => {
        await writeFile(temporary, JSON.stringify({url, pid, store, restartable, ...access}), {flag: 'wx', mode: 0o600})
        await rename(temporary, this.file)
      })
    } finally {
      try {await rm(this.file, {force: true}); await rm(temporary, {force: true})} finally {release()}
    }
  }
}
