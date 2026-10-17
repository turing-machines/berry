import {watch, type FSWatcher} from 'node:fs'
import {sep} from 'node:path'
import {address, type Json} from '../../machine/memory/value.ts'
import type {HostChannel} from '../../server/channel.ts'
import {Refusal, type Workspace} from '../../adapters/workspace/workspace.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Files the viewer shows as images, audio and video, named by their extension.
const media: Readonly<Record<string, string>> = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime'}

type Observer = (path: string | undefined, failure?: unknown) => void

// The owner's read-only view of the workspace files agents write: the project
// as it is on disk now. Reading records, retains and changes nothing.
export class WorkspaceView implements HostChannel {
  static readonly profile = 'workspace-v1'
  static readonly limit = 1000
  static readonly mediaBytes = 16_777_216
  static readonly textBytes = 1_048_576
  static readonly rangeBytes = 4_194_304
  // An observer that falls this many paths behind is told that everything changed.
  static readonly changes = 256
  readonly name: string
  readonly #workspace: Workspace
  readonly #observers = new Set<Observer>()
  #watcher: FSWatcher | undefined

  constructor(component: string, workspace: Workspace) {
    this.name = 'workspace-' + address({component, channel: 'berry.workspace'}).slice(7, 60)
    this.#workspace = workspace
  }

  read(signal: AbortSignal): Promise<Json> {return this.#list('.', signal)}

  async send(value: Json, signal: AbortSignal): Promise<Json> {
    const operation = isObject(value) ? value.operation : undefined
    if (operation === 'range') {
      // Any file reaches the viewer part by part; a part is bounded, the file is not.
      const range = value as {path?: unknown; offset?: unknown; length?: unknown}
      if (!hasKeys(value, ['operation', 'path', 'offset', 'length']) || typeof range.path !== 'string'
        || !Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.length) || Number(range.length) < 1) throw new Refusal('Expected path, offset and length')
      const part = await this.#workspace.range(range.path, Number(range.offset), Math.min(Number(range.length), WorkspaceView.rangeBytes), signal)
      return {path: range.path, offset: Number(range.offset), raw: part.bytes.toString('base64'), size: part.size, modified: part.modified}
    }
    if (!hasKeys(value, ['operation', 'path']) || typeof (value as {path: unknown}).path !== 'string') throw new Refusal('Expected operation and path')
    const {path} = value as {path: string}
    if (operation === 'list') return this.#list(path, signal)
    if (operation !== 'read') throw new Refusal('Unknown workspace view operation')
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase(), mediaType = name.includes('.') ? media[name.slice(name.lastIndexOf('.') + 1)] : undefined
    // A file the viewer cannot show is an answer about that file.
    try {
      if (mediaType) {
        // Larger media is read by its parts rather than in this one answer.
        const {size} = await this.#workspace.range(path, 0, 0, signal)
        if (size > WorkspaceView.mediaBytes) return {path, mediaType, bytes: size, ranged: true}
        const file = await this.#workspace.bytes(path, signal, WorkspaceView.mediaBytes)
        return {path, mediaType, raw: file.content.toString('base64'), bytes: file.bytes}
      }
      // Text shows from its start; a longer file says so and is read by its parts.
      const head = await this.#workspace.range(path, 0, WorkspaceView.textBytes, signal), truncated = head.size > head.bytes.length
      if (head.bytes.includes(0)) throw new Refusal('Binary files are not supported')
      let text: string
      try {text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(head.bytes, {stream: truncated})}
      catch {throw new Refusal('File is not valid UTF-8')}
      return {path, text, bytes: head.size, ...(truncated ? {truncated: true} : {})}
    } catch (error) {
      if (error instanceof Refusal) return {path, refused: error.message}
      throw error
    }
  }

  async #list(path: string, signal: AbortSignal): Promise<Json> {
    const {entries, truncated} = await this.#workspace.list(path, WorkspaceView.limit, signal)
    return {path, entries, truncated}
  }

  // The paths that changed since the observer's previous answer. The first
  // answer is the whole workspace: it covers whatever changed before it joined.
  async *subscribe(signal: AbortSignal): AsyncIterable<Json> {
    signal.throwIfAborted()
    let pending = new Set(['.']), failure: {cause: unknown} | undefined, wake: (() => void) | undefined
    const observer: Observer = (path, cause) => {
      if (cause !== undefined) failure ??= {cause}
      else if (path === undefined || pending.size >= WorkspaceView.changes) pending = new Set(['.'])
      else if (!pending.has('.')) pending.add(path)
      wake?.()
    }
    const abort = () => wake?.()
    signal.addEventListener('abort', abort, {once: true})
    this.#observe(observer)
    try {
      for (;;) {
        signal.throwIfAborted()
        if (failure) throw failure.cause
        if (!pending.size) {await new Promise<void>(resolve => {wake = resolve}); continue}
        const changes = [...pending]
        pending = new Set()
        yield {changes}
      }
    } finally {
      signal.removeEventListener('abort', abort)
      this.#observers.delete(observer)
      if (!this.#observers.size) {this.#watcher?.close(); this.#watcher = undefined}
    }
  }

  // One watcher serves every observer while any is present.
  #observe(observer: Observer): void {
    this.#observers.add(observer)
    if (this.#watcher) return
    let watcher: FSWatcher
    try {
      watcher = watch(this.#workspace.root, {recursive: true, persistent: false}, (_event, file) => {
        const path = file ? file.split(sep).join('/') : undefined
        for (const each of this.#observers) each(path)
      })
    } catch (error) {observer(undefined, error); return}
    this.#watcher = watcher
    watcher.on('error', error => {
      if (this.#watcher === watcher) this.#watcher = undefined
      watcher.close()
      for (const each of this.#observers) each(undefined, error)
    })
  }
}
