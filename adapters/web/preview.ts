import {hasKeys, isObject} from '../../utils/object.ts'
import type {WebReader} from '../http/client.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {LinkPreview} from './link-preview.ts'
import {LinkPreviews} from './link-previews.ts'
import {setTimeout as wait} from 'node:timers/promises'

export class LinkPreviewChannel {
  readonly name = 'link-previews'
  readonly #previews: LinkPreviews
  constructor(http: WebReader) {this.#previews = new LinkPreviews(http)}
  async read(signal: AbortSignal, parameters?: Value): Promise<Value> {
    if (parameters === undefined) return {available: true}
    if (!isObject(parameters) || !hasKeys(parameters, ['url']) || typeof parameters.url !== 'string') throw new Error('Expected preview URL')
    return this.#previews.read(parameters.url, signal)
  }
  async *subscribe(signal: AbortSignal, parameters?: Value): AsyncIterable<Value> {
    do {
      const value = await this.read(signal, parameters)
      yield value
      if (parameters === undefined) return
      await wait(Math.max(1, (value as LinkPreview).expiresAt - Date.now()), undefined, {signal})
    } while (!signal.aborted)
  }
  async send(): Promise<Value> {
    throw new Error('Link previews do not accept commands')
  }
  async close(): Promise<void> {this.#previews.close()}
}
