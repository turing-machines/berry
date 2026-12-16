import {Content} from '../memory/content.ts'
import type {Value} from '../memory/value.ts'
import type {ByteSource, FileMetadata, FileReader, PreparedFile} from '../memory/file.ts'
import {isDigest} from '../memory/reference.ts'
import {CommitRefused, type Frame} from './store.ts'
import type {Logger} from '../../utils/log.ts'

type Save = (data: ByteSource, metadata: FileMetadata, signal: AbortSignal) => Promise<PreparedFile>
export type RecordedFiles = {root: string; open(ref: string, signal: AbortSignal): Promise<FileReader>}

export class RecordingUnavailable extends CommitRefused {}

// A host can checkpoint an external resource as opaque, immutable content.
// Its private pin stays outside the program's operands and observation grants.
export interface Recording {
  readonly pin: Value
  capture(save: Save, signal: AbortSignal, previous: string | null): Promise<{file: PreparedFile; accept(): void} | undefined>
}

export interface Recorder {
  required(body: Value, bindings: Iterable<string>): boolean
  start(body: Value, signal: AbortSignal): Promise<Recording>
  resume(pin: Value, files: RecordedFiles, signal: AbortSignal): Promise<Recording>
  fork(session: string, files: RecordedFiles, signal: AbortSignal): Promise<Recording>
  discard(session: string, pin: Value): Promise<void>
}

// The marker and its bytes are committed with the operation they describe.
// An unsafe boundary explicitly masks the preceding version.
export class RecordingJournal {
  readonly #source: Recording
  readonly #log: Logger | undefined
  readonly #running = new Set<string>()
  #root: string | undefined
  #available = false

  constructor(source: Recording, log?: Logger, root?: string, frames?: readonly Frame[]) {
    this.#source = source
    this.#log = log
    this.#root = root
    for (const frame of frames ?? []) if (frame.entity === 'call' && frame.status === 'running') this.#running.add(frame.id)
  }

  get pin() {return this.#source.pin}

  static saved(source: string, frames: readonly Frame[], branch: boolean) {
    const marker = frames.find(f => f.entity === 'recording' && f.id === source)
    if (!isDigest(marker?.content.value) || branch && marker!.status !== 'available') return
    return marker!.content.value
  }

  async prepare(id: string, frames: Frame[], boundary: boolean, claim: boolean, save: Save, signal: AbortSignal) {
    const running = new Set(this.#running)
    for (const frame of frames) {
      if (frame.entity !== 'call') continue
      if (frame.status === 'running') running.add(frame.id)
      else running.delete(frame.id)
    }
    const previous = this.#root
    let snapshot: Awaited<ReturnType<Recording['capture']>>
    let available = this.#available
    // The last running body can yield a private wait after an observable
    // event. Pin the first safe point while that public prefix is unchanged.
    if (boundary || claim || !available && this.#running.size && !running.size) {
      available = running.size === 0
      if (available && !(previous && claim)) {
        const operation = this.#log?.start('session.recording')
        try {
          snapshot = await this.#source.capture(save, signal, previous ?? null)
          if (!snapshot && !previous) throw new CommitRefused('Initial resource snapshot is missing')
          operation?.end('debug', {outcome: snapshot ? 'captured' : 'unchanged', bytes: snapshot?.file.part.bytes ?? 0})
        } catch (error) {
          operation?.end('warn', {outcome: 'unavailable'})
          signal.throwIfAborted()
          if (!previous) throw new RecordingUnavailable('Initial resource snapshot is unavailable', {cause: error})
          available = false
        }
      }
    }
    const root = snapshot?.file.content.ref ?? previous
    if (claim || root !== previous || available !== this.#available)
      frames.push({entity: 'recording', id, deadline: null, status: available ? 'available' : 'unavailable',
        content: new Content(root ?? null, 256)})
    const file = snapshot?.file
    return {file, discard: file && (() => file.discard().catch(() => {
      this.#log?.emit('warn', 'session.recording.discard', {outcome: 'unconfirmed'})
    })), accept: () => {
      snapshot?.accept()
      this.#root = root
      this.#available = available
      this.#running.clear()
      for (const key of running) this.#running.add(key)
    }}
  }
}
