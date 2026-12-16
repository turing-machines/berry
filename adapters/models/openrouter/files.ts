import {hash, randomUUID} from 'node:crypto'
import {boundedResponse} from '../../http/bounded-response.ts'
import type {Logger} from '../../../utils/log.ts'
import {isObject} from '../../../utils/object.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import type {ModelAccess} from '../access.ts'
import {endpoint} from './client.ts'

type Image = {id: string; filename: string}
type Files = {images: Map<string, Promise<Image | undefined>>; credential?: string; disabled: boolean}

// Remote IDs are disposable transport operands. They never participate in
// history, prefix verification, or the authorization of a local file read.
export class OpenRouterFiles {
  readonly #send: typeof fetch
  readonly #key: ModelAccess['key']
  readonly #log: Logger | undefined

  constructor(send: typeof fetch, key: ModelAccess['key'], log?: Logger) {
    this.#send = send
    this.#key = key
    this.#log = log
  }

  async open(): Promise<Files> {return {images: new Map(), disabled: false}}

  async close(_session: string, files: Files | undefined, signal: AbortSignal) {
    if (!files?.images.size) return
    const key = await this.#key(signal).catch(() => undefined)
    const owner = key && hash('sha256', key) === files.credential
    const deleted = await Promise.allSettled([...files.images.values()].map(async pending => {
      const image = await pending
      if (!image) return
      if (!owner) throw new Error('File owner unavailable')
      const response = await this.#send(endpoint + '/files/' + encodeURIComponent(image.id), {
        method: 'DELETE', redirect: 'error', headers: {authorization: 'Bearer ' + key}, signal,
      })
      await response.body?.cancel()
      if (!response.ok && response.status !== 404) throw new Error('File deletion refused')
    }))
    const failures = deleted.filter(result => result.status === 'rejected').length
    this.#log?.emit(failures ? 'warn' : 'debug', 'generation.files.release', {count: deleted.length, failures})
  }

  async #upload(files: Files, key: string, type: string, raw: string, signal: AbortSignal): Promise<Image | undefined> {
    const filename = randomUUID() + (type === 'image/png' ? '.png' : '.jpg')
    const body = new FormData()
    body.append('file', new Blob([Buffer.from(raw, 'base64')], {type}), filename)
    try {
      // Join a dispatched upload even if this inference is cancelled. Its
      // successful receipt still belongs to the session for deletion.
      const response = await this.#send(endpoint + '/files', {method: 'POST', body, redirect: 'error',
        headers: {authorization: 'Bearer ' + key}, signal})
      const file: unknown = await boundedResponse(response, 16384, 'Invalid file receipt').json()
      if (response.ok && isObject(file) && file.filename === filename && typeof file.id === 'string' && /^[\w-]+$/.test(file.id)) {
        this.#log?.emit('debug', 'generation.files.upload', {outcome: 'completed'})
        return {id: file.id, filename}
      }
    } catch {}
    files.disabled = true
    this.#log?.emit('warn', 'generation.files.upload', {outcome: 'failed'})
  }

  async project(files: Files, messages: Value, key: string, signal: AbortSignal) {
    if (files.disabled || !Array.isArray(messages)) return
    const credential = hash('sha256', key)
    files.credential ??= credential
    if (files.credential !== credential) return
    const projected = [...messages]
    let deadline: AbortSignal | undefined
    let last: Record<string, Value> | undefined
    for (const [i, message] of messages.entries()) {
      if (!isObject(message) || message.role !== 'user' || !Array.isArray(message.content)) continue
      let content: Value[] | undefined
      for (const [j, part] of message.content.entries()) {
        if (!isObject(part) || part.type !== 'image_url' || !isObject(part.image_url) || typeof part.image_url.url !== 'string') continue
        const url = part.image_url.url
        const match = /^data:(image\/(?:png|jpeg));base64,/.exec(url)
        if (!match) continue
        signal.throwIfAborted()
        const digest = hash('sha256', url)
        let pending = files.images.get(digest)
        if (!pending) {
          deadline ??= AbortSignal.timeout(5000)
          if (deadline.aborted) return
          pending = this.#upload(files, key, match[1]!, url.slice(match[0].length), deadline)
          files.images.set(digest, pending)
        }
        const image = await pending
        if (!image) return
        last = {type: 'file', file: {file_id: image.id, filename: image.filename}}
        content ??= [...message.content]
        content[j] = last
      }
      if (content) projected[i] = {...message, content}
    }
    if (!last) return
    last.cache_control = {type: 'ephemeral'}
    return projected
  }
}
