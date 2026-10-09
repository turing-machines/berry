// The SDK owns the wire protocol; existing component State owns original jobs.
import {GoogleGenAI, GenerateVideosOperation} from '@google/genai'
import {readFileSync} from 'node:fs'
import {parseYaml} from '../../utils/yaml.ts'

const catalog = parseYaml(readFileSync(new URL('./models.yaml', import.meta.url), 'utf8'))
const operationId = call => call.attempt?.id ?? call.id
export const origin = 'https://generativelanguage.googleapis.com'
export const models = Object.freeze(Object.fromEntries(Object.entries(catalog.models).map(([kind, value]) => [kind, value.id])))
export const tariffs = Object.freeze(Object.fromEntries(Object.entries(catalog.models).map(([kind, value]) => [kind, Object.freeze(value.rates)])))
export const pricing = Object.freeze({source: catalog.source, observed_at: catalog.observed_at})
if (Object.keys(models).sort().join(',') !== 'clip,image,music' || Object.values(models).some(id => typeof id !== 'string' || !/^[a-z0-9.-]+$/.test(id))
  || Object.values(tariffs).some(rates => !rates || Object.values(rates).some(rate => typeof rate !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(rate))))
  throw new Error('Invalid Gemini media declarations')
export const clipOperation = name => typeof name === 'string' && name.startsWith('models/' + models.clip + '/operations/')
  && /^[a-zA-Z0-9_-]+$/.test(name.slice(('models/' + models.clip + '/operations/').length))
export function downloadURL(uri) {
  const url = new URL(uri)
  if (url.origin !== origin || url.username || url.password || url.hash
    || !/^\/v1beta\/files\/[a-zA-Z0-9_-]+:download$/.test(url.pathname)
    || [...url.searchParams].some(([key, value]) => key !== 'alt' || value !== 'media')
    || url.searchParams.getAll('alt').length > 1) throw new Error('Unsupported provider download scope')
  url.searchParams.set('alt', 'media')
  return url
}
const bounded = async (response, limit) => {
  if (!response.body) throw new Error('Provider response has no body')
  const chunks = []; let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > limit) {await response.body.cancel().catch(() => {}); throw new Error('Provider response exceeds its allowance')}
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function imageQuantities(receipt) {
  const usage = receipt?.usageMetadata
  if (!usage) return undefined
  const {promptTokenCount: input, totalTokenCount: total} = usage
  // A terminal refusal with total == prompt supplies a complete zero-output
  // observation even when protobuf JSON omits its zero-valued output fields.
  const empty = Array.isArray(receipt.candidates) && receipt.candidates.length > 0
    && receipt.candidates.every(candidate => candidate.finishReason === 'PROHIBITED_CONTENT' && !candidate.content?.parts?.length)
    && total === input && !(usage.thoughtsTokenCount > 0)
  const output = usage.candidatesTokenCount ?? (empty ? 0 : undefined)
  const thoughts = usage.thoughtsTokenCount ?? 0, details = usage.candidatesTokensDetails ?? (empty ? [] : undefined)
  if (![input, output, total, thoughts].every(value => Number.isSafeInteger(value) && value >= 0)
    || total !== input + output + thoughts || !Array.isArray(details)) return undefined
  let image = 0, text = thoughts, sum = 0
  for (const part of details) {
    if (!Number.isSafeInteger(part.tokenCount) || part.tokenCount < 0) return undefined
    if (part.modality === 'IMAGE') image += part.tokenCount
    else if (part.modality === 'TEXT') text += part.tokenCount
    else return undefined
    sum += part.tokenCount
  }
  return sum === output ? {input: String(input), text: String(text), image: String(image)} : undefined
}

// A complete total can bound cost even when modality attribution is incomplete.
// These are simultaneous upper bounds, never reported or inferred quantities.
export function imageCeiling(receipt) {
  const usage = receipt?.usageMetadata
  if (!usage) return undefined
  const {promptTokenCount: input, candidatesTokenCount: output, totalTokenCount: total} = usage
  const thoughts = usage.thoughtsTokenCount ?? 0
  if (![input, output, total, thoughts].every(value => Number.isSafeInteger(value) && value >= 0)
    || total !== input + output + thoughts || (usage.toolUsePromptTokenCount ?? 0) !== 0
    || input > 131072 || output + thoughts > 32768) return undefined
  const details = usage.candidatesTokensDetails ?? []
  if (!Array.isArray(details) || details.some(part => !['IMAGE', 'TEXT'].includes(part.modality)
    || !Number.isSafeInteger(part.tokenCount) || part.tokenCount < 0)
    || details.reduce((sum, part) => sum + part.tokenCount, 0) > output) return undefined
  return {input: String(input), text: String(output + thoughts), image: String(output + thoughts)}
}

export class MediaProvider {
  constructor({state, retain, credential, saveBytes, send = fetch, wait}) {
    Object.assign(this, {state, retain, credential, saveBytes, send, wait})
  }
  async request(kind, input, signal, image) {
    const selected = await this.credential()
    const observing = kind === 'observe'
    let receipt, failure, dispatched = false
    // Bound and retain the original response before SDK normalization. The same
    // hook refuses redirects and a second dispatch even if SDK policy changes.
    const transport = async (url, init) => {
      signal.throwIfAborted()
      if (dispatched) throw new Error('SDK repeated a single-attempt request')
      dispatched = true
      const request = new Request(url, init)
      const destination = new URL(request.url)
      if (destination.origin !== origin || destination.username || destination.password || destination.hash
        || !destination.pathname.startsWith('/v1beta/')) throw new Error('Unexpected Gemini SDK endpoint')
      let response
      try {response = await this.send(request.url, {method: request.method, headers: request.headers,
        ...(request.method === 'POST' ? {body: await request.text()} : {}), redirect: 'error', signal})}
      catch {
        signal.throwIfAborted()
        failure = Object.assign(new Error(observing ? 'Reading the original provider operation failed'
          : 'Provider submission acknowledgement was lost; submission will not be repeated'), {retryable: observing})
        throw failure
      }
      const bytes = await bounded(response, response.ok ? 64 * 1024 * 1024 : 65536)
      if (!response.ok) {
        failure = Object.assign(new Error('Provider HTTP ' + response.status + ': '
          + bytes.toString('utf8').replaceAll(selected.value, '[credential]').slice(0, 2048)
          + '; original effects and charges remain unconfirmed'), {retryable: observing && [429, 500, 502, 503, 504].includes(response.status)})
        throw failure
      }
      receipt = JSON.parse(bytes.toString('utf8'))
      return new Response(bytes, {status: response.status, headers: response.headers})
    }
    const sdk = new GoogleGenAI({apiKey: selected.value, apiVersion: 'v1beta', httpOptions: {fetch: transport, retryOptions: {attempts: 1}}})
    try {
      if (kind === 'clip') await sdk.models.generateVideos({model: models.clip, source: {prompt: input.prompt,
        ...(image ? {image: {imageBytes: image.data, mimeType: image.mimeType}} : {})},
        config: {numberOfVideos: 1, durationSeconds: input.seconds, aspectRatio: '16:9', resolution: '720p', abortSignal: signal}})
      else if (kind === 'image') await sdk.models.generateContent({model: models.image,
        contents: [{role: 'user', parts: [{text: input.prompt}, ...(image ? [{inlineData: image}] : [])]}],
        config: {candidateCount: 1, maxOutputTokens: 8192, responseModalities: ['IMAGE'], imageConfig: {aspectRatio: '16:9', imageSize: '1K'}, abortSignal: signal}})
      else if (kind === 'music') await sdk.interactions.create({model: models.music, input: input.prompt, response_format: {type: 'audio'}}, {signal, maxRetries: 0})
      else if (observing) await sdk.operations.getVideosOperation({operation: Object.assign(new GenerateVideosOperation(), {name: input}), config: {abortSignal: signal}})
      else throw new Error('Unsupported media operation')
    } catch {
      signal.throwIfAborted()
      // SDK errors can carry a request, headers and credentials. Only our bounded
      // sanitized observation may cross the Tool/History boundary.
      throw failure ?? new Error('Provider response was incomplete or invalid; submission will not be repeated')
    }
    if (!receipt) throw new Error('Provider returned no original receipt')
    return receipt
  }
  async write(call, value) {
    const before = await this.state.get('generations', operationId(call))
    return this.state.set('generations', operationId(call), before.version,
      {...(before.value?.observations ? {observations: before.value.observations} : {}), ...value})
  }
  async execute(kind, input, call, image) {
    const previous = await this.state.get('generations', operationId(call))
    if (previous.value !== null) throw new Error('This generation already has a dispatch record; use original-call recovery')
    call.signal.throwIfAborted()
    await this.state.set('generations', operationId(call), previous.version, {kind, input, phase: 'dispatching'})
    if (kind === 'clip') {
      const operation = await this.request('clip', input, call.signal, image)
      if (!clipOperation(operation.name))
        throw new Error('Provider did not return a supported exact operation name; submission will not be repeated')
      await this.write(call, {kind, input, phase: 'submitted', operation: operation.name})
      return this.observeClip(input, call, operation.name)
    }
    const response = await this.request(kind, input, call.signal, image)
    // Replace bytes by retained file references before admitting the receipt.
    // The original counters, candidate status and response identity stay intact.
    const assets = []
    if (kind === 'image') {
      for (const candidate of response.candidates ?? []) for (const part of candidate.content?.parts ?? []) {
        if (part.inlineData?.data) {
          const retained = await this.saveInline(part.inlineData.data, part.inlineData.mimeType, 'image.png', call)
          assets.push(retained); part.inlineData = {mimeType: part.inlineData.mimeType, file: retained.file}
        }
      }
    } else {
      for (const step of response.steps ?? []) for (const part of step.type === 'model_output' ? step.content ?? [] : []) {
        if (part.type === 'audio' && part.data) {
          const retained = await this.saveInline(part.data, part.mime_type ?? 'audio/mpeg', 'music.mp3', call)
          assets.push(retained); delete part.data; part.file = retained.file
        }
      }
    }
    const receipt = {$ref: await this.retain(response)}
    const quantities = kind === 'image' ? imageQuantities(response) : assets.length === 1 ? {songs: '1'} : undefined
    const ceiling = kind === 'image' && !quantities ? imageCeiling(response) : undefined
    const result = {isError: assets.length !== 1, content: {kind, model: models[kind], assets, receipt,
      ...(quantities ? {billing: {quantities, receipt}} : {billingUnknown: true, ...(ceiling ? {billing: {ceiling, receipt}} : {})})}}
    await this.write(call, {kind, input, phase: 'complete', result})
    return result
  }
  async saveInline(data, mimeType, filename, call) {
    if (typeof data !== 'string' || data.length > 48 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('Invalid provider media bytes')
    const bytes = Buffer.from(data, 'base64')
    if (!bytes.length || bytes.toString('base64') !== data) throw new Error('Invalid provider media encoding')
    if (!['image/png', 'image/jpeg', 'audio/mpeg', 'audio/mp3', 'audio/wav'].includes(mimeType)) throw new Error('Unsupported provider media type')
    return this.saveBytes((async function* () {yield bytes})(), {mediaType: mimeType, filename}, call.signal)
  }
  async finishClip(input, call, name) {
    for (;;) {
      call.signal.throwIfAborted()
      const operation = await this.request('observe', name, call.signal)
      if (operation.name !== name) throw new Error('Provider observation changed the accepted operation identity')
      if (!operation.done) {await this.wait(10000, call.signal); continue}
      if (operation.done === true && operation.response === undefined && Number.isSafeInteger(operation.error?.code) && operation.error.code > 0) {
        const receipt = {$ref: await this.retain(operation)}
        // The published Veo tariff charges successful generation only. This
        // original terminal failure proves zero generated seconds; transport
        // loss, malformed envelopes and download failures do not.
        const result = {isError: true, content: {kind: 'clip', operation: name, receipt,
          ...(catalog.models.clip.failure_billing === 'successful_video_only'
            ? {billing: {quantities: {seconds: '0'}, receipt}} : {billingUnknown: true})},
          ...(operation.error.code === 14 ? {retry: {kind: 'transient'}} : {})}
        await this.write(call, {kind: 'clip', input, operation: name, phase: 'complete', result})
        return result
      }
      const samples = operation.response?.generateVideoResponse?.generatedSamples
      if (operation.done !== true || operation.error !== undefined || !Array.isArray(samples) || samples.length !== 1 || !samples[0]?.video?.uri) {
        const receipt = {$ref: await this.retain(operation)}
        // A terminal failure is observed, but no unverified zero-cost claim follows.
        const result = {isError: true, content: {kind: 'clip', operation: name, receipt, billingUnknown: true}}
        await this.write(call, {kind: 'clip', input, operation: name, phase: 'complete', result})
        return result
      }
      const receipt = {$ref: await this.retain(operation)}
      await this.write(call, {kind: 'clip', input, phase: 'generated', operation: name, receipt})
      const url = downloadURL(samples[0].video.uri)
      const selected = await this.credential()
      let download
      try {download = await this.send(url, {headers: {'x-goog-api-key': selected.value}, redirect: 'error', signal: call.signal})}
      catch {call.signal.throwIfAborted(); throw Object.assign(new Error('Original video download transport failed'), {retryable: true})}
      if (!download.ok || !download.body) throw Object.assign(new Error('Original video download is unavailable; generation will not be repeated'),
        {retryable: [429, 500, 502, 503, 504].includes(download.status)})
      let bytes = 0
      const source = async function* () {for await (const chunk of download.body) {
        bytes += chunk.length
        if (bytes > 256 * 1024 * 1024) throw new Error('Video download exceeds 256 MiB')
        yield chunk
      }}
      const asset = await this.saveBytes(source(), {mediaType: 'video/mp4', filename: 'clip.mp4'}, call.signal)
      const result = {isError: false, content: {kind: 'clip', model: models.clip, operation: name, assets: [asset], receipt,
        billing: {quantities: {seconds: String(input.seconds)}, receipt}}}
      await this.write(call, {kind: 'clip', input, operation: name, phase: 'complete', result})
      return result
    }
  }
  async observeClip(input, call, name) {
    try {return await this.finishClip(input, call, name)}
    catch (error) {
      call.signal.throwIfAborted()
      const before = await this.state.get('generations', operationId(call))
      const job = {...before.value, kind: 'clip', input, operation: name,
        phase: before.value?.phase ?? 'submitted',
        observations: [...(before.value?.observations ?? []), {attempt: call.attempt?.number ?? 0, error: String(error.message)}]}
      await this.write(call, job)
      return {isError: true, content: {kind: 'clip', operation: name, job: {$ref: await this.retain(job)},
        error: String(error.message), billingUnknown: true},
        ...(error.retryable ? {retry: {kind: 'transient', mode: 'recover'}} : {})}
    }
  }
  async recover(kind, input, call) {
    const {value} = await this.state.get('generations', operationId(call))
    if (!value || value.kind !== kind || JSON.stringify(value.input) !== JSON.stringify(input)) return undefined
    if (value.phase === 'complete') return value.result
    if (kind === 'clip' && value.operation) return this.observeClip(input, call, value.operation)
    return undefined
  }
}
