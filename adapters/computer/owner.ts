import {replaceFile} from '../files/replace.ts'
import {lstat, writeFile, open} from 'node:fs/promises'
import {constants, closeSync, openSync, lstatSync} from 'node:fs'
import type {DatabaseSync} from 'node:sqlite'
import {durableSync, openDatabase} from '../storage/sqlite-database.ts'
import {join} from 'node:path'
import {createConnection} from 'node:net'
import {once} from 'node:events'
import type {Clock} from '../../runtime/time/clock.ts'
import {SystemClock} from '../clock/system.ts'
import {valuePageBytes} from '../../runtime/memory/value.ts'
import type {Environment, Launch, ProcessContext, ProcessRole, ProcessObservation} from '../process/contract.ts'
import type {SandboxConfiguration} from '../sandbox/contract.ts'
import {Refusal} from '../refusal.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {processBoot, readProcessBoot, type ProcessBoot} from './boot.ts'
import {readSubjectIdentity, subjectRunning, terminateSubject, type SubjectIdentity} from '../process/process-identity.ts'
import {systemEnvironment} from '../secrets/environment.ts'
import {isTerminalBackground} from '../terminal/background.ts'

export type OwnerConfiguration = {version: string; package: string; directory: string; workspace?: string; environment: Readonly<Record<string, string>>; secretNamespace?: string; guest?: true;
  sandbox?: {package: string; configuration: SandboxConfiguration; workspace: string; environment: Readonly<Record<string, string>>; endpoint: string}}
export type OwnerStart = {directory: string; configuration: OwnerConfiguration; launch: Launch; monotonicStart: string; added: Environment; redactions: readonly string[]; cleanup?: string}
export type OwnerIdentity = {role: ProcessRole; token: string; version: string; port?: number; context: ProcessContext; boot?: ProcessBoot}
export type OwnerState = {token: string; version: string; observation: ProcessObservation; offset: number;
  finished: boolean; subject?: SubjectIdentity; failure?: string; cleanupFailure?: string}
// The owner writes launch identity before starting the OS subject.
export class ProcessAbsent extends Error {}
export class OwnerUnavailable extends Error {}
export const ownerAllowance = 35000

function parseOwnerRecord(value: string): unknown {
  try {return JSON.parse(value)}
  catch (error) {
    // Native syntax errors quote record contents, including the owner token.
    if (error instanceof SyntaxError) throw new SyntaxError('Process ownership record is not valid JSON')
    throw error
  }
}

export async function ownerRead<T>(path: string): Promise<T> {
  const maximum = 8 * 1024 * 1024
  // The owner publishes by atomic replacement. O_NOFOLLOW binds this read to
  // one regular file, even if a newer journal replaces its name. Comparing that
  // descriptor to an earlier lstat causes starvation under continuous output.
  // Hosts without O_NOFOLLOW still require the inspected identity and bounded
  // reopening. Token/version and completion are checked by the record owner.
  for (let attempt = 0; ; attempt++) {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > maximum) throw new Error('Invalid process owner record')
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const opened = await file.stat()
      if (!opened.isFile() || opened.size > maximum)
        throw new Error('Invalid process owner record')
      if (!constants.O_NOFOLLOW && (opened.dev !== info.dev || opened.ino !== info.ino)) {
        if (attempt < 7) continue
        throw new Error('Process owner record changed while opening')
      }
      const bytes = Buffer.alloc(opened.size + 1)
      let size = 0
      while (size < bytes.length) {
        const part = await file.read(bytes, size, bytes.length - size, size)
        if (!part.bytesRead) break
        size += part.bytesRead
      }
      if (size !== opened.size) throw new Error('Process owner record changed while reading')
      return parseOwnerRecord(bytes.subarray(0, size).toString('utf8')) as T
    } finally {await file.close()}
  }
}

export function ownerIdentity(value: unknown): OwnerIdentity {
  if (!isObject(value) || !hasKeys(value, ['token', 'version', 'context', 'role'], ['port', 'boot'])
    || value.role !== 'command' && value.role !== 'service'
    || typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)
    || typeof value.version !== 'string' || !value.version || !isObject(value.context)
    || !hasKeys(value.context, ['cwd', 'deadline'], ['application']) || typeof value.context.cwd !== 'string'
    || value.context.application !== undefined && (typeof value.context.application !== 'string' || !/^[a-f0-9]{32}$/.test(value.context.application))
    || !value.context.cwd || value.context.deadline !== null && (!Number.isSafeInteger(value.context.deadline) || Number(value.context.deadline) < 0)
    || value.port !== undefined && (!Number.isInteger(value.port) || Number(value.port) < 1 || Number(value.port) > 65535))
    throw new OwnerUnavailable('Invalid retained process owner identity')
  if (value.boot !== undefined) readProcessBoot(value.boot)
  return value as OwnerIdentity
}
function ownerObservation(value: unknown): ProcessObservation | undefined {
  if (!isObject(value) || !hasKeys(value, ['stdout', 'stderr', 'cursor', 'more', 'state', 'exitCode', 'signal', 'timedOut', 'truncated'], ['screen', 'reason', 'refused', 'diagnostics', 'output', 'startup'])
    || value.refused !== undefined && (value.refused !== true || value.state !== 'exited' || typeof value.reason !== 'string')
    || value.startup !== undefined && (typeof value.startup !== 'string' || Buffer.byteLength(value.startup) > 4096 || value.startup.includes('\n'))
    || typeof value.stdout !== 'string' || typeof value.stderr !== 'string' || value.output!==undefined && typeof value.output!=='string' || !Number.isSafeInteger(value.cursor) || Number(value.cursor) < 0
    || typeof value.more !== 'boolean' || !['starting', 'running', 'exited', 'unknown'].includes(value.state as string)
    || value.exitCode !== null && !Number.isInteger(value.exitCode)
    || value.signal !== null && typeof value.signal !== 'string' && !Number.isInteger(value.signal)
    || typeof value.timedOut !== 'boolean' || typeof value.truncated !== 'boolean'
    || value.reason !== undefined && typeof value.reason !== 'string' || value.diagnostics !== undefined && typeof value.diagnostics !== 'string') return undefined
  if (value.screen !== undefined) {
    const screen = value.screen
    if (!isObject(screen) || !hasKeys(screen, ['cols', 'rows', 'x', 'y', 'lines', 'ansi'], ['clipboard', 'background'])
      || screen.background !== undefined && !isTerminalBackground(screen.background)
      || ![screen.cols, screen.rows, screen.x, screen.y].every(item => Number.isSafeInteger(item) && Number(item) >= 0)
      || !Array.isArray(screen.lines) || !screen.lines.every(item => typeof item === 'string') || typeof screen.ansi !== 'string') return undefined
    if (screen.clipboard !== undefined) {
      const clip = screen.clipboard
      if (!isObject(clip) || !hasKeys(clip, ['seq', 'data'])
        || !Number.isSafeInteger(clip.seq) || Number(clip.seq) < 1
        || typeof clip.data !== 'string' || clip.data.length > 350000 || !/^[A-Za-z0-9+/=]+$/.test(clip.data)) return undefined
    }
  }
  // Older journals retained a second copy of stderr outside the output cursor.
  const {diagnostics, ...observation} = value
  return observation as ProcessObservation
}
export function ownerState(value: unknown, identity: OwnerIdentity): OwnerState {
  if (!isObject(value) || value.token !== identity.token || value.version !== identity.version)
    throw new OwnerUnavailable('Retained journal identity mismatch')
  const observation = ownerObservation(value.observation)
  if (typeof value.finished !== 'boolean' || !Number.isSafeInteger(value.offset) || Number(value.offset) < 0
    || !observation
    || value.failure !== undefined && typeof value.failure !== 'string' || value.cleanupFailure !== undefined && typeof value.cleanupFailure !== 'string')
    throw new OwnerUnavailable('Invalid retained process journal')
  if (value.subject !== undefined) readSubjectIdentity(value.subject)
  return {token: identity.token, version: identity.version, observation, offset: Number(value.offset), finished: value.finished,
    ...(value.subject === undefined ? {} : {subject: value.subject as SubjectIdentity}),
    ...(value.failure === undefined ? {} : {failure: value.failure}), ...(value.cleanupFailure === undefined ? {} : {cleanupFailure: value.cleanupFailure})}
}
export function ownerFinished(journal: OwnerState): boolean {
  return journal.finished && journal.cleanupFailure === undefined && journal.observation.state === 'exited'
}
// A reboot ends local processes without supplying a command result. A
// foreign or unverifiable boot permits neither contact nor that inference.
export function ownerPlacement({boot}: OwnerIdentity, current: ProcessBoot | undefined) {
  if (!boot) return {local: true}
  if (!current || boot.host !== current.host) return {local: false}
  if (boot.boot === current.boot) return {local: true}
  return {local: false, termination: {reason: 'The original local operating system boot ended; prior process effects remain unconfirmed',
    host: current.host, previousBoot: boot.boot, currentBoot: current.boot}}
}

// The owner keeps its listener until its subject has ended and its journal
// has closed. Only repeated connection refusal proves the listener is gone.
export async function ownerGone(identity: OwnerIdentity, clock: Clock, current: ProcessBoot | undefined, signal: AbortSignal = AbortSignal.any([])) {
  signal.throwIfAborted()
  const placement = ownerPlacement(identity, current)
  if (!placement.local) return placement.termination ? true : undefined
  if (identity.port === undefined) return false
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await clock.wait(250, signal)
    // The port may have been reassigned. A listener alone precludes
    // collection, so never send it a retained credential or wait for HTTP.
    const socket = createConnection({host: '127.0.0.1', port: identity.port})
    try {
      await once(socket, 'connect', {signal: AbortSignal.any([AbortSignal.timeout(3000), signal])})
      return false
    } catch (error) {
      signal.throwIfAborted()
      if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') return false
    } finally {socket.destroy()}
  }
  return true
}
// A stale journal is evidence of neither an exit code nor a live process.
// Only explicit recovery is allowed to stop a surviving orphan.
export async function ownerTermination(directory: string, identity: OwnerIdentity, current: ProcessBoot | undefined,
  clock: Clock, action: 'observe' | 'stop', signal?: AbortSignal) {
  const {termination} = ownerPlacement(identity, current)
  if (termination || !identity.boot || !await ownerGone(identity, clock, current, signal)) return termination
  // The owner is gone on this boot, but its subject may outlive it.
  let journal: OwnerState
  try {journal = await OwnerJournal.readState(directory, identity, action === 'stop' ? 'read' : 'inventory')} catch {return}
  // A finished journal is attached as usual and reports its own outcome.
  if (ownerFinished(journal) || action === 'observe' && (journal.finished || journal.cleanupFailure)) return
  const subject = journal.subject
  if (process.platform === 'win32') {
    if (!subject?.job) return
    return {reason: 'The original process owner exited on this boot; its process ended with the owner\'s job. Prior process effects remain unconfirmed', pid: subject.pid}
  }
  if (!subject?.start) return
  const ended = action === 'stop' ? await terminateSubject(subject, clock)
    : await subjectRunning(subject) ? undefined : 'ended'
  if (!ended) return
  return {reason: ended === 'terminated'
    ? 'The original process owner exited on this boot; its orphaned process group was terminated. Prior process effects remain unconfirmed'
    : 'The original process owner exited on this boot; its process group had already ended. Prior process effects remain unconfirmed', pid: subject.pid}
}

export async function ownerReleased(identity: OwnerIdentity, clock: Clock, signal: AbortSignal = AbortSignal.any([]), currentBoot?: ProcessBoot): Promise<void> {
  if (identity.port === undefined) return
  // Release joins admitted owner operations, including their journal writes.
  // It must use their allowance rather than a shorter independent cutoff.
  const deadline = clock.now() + ownerAllowance
  const current = currentBoot ?? (identity.boot && await processBoot(systemEnvironment()))
  for (;;) {
    const gone = await ownerGone(identity, clock, current, signal)
    if (gone) return
    if (gone === undefined || clock.now() >= deadline) throw new OwnerUnavailable('Original process owner has not released its journal')
    await clock.wait(50, signal)
  }
}

export async function ownerDirectory(directory: string): Promise<void> {
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || process.platform !== 'win32' && (info.mode & 0o077))
    throw new OwnerUnavailable('Process ownership requires a private directory')
}
export async function ownerRequest(identity: OwnerIdentity, value: unknown, boot: Promise<ProcessBoot | undefined>, signal?: AbortSignal): Promise<unknown> {
    if (identity.boot && !ownerPlacement(identity, await boot).local)
      throw new OwnerUnavailable('Original process endpoint belongs to another or unverified operating system boot')
    if (!Number.isInteger(identity.port) || identity.port! < 1 || identity.port! > 65535) throw new OwnerUnavailable('Owner endpoint was never acknowledged')
    // Every request has the owner's own operation allowance; a caller's
    // deadline may only shorten it. A gone owner refuses its endpoint at once.
    // A shorter fixed bound measured the host's load, not the owner: a busy
    // host delayed a live owner's answer and its process was reported lost.
    const allowance = AbortSignal.timeout(ownerAllowance)
    const response = await fetch(`http://127.0.0.1:${identity.port}/`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${identity.token}`},
      body: JSON.stringify(value), redirect: 'error', signal: signal ? AbortSignal.any([signal, allowance]) : allowance})
    if (response.headers.get('x-berry-owner') !== identity.token) throw new OwnerUnavailable('Owner endpoint identity mismatch')
    const result = await response.json() as {value?: unknown; error?: string; refusal?: boolean}
    if (!response.ok || result.error) {if (result.refusal) throw new Refusal(result.error); throw new OwnerUnavailable(result.error ?? 'Owner request failed')}
    return result.value
}

export async function ownerRecords(directory: string, access: 'read' | 'start' = 'read') {
  await ownerDirectory(directory)
  const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
  return {identity, journal: await OwnerJournal.readState(directory, identity, access)}
}
export async function ownerOutput(directory: string, identity: OwnerIdentity, boot: Promise<ProcessBoot | undefined>, after?: number, completed = false): Promise<ProcessObservation> {
  const retained = async () => {
    const journal = await OwnerJournal.open(directory, identity)
    try {return journal.read(after)} finally {journal.close()}
  }
  let retainedFailure: unknown
  if (completed) {
    try {return await retained()}
    catch (error) {if (error instanceof Refusal) throw error; retainedFailure = error}
  }
  try {
    const page = ownerObservation(await ownerRequest(identity, {action: 'read', after}, boot))
    if (!page) throw new OwnerUnavailable('Invalid process output observation')
    return page
  } catch (error) {if (error instanceof Refusal) throw error}
  if (retainedFailure) throw retainedFailure
  return retained()
}
export async function ownerWrite(path: string, value: unknown) {
  const staging = path + '.next'
  await writeFile(staging, JSON.stringify(value), {mode: 0o600})
  await replaceFile(staging, path)
}

type OutputPage = Readonly<{after: number; cursor: number; stdout: string; stderr: string; output?: string}>
export function ownerDatabase(path: string, writable: boolean) {
  if (writable) {
    try {closeSync(openSync(path, 'wx', 0o600))}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
  }
  const info = lstatSync(path)
  if (!info.isFile() || info.isSymbolicLink() || process.platform !== 'win32' && info.mode & 0o077)
    throw new OwnerUnavailable('Process journal requires a private regular file')
  return openDatabase(path, {readOnly: !writable, allowExtension: false, timeout: 0})
}

const journalApplication = 0x42505243

// The native owner records output once. Acknowledgement changes a prefix and
// metadata in one transaction; it never serializes the unread suffix. This is
// host evidence, not another runtime History or authority to repeat a command.
export class OwnerJournal {
  readonly #db: DatabaseSync
  readonly #identity: OwnerIdentity
  readonly #writable: boolean
  #state: OwnerState | undefined
  private constructor(path: string, identity: OwnerIdentity, writable: boolean) {
    this.#identity = identity; this.#writable = writable
    const db = this.#db = ownerDatabase(path, writable)
    try {
      db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF')
      if (writable) db.exec(durableSync)
      const application = db.prepare('PRAGMA application_id').get()!.application_id
      if (writable && application === 0 && db.prepare('SELECT name FROM sqlite_schema').all().length === 0) {
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id=1), value TEXT NOT NULL);
          CREATE TABLE output (after INTEGER PRIMARY KEY, cursor INTEGER NOT NULL UNIQUE,
            stdout TEXT NOT NULL, stderr TEXT NOT NULL, ordered TEXT,
            CHECK (after>=0 AND cursor>after),
            CHECK (length(CAST(stdout AS BLOB))+length(CAST(stderr AS BLOB))<=${valuePageBytes}));
          PRAGMA application_id=${journalApplication}; PRAGMA user_version=1; COMMIT`)
      } else if (application !== journalApplication || db.prepare('PRAGMA user_version').get()!.user_version !== 1)
        throw new OwnerUnavailable('Unsupported process journal')
      if (writable) {
        if (db.prepare('PRAGMA journal_mode=WAL').get()!.journal_mode !== 'wal') throw new OwnerUnavailable('Process journal WAL unavailable')
      } else {
        db.exec('PRAGMA query_only=ON; BEGIN')
        const value = parseOwnerRecord(String(db.prepare('SELECT value FROM state WHERE id=1').get()?.value))
        if (!isObject(value) || !hasKeys(value, ['token', 'version', 'observation', 'offset', 'finished'], ['subject', 'failure', 'cleanupFailure']))
          throw new OwnerUnavailable('Unsupported process journal state')
        this.#state = ownerState(value, identity)
      }
    } catch (error) {db.close(); throw error}
  }
  static create(directory: string, identity: OwnerIdentity, signal = AbortSignal.timeout(ownerAllowance)): Promise<OwnerJournal> {
    return OwnerJournal.#connect(directory, identity, signal, true)
  }
  static async #connect(directory: string, identity: OwnerIdentity, signal?: AbortSignal, create = false): Promise<OwnerJournal> {
    const path = join(directory, 'journal.sqlite')
    const clock = new SystemClock()
    for (;;) {
      signal?.throwIfAborted()
      try {return new OwnerJournal(path, identity, create)}
      catch (error) {
        // WAL cleanup/recovery can exclude either kind of new connection. A
        // failed constructor closes its connection before waiting. Only this
        // admission is retried; committed observations and OS effects are not.
        if (!signal || (((error as {errcode?: number}).errcode ?? 0) & 0xff) !== 5) throw error
        await clock.wait(25, signal)
      }
    }
  }
  static open(directory: string, identity: OwnerIdentity, signal = AbortSignal.timeout(ownerAllowance)): Promise<OwnerJournal> {
    return OwnerJournal.#connect(directory, identity, signal)
  }
  static async readState(directory: string, identity: OwnerIdentity, access: 'read' | 'start' | 'inventory') {
    if (access !== 'start') {
      try {await lstat(join(directory, 'starting')); throw new OwnerUnavailable('Process owner admission is still pending')}
      catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
    }
    // Admission counts a busy journal as occupied. Only a reader of that
    // specific process should wait for its writer.
    const retained = await (access === 'inventory' ? this.#connect(directory, identity) : this.open(directory, identity))
    try {return retained.state} finally {retained.close()}
  }
  get state(): OwnerState {
    if (!this.#state) throw new OwnerUnavailable('Process journal has no committed observation')
    return this.#state
  }
  get cursor(): number {return this.#state?.observation.cursor ?? 0}
  write(state: OwnerState, pages: Iterable<OutputPage> = []): void {
    if (!this.#writable) throw new OwnerUnavailable('Process journal is read-only')
    state = ownerState(state, this.#identity)
    if (state.observation.stdout || state.observation.stderr || state.observation.output)
      throw new OwnerUnavailable('Process status cannot contain output pages')
    if (!state.observation.screen && (state.offset > state.observation.cursor || this.#state && state.offset !== this.#state.offset))
      throw new OwnerUnavailable('Only acknowledgement may advance the process journal prefix')
    const db = this.#db
    this.#commit(() => {
      if (!this.#state) db.exec('DELETE FROM output; DELETE FROM state')
      const insert = db.prepare('INSERT INTO output(after,cursor,stdout,stderr,ordered) VALUES (?,?,?,?,?)')
      let cursor = this.#state?.observation.cursor ?? state.offset
      for (const page of pages) {
        if (page.after !== cursor || page.cursor <= cursor) throw new OwnerUnavailable('Process journal output is not contiguous')
        insert.run(page.after, page.cursor, page.stdout, page.stderr, page.output ?? null)
        cursor = page.cursor
      }
      if (!state.observation.screen && cursor !== state.observation.cursor)
        throw new OwnerUnavailable('Process journal observation is ahead of its retained output')
      db.prepare('INSERT INTO state(id,value) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(state))
      return state
    })
  }
  read(after = this.state.offset): ProcessObservation {
    const {observation} = this.state
    this.#position(after)
    if (observation.screen) return observation
    let cursor = after, bytes = 0, stdout = '', stderr = '', ordered = ''
    for (const row of this.#db.prepare('SELECT * FROM output WHERE cursor>? ORDER BY cursor').iterate(after)) {
      if (Number(row.after) !== cursor) throw new Refusal('No retained output boundary at this cursor')
      const out = String(row.stdout), err = String(row.stderr), size = Buffer.byteLength(out) + Buffer.byteLength(err)
      if (bytes + size > valuePageBytes) break
      stdout += out; stderr += err; bytes += size; cursor = Number(row.cursor)
      if (observation.output !== undefined) {
        if (typeof row.ordered !== 'string') throw new OwnerUnavailable('Retained ordered output is missing')
        ordered += row.ordered
      }
    }
    if (cursor === after && cursor < observation.cursor) throw new OwnerUnavailable('Retained process output is incomplete')
    return {...observation, stdout, stderr, ...(observation.output === undefined ? {} : {output: ordered}), cursor, more: cursor < observation.cursor}
  }
  discard(after: number): void {
    if (!this.#writable) throw new OwnerUnavailable('Process journal is read-only')
    if (this.state.observation.screen) return
    this.#position(after)
    if (after === this.state.offset) return
    const state = {...this.state, offset: after}
    this.#commit(() => {
      this.#db.prepare('DELETE FROM output WHERE cursor<=?').run(after)
      this.#db.prepare('UPDATE state SET value=? WHERE id=1').run(JSON.stringify(state))
      return state
    })
  }
  #commit(change: () => OwnerState): void {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const state = change()
      this.#db.exec('COMMIT')
      this.#state = state
    } catch (error) {
      // SQLite can roll back FULL/IOERR/INTERRUPT itself. A redundant rollback
      // must not replace the original failure or publish the proposed state.
      if (this.#db.isTransaction) {
        try {this.#db.exec('ROLLBACK')}
        catch (rollback) {
          const failures = [error, rollback]
          try {this.#db.close()} catch (close) {failures.push(close)}
          throw new AggregateError(failures, 'Process journal rollback failed', {cause: error})
        }
      }
      throw error
    }
  }
  #position(after: number): void {
    const {observation, offset} = this.state
    if (!Number.isSafeInteger(after) || after < 0 || after > observation.cursor
      || !observation.screen && (after < offset || after !== observation.cursor && !this.#db.prepare('SELECT 1 FROM output WHERE after=?').get(after)))
      throw new Refusal('Invalid process output cursor')
  }
  close(): void {this.#db.close()}
}
