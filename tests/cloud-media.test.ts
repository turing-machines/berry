import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {GatewayClient, type ChatSubmission, type MediaProfile, type OperationPage} from '@berry/cloud-client/gateway'
import {CloudMedia} from '../components/openrouter/cloud-media.ts'
import type {MediaGenerationDescriptor} from '../machine/models/descriptor.ts'
import {mediaInput} from '../machine/models/media.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {fileBytes, readFile, retainFile} from '../machine/files.ts'
import {enrollmentId} from './fixtures/cloud-model.ts'

const profile: MediaProfile = {profile: 'berry-cloud-media-v1', revision: 'sha256:' + 'c'.repeat(64), service: 'application-images',
  model: 'google/gemini-3-pro-image', rates: {image: '1000'}, operation: 'image-generation',
  settings: {type: 'object', properties: {aspect_ratio: {enum: ['1:1', '16:9']}}}, defaults: {aspect_ratio: '1:1'}, expiresAt: '2099-01-01T00:00:00.000Z'}
const settings = {...profile.settings, additionalProperties: false} as MediaGenerationDescriptor['settings']
const descriptor: MediaGenerationDescriptor = {connection: 'openrouter-nano-banana-pro', version: profile.revision, provider: 'openrouter', id: profile.model,
  operation: 'image-generation', input_modalities: ['text', 'image'], output_modalities: ['image'], interaction: 'request',
  settings, defaults: profile.defaults, input: mediaInput('image-generation', settings), pricing: null, funding: 'account-quota', source: 'controlled:cloud', observed_at: '2026-10-15'}

// Content as the machine retains it: base64 chunks and a manifest, by address.
function content() {
  const values = new Map<string, Json>()
  const retain = async (value: Json) => {const ref = address(value); values.set(ref, value); return ref}
  return {retain, memory: {get: async (ref: string) => values.get(ref)!}}
}

// Cloud as the published client sees it: an operation waits for its declared
// reference, then generates once and retains one output file.
function cloud(output: Buffer) {
  const accepted: ChatSubmission[] = [], uploaded = new Map<string, Buffer>(), digest = 'sha256:' + createHash('sha256').update(output).digest('hex')
  let generated = 0, inputs: {id: string; digest: string; bytes: number; mediaType: string}[] = []
  const outputFile = {id: '9d6f5a4e-6c1a-4f3e-9a51-0e8f2a4b7c11', digest, bytes: output.byteLength, mediaType: 'image/png'}
  const page = (request: ChatSubmission): OperationPage => {
    const complete = generated > 0
    const observations = complete ? [
      {sequence: 1, kind: 'transport' as const, providerId: null, detail: {status: 200, format: 'json'}, bodyBase64: ''},
      {sequence: 2, kind: 'result' as const, providerId: 'img-original', detail: {replayComplete: true, success: true, file: outputFile}, bodyBase64: ''}] : []
    return {contract: 'berry-cloud-operation-v1', enrollmentId, id: request.id,
      requestHash: 'sha256:' + createHash('sha256').update(JSON.stringify(['berry-cloud-chat-v1', request.id, request.periodId, request.serviceRevision, request.input])).digest('hex'),
      periodId: 'cf0e6d98-3ba5-4a42-8b8a-79ddc08f69e3', phase: complete ? 'dispatched' : 'reserved',
      credits: {reserved: '1000', charged: null}, after: observations.at(-1)?.sequence ?? 0, hasMore: false, observations}
  }
  const ready = () => inputs.every(file => uploaded.get(file.id)?.byteLength === file.bytes)
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname, method = init?.method ?? 'GET'
    if (method === 'POST' && path === '/api/services/models/v1/chat') {
      const request = JSON.parse(String(init!.body)) as ChatSubmission
      if (accepted.length && accepted[0]!.input !== request.input) return new Response(null, {status: 409})
      accepted.push(request)
      inputs = JSON.parse(request.input).references ?? []
      if (ready() && !generated) generated++
      return Response.json(page(request), {status: 202})
    }
    const files = /^\/api\/services\/operations\/v1\/operations\/([^/]+)\/files(?:\/([^/]+))?$/.exec(path)
    const operation = /^\/api\/services\/operations\/v1\/operations\/([^/]+)/.exec(path)?.[1]
    if (operation && operation !== accepted[0]?.id) return new Response(null, {status: 404})
    if (files && !files[2]) return Response.json({contract: 'berry-cloud-files-v1', enrollmentId, id: files[1], files: [
      ...inputs.map(file => ({...file, direction: 'input', receivedBytes: uploaded.get(file.id)?.byteLength ?? 0,
        complete: uploaded.get(file.id)?.byteLength === file.bytes, expiresAt: '2099-01-01T00:00:00.000Z'})),
      ...generated ? [{...outputFile, direction: 'output', receivedBytes: output.byteLength, complete: true, expiresAt: '2099-01-01T00:00:00.000Z'}] : []]})
    if (files && method === 'PUT') {uploaded.set(files[2]!, Buffer.from(init!.body as Uint8Array)); return new Response(null, {status: 204})}
    if (files) return new Response(new Uint8Array(output), {headers: {'content-type': 'application/octet-stream', 'content-length': String(output.byteLength),
      'x-berry-file-digest': digest, 'x-berry-file-offset': '0'}})
    if (/^\/api\/services\/operations\/v1\/operations\/[^/]+$/.test(path)) return Response.json(page(accepted[0]!))
    return new Response(null, {status: 404})
  }
  return {send, accepted, uploaded, generations: () => generated}
}

test('Cloud media uploads its reference, retains the generated file and recovers without another generation', async () => {
  const store = content(), image = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(4096)]), output = randomBytes(9000)
  const {file: reference} = await retainFile(store.retain, (async function* () {yield image})(), {mediaType: 'image/png', filename: 'reference.png'})
  const fake = cloud(output)
  const model = new CloudMedia(descriptor, profile, new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), fake.send),
    store.retain, {identity: 'controlled-cloud-account'})
  assert.equal(model.definition.name, 'openrouter-nano-banana-pro')
  const prepared = model.prepare({prompt: 'A lighthouse at dusk', reference, settings: {aspect_ratio: '16:9'}}, descriptor.defaults)
  const call = {id: 'machine/call/7/0', signal: AbortSignal.timeout(10_000), memory: store.memory} as Parameters<CloudMedia['execute']>[1]
  const result = await model.execute(prepared, call)
  assert.equal(result.isError, false, JSON.stringify(result.content))
  const content_ = result.content as {file: {$ref: string}; mediaType: string; sha256: string}
  const retained = readFile(await store.memory.get(content_.file.$ref))
  assert.ok(Buffer.concat(await Array.fromAsync(fileBytes(store.memory, retained))).equals(output))
  assert.equal(content_.mediaType, 'image/png')
  const sent = JSON.parse(fake.accepted[0]!.input)
  assert.equal(sent.prompt, 'A lighthouse at dusk'); assert.deepEqual(sent.settings, {aspect_ratio: '16:9'})
  assert.equal(sent.references[0].digest, readFile(await store.memory.get(reference.$ref)).sha256)
  assert.ok(fake.uploaded.get(sent.references[0].id)!.equals(image), 'The reference bytes are the declared input')
  const recovered = await model.recover!(prepared, call)
  assert.equal(recovered!.isError, false)
  assert.equal(fake.generations(), 1, 'Recovery submits the identical request and never generates again')
  assert.ok(fake.accepted.every(request => request.input === fake.accepted[0]!.input && request.id === fake.accepted[0]!.id))
  const posts = fake.accepted.length
  assert.equal(await model.recover!(prepared, {...call, id: 'machine/call/8/0'}), undefined, 'An operation Cloud never accepted is not recoverable')
  assert.equal(fake.accepted.length, posts, 'Recovery never creates an operation')
})

test('Cloud media refuses invalid inputs before any request and is unavailable without Content', () => {
  const fake = cloud(Buffer.alloc(1))
  const client = new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), fake.send)
  const model = new CloudMedia(descriptor, profile, client, async () => 'unused', {identity: 'controlled'})
  assert.throws(() => model.prepare({prompt: ''}, descriptor.defaults), /prompt/)
  assert.throws(() => model.prepare({prompt: 'x', settings: {aspect_ratio: '4:5'}}, descriptor.defaults))
  assert.match(new CloudMedia(descriptor, profile, client, undefined, {identity: 'controlled'}).unavailable!, /Content/)
  assert.equal(fake.accepted.length, 0)
})
