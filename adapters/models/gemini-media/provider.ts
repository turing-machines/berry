import {boundedResponse} from '../../http/bounded-response.ts'
import type {ModelAccess} from '../access.ts'
import type {MediaProfile} from './catalog.ts'
import {isObject} from '../../../utils/object.ts'

const origin = 'https://generativelanguage.googleapis.com'
export type MediaRequest = Readonly<{profile: MediaProfile; prompt: string; seconds: number; image?: {mimeType: string; data: string}}>
export const interactionId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,4096}$/.test(id)

// The SDK encodes the wire request. One invocation can send exactly one HTTP
// request. Retain the original JSON before the SDK normalizes usage and bytes.
export class GeminiMediaProvider {
  readonly #access: ModelAccess
  readonly #send: typeof fetch

  constructor(access: ModelAccess, send: typeof fetch) {this.#access = access; this.#send = send}

  async request(input: MediaRequest | string, signal: AbortSignal, beforeSend?: () => Promise<void>) {
    const key = await this.#access.key(signal)
    let receipt: unknown, dispatched = false, status: number | undefined
    const reading = typeof input === 'string'
    if (reading && !interactionId(input)) throw new Error('Invalid Gemini interaction identity')
    const path = reading ? '/v1beta/interactions/' + input : input.profile.kind === 'image'
      ? '/v1beta/models/' + input.profile.id + ':generateContent' : '/v1beta/interactions'
    const {GoogleGenAI} = await import('@google/genai')
    const sdk = new GoogleGenAI({apiKey: key, vertexai: false, apiVersion: 'v1beta', httpOptions: {baseUrl: origin, retryOptions: {attempts: 1},
      fetch: async (url, init) => {
        signal.throwIfAborted()
        const request = new Request(url, init), target = new URL(request.url)
        if (dispatched || target.origin !== origin || target.pathname !== path || target.username || target.password
          || target.hash || target.search !== (reading ? '?stream=false' : '') || request.method !== (reading ? 'GET' : 'POST')) throw new Error('Unexpected Gemini request')
        dispatched = true
        const body = reading ? undefined : await request.text()
        await beforeSend?.()
        signal.throwIfAborted()
        const headers = new Headers({'x-goog-api-key': key, 'content-type': 'application/json', accept: 'application/json'})
        const revision = request.headers.get('api-revision')
        if (revision) headers.set('api-revision', revision)
        const response = await this.#send(request.url, {method: request.method, headers, redirect: 'error', signal, ...(body !== undefined && {body})})
        status = response.status
        if (!response.ok || !response.body) {await response.body?.cancel(); throw new Error('Gemini request failed')}
        const bytes = await boundedResponse(response, 64 * 1024 * 1024, 'Gemini response exceeds the media allowance').arrayBuffer()
        receipt = JSON.parse(Buffer.from(bytes).toString('utf8'))
        return new Response(bytes, {headers: {'content-type': 'application/json'}})
      }}})
    try {
      if (reading) await sdk.interactions.get(input, {}, {signal, maxRetries: 0})
      else if (input.profile.kind === 'image') await sdk.models.generateContent({model: input.profile.id,
        contents: [{role: 'user', parts: [{text: input.prompt}, ...(input.image ? [{inlineData: input.image}] : [])]}],
        config: {candidateCount: 1, maxOutputTokens: input.profile.max_output_tokens!, responseModalities: ['IMAGE'], imageConfig: {aspectRatio: '16:9', imageSize: '1K'}, abortSignal: signal}})
      else if (input.profile.kind === 'clip') await sdk.interactions.create({model: input.profile.id, background: true, store: true,
        generation_config: {max_output_tokens: input.profile.max_output_tokens!},
        input: input.image ? [{type: 'image', data: input.image.data, mime_type: input.image.mimeType}, {type: 'text', text: input.prompt}] : input.prompt,
        response_format: {type: 'video', duration: input.seconds + 's', aspect_ratio: '16:9', resolution: '720p', delivery: 'inline'}}, {signal, maxRetries: 0})
      else await sdk.interactions.create({model: input.profile.id, input: input.prompt, response_format: {type: 'audio'}}, {signal, maxRetries: 0})
    } catch {
      signal.throwIfAborted()
      // An SDK error may contain the original key. Publish only the HTTP fact.
      throw new Error(status ? 'Gemini media HTTP ' + status + ' without a confirmed result' : 'Gemini media acknowledgement unavailable')
    }
    if (!isObject(receipt)) throw new Error('Missing original Gemini media receipt')
    return receipt
  }
}
