import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {retainFile} from '../machine/files.ts'
import type {Json} from '../machine/memory/value.ts'
import {Usage} from '../machine/usage.ts'
import type {Tool} from '../machine/control/tool.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import type {Binding} from '../machine/control/step.ts'
import {TestClock, RetryClock} from './helpers.ts'
import {setTimeout} from 'node:timers/promises'

const invoke: Binding = {id: 'main', version: 'one', definition: {name: 'main', description: 'Use a supplied resource'},
  step: ({state, results}) => state === null ? {state: 'waiting', consume: [], calls: [{target: 'clip', args: {prompt: 'City', seconds: 6}}]}
    : {state, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome}}
const clipTool = (provider: InstanceType<typeof MediaProvider>): Tool => ({definition: {name: 'clip', description: 'Qualified video resource'},
  metering: {descriptor: {currency: 'USD', source: 'Controlled tariff', observed_at: '2026-10-09', rates: tariffs.clip, reservation: 'ceiling'},
    estimate: () => ({seconds: '6'}), measure: result => (result.content as any).billing
      ? {quantities: (result.content as any).billing.quantities, evidence: (result.content as any).billing.receipt} : undefined},
  execute: (args, call) => provider.execute('clip', args, call), recover: (args, call) => provider.recover('clip', args, call)})
async function clipControl(history: History, provider: InstanceType<typeof MediaProvider>, clock: TestClock = new RetryClock()) {
  const usage = new Usage(new State(history), 0, '2')
  const control = await Control.open(history, new Bindings([invoke, usage.bindTool({id: 'clip', version: 'one', tool: clipTool(provider)})]), clock, 2)
  const id = await control.start('main', undefined, ['clip'], {calls: 20, steps: 10, concurrency: 2, deadline: 100000})
  return {control, usage, id}
}

const {MediaProvider, imageQuantities, imageCeiling, tariffs, downloadURL} = await import(new URL('../components/gemini-media/provider.mjs', import.meta.url).href)
const name = 'models/veo-3.1-fast-generate-preview/operations/original'
const json = (value: Json) => Response.json(value)

for (const kind of ['image', 'music'] as const) for (const failure of [false, true]) test(`the official SDK ${kind} profile retains original receipts with single dispatch: failure ${failure}`, async t => {
  const history = await History.open(new MemoryStore(), () => 'sdk-media'), state = new State(history)
  t.after(() => history.close())
  let posts = 0
  const media = Buffer.from('controlled-' + kind)
  const provider = new MediaProvider({state, retain: (value: Json) => history.retain(value), credential: async () => ({value: 'fixture-secret'}), wait: async () => {},
    saveBytes: async (source: AsyncIterable<Uint8Array>, metadata: {mediaType: string; filename: string}, signal: AbortSignal) => {
      assert.deepEqual(Buffer.concat(await Array.fromAsync(source)), media)
      return {file: (await retainFile(value => history.retain(value), (async function* () {yield media})(), metadata, signal)).file}
    }, send: async (url: string | URL, init: RequestInit) => {
      posts++; assert.equal(init.method, 'POST')
      const body = JSON.parse(String(init.body))
      if (kind === 'music') {
        assert.equal(String(url), 'https://generativelanguage.googleapis.com/v1beta/interactions')
        assert.deepEqual(body, {model: 'lyria-3.5', input: 'Original music', response_format: {type: 'audio'}})
      } else {
        assert.match(String(url), /models\/gemini-3\.1-flash-image:generateContent$/)
        assert.deepEqual(body.contents[0].parts[1], {inlineData: {data: 'AQID', mimeType: 'image/png'}})
      }
      if (failure) return new Response('Provider failure fixture-secret', {status: 503})
      return json(kind === 'music'
        ? {id: 'original-music', model: 'lyria-3.5', status: 'completed', steps: [{type: 'model_output', content: [{type: 'audio', mime_type: 'audio/mpeg', data: media.toString('base64')}]}]}
        : {responseId: 'original-image', candidates: [{content: {parts: [{inlineData: {mimeType: 'image/png', data: media.toString('base64')}}]}}],
          usageMetadata: {promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6, candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 2}]}})
    }})
  const call = {id: 'original', signal: AbortSignal.timeout(5000)}, input = {prompt: 'Original ' + kind}
  const result = provider.execute(kind, input, call, kind === 'image' ? {mimeType: 'image/png', data: 'AQID'} : undefined)
  if (failure) {
    await assert.rejects(result, error => {
      assert.match(String(error), /HTTP 503/); assert.doesNotMatch(String(error), /fixture-secret/); return true
    })
    assert.equal(await provider.recover(kind, input, call), undefined)
  } else {
    const outcome = await result
    assert.equal(outcome.isError, false)
    assert.equal(outcome.content.assets.length, 1)
    assert.deepEqual(await provider.recover(kind, input, call), outcome)
    assert.equal(outcome.content.billing.quantities[kind === 'music' ? 'songs' : 'image'], kind === 'music' ? '1' : '2')
  }
  assert.equal(posts, 1, 'Neither the SDK nor original-call recovery may repeat submission')
})

for (const fault of ['transport', '503', '403']) test(`Veo observes the exact accepted operation after ${fault} without repeating submission`, async t => {
  const history = await History.open(new MemoryStore(), () => 'video-observation'), state = new State(history)
  t.after(() => history.close())
  let posts = 0, reads = 0, downloads = 0
  const waits: number[] = []
  const provider = new MediaProvider({state, retain: (value: Json) => history.retain(value),
    credential: async () => ({value: 'fixture'}), wait: async (milliseconds: number) => {waits.push(milliseconds)},
    saveBytes: async () => ({file: {$ref: await history.retain('original-video')}}),
    send: async (url: string | URL, init: RequestInit) => {
      if (init.method === 'POST') {posts++; return json({name})}
      if (String(url).endsWith(name)) {
        reads++
        if (reads === 1) {
          if (fault === 'transport') throw Error('Connection reset')
          return new Response('Provider failure', {status: Number(fault)})
        }
        return json({name, done: true, response: {generateVideoResponse: {generatedSamples: [{video: {uri: 'https://generativelanguage.googleapis.com/v1beta/files/original:download'}}]}}})
      }
      downloads++; return new Response(new Uint8Array([1, 2, 3]))
    }})
  const {control, id} = await clipControl(history, provider)
  t.after(() => control.close())
  const result = await control.run(id), call = control.view(id).calls[0]!
  assert.equal(posts, 1)
  assert.equal(result.status, fault === '403' ? 'failed' : 'completed')
  assert.equal(reads, fault === '403' ? 1 : 2)
  assert.equal(downloads, fault === '403' ? 0 : 1)
  assert.deepEqual(waits, [], 'The component owns no failure retry timer')
  const held = (await state.get('generations', call.id)).value as any
  assert.equal(held.operation, name)
  assert.equal(held.observations.length, 1)
  if (fault === '403') assert.ok((result.content as any).job.$ref)
})

test('cancelling an observation retry retains its original operation and stops further reads', async t => {
  const history = await History.open(new MemoryStore(), () => 'video-cancel'), state = new State(history)
  t.after(() => history.close())
  let posts = 0, reads = 0
  const provider = new MediaProvider({state, retain: (value: Json) => history.retain(value), credential: async () => ({value: 'fixture'}),
    send: async (_url: string, input: RequestInit) => {
      if (input.method === 'POST') {posts++; return json({name})}
      reads++; throw Error('Transient transport')
    }, wait: async () => {throw new Error('The component must not wait on failed observation')}})
  const {control, id} = await clipControl(history, provider, new TestClock())
  t.after(() => control.close())
  const running = control.run(id)
  for (let i = 0; i < 100 && !control.view(id).calls[0]?.retry; i++) await setTimeout(5)
  const call = control.view(id).calls[0]!
  assert.ok(call.retry)
  await control.cancel(id)
  assert.equal((await running).status, 'cancelled')
  assert.equal(posts, 1); assert.equal(reads, 1)
  assert.equal(((await state.get('generations', call.id)).value as any).operation, name)
  assert.equal(control.unresolvedCalls.length, 1, 'Ending observation does not establish a remote outcome')
  await control.reconcile(call.id, 'The controlled original job was independently stopped')
  assert.equal(control.unresolvedCalls.length, 0)
  assert.equal(control.view(id).calls[0]!.outcome!.status, 'cancelled')
})

test('video collection observes one original remote job without resubmission or rewriting its ended accounting', async t => {
  const store = new MemoryStore()
  let history = await History.open(store, () => 'video-job'), state = new State(history)
  t.after(() => history.close())
  const retain = (value: Json) => history.retain(value)
  const saveBytes = async (bytes: AsyncIterable<Uint8Array>, metadata: {mediaType: string; filename: string}, signal: AbortSignal) => {
    const {file} = await retainFile(retain, bytes, metadata, signal)
    return {file}
  }
  let posts = 0, downloads = 0, ready = false
  const send = async (url: string | URL, request: RequestInit) => {
    assert.equal(new Headers(request.headers).get('x-goog-api-key'), 'fixture-credential')
    if (request.method === 'POST') {posts++; return json({name})}
    if (String(url).endsWith('/' + name)) {
      if (!ready) throw new Error('Connection lost after accepted submission')
      return json({name, done: true, response: {generateVideoResponse: {generatedSamples: [{video: {uri: 'https://generativelanguage.googleapis.com/v1beta/files/original:download?alt=media'}}]}}})
    }
    downloads++; return new Response(new Uint8Array([1, 2, 3]))
  }
  const make = () => new MediaProvider({state: {get: (collection: string, key: string) => state.get(collection, key),
    set: (collection: string, key: string, version: number, value: Json) => state.set(collection, key, version, value)},
    retain, saveBytes, send, credential: async () => ({value: 'fixture-credential'}), wait: async () => {}})
  let usage = new Usage(state, 0, '1')
  const input = {prompt: 'An original controlled scene', seconds: 6}
  const operation = (provider: InstanceType<typeof MediaProvider>): Tool => (usage.bindTool({id: 'video.clip', version: 'one', tool: {
    definition: {name: 'video.clip', description: 'Controlled video operation'},
    metering: {descriptor: {currency: 'USD', source: 'Controlled tariff', observed_at: '2026-10-09', rates: tariffs.clip}, estimate: () => ({seconds: '6'}),
      measure: result => (result.content as any).billing ? {quantities: (result.content as any).billing.quantities, evidence: (result.content as any).billing.receipt} : undefined},
    execute: (args, call) => provider.execute('clip', args, call), recover: (args, call) => provider.recover('clip', args, call),
  }}) as {tool: Tool}).tool
  const call = {id: 'original-call', signal: AbortSignal.timeout(10000)}
  const failed = await operation(make()).execute(input, call)
  assert.equal(failed.isError, true)
  assert.equal((failed.content as any).operation, name)
  assert.ok((failed.content as any).job.$ref)
  assert.equal(posts, 1)
  assert.equal((await usage.read() as any).uncovered, 1)
  const persisted = await Array.fromAsync(store.read())
  await history.close()
  history = await History.open(new MemoryStore(persisted), () => 'must-not-replace-origin')
  state = new State(history)
  usage = new Usage(state, 0, '1')
  assert.equal((await operation(make()).execute(input, {...call, id: 'new-call'})).isError, true)
  ready = true
  const collected = {...call, id: 'collect-original'}
  const result = await make().observeClip(input, collected, name)
  assert.equal(result?.isError, false)
  assert.equal(posts, 1); assert.equal(downloads, 1)
  assert.equal((await usage.read() as any).uncovered, 1)
  assert.equal((await operation(make()).recover!(input, call))?.isError, false, 'Only explicit original-operation recovery settles its original pending accounting')
  assert.equal((await usage.read() as any).uncovered, 0)
  assert.deepEqual(await make().recover('clip', input, collected), result)
  assert.equal(downloads, 2)
})

test('the original Veo overload receipt retries through machine admission and charges only the successful generation', async t => {
  const history = await History.open(new MemoryStore(), () => 'veo-overload'), state = new State(history)
  t.after(() => history.close())
  let posts = 0
  const originalFailure = {name, done: true, error: {code: 14,
    message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.'}}
  const provider = new MediaProvider({state, retain: (value: Json) => history.retain(value), credential: async () => ({value: 'fixture'}),
    wait: async () => {}, saveBytes: async () => ({file: {$ref: await history.retain('retained-video')}}),
    send: async (url: string | URL, init: RequestInit) => {
      if (init.method === 'POST') {posts++; return json({name: posts === 1 ? name : name + '-second'})}
      if (String(url).endsWith(name)) return json(originalFailure)
      if (String(url).endsWith(name + '-second')) return json({name: name + '-second', done: true,
        response: {generateVideoResponse: {generatedSamples: [{video: {uri: 'https://generativelanguage.googleapis.com/v1beta/files/original:download'}}]}}})
      return new Response(new Uint8Array([1, 2, 3]))
    }})
  const {control, usage, id} = await clipControl(history, provider)
  t.after(() => control.close())
  assert.equal((await control.run(id)).status, 'completed')
  assert.equal(posts, 2)
  const attempt = (await control.details(id)).calls[0]!.attempts![0]!
  assert.deepEqual(await history.value((attempt.outcome.content as any).receipt.$ref), originalFailure)
  const totals = await usage.read() as any
  assert.equal(totals.usd, '0.6'); assert.equal(totals.completed, 2)
  assert.equal(totals.unknown, 0); assert.equal(totals.stopped, false)
})

test('video download permits only the documented media query at the exact Google file endpoint', () => {
  const url = 'https://generativelanguage.googleapis.com/v1beta/files/original:download'
  assert.equal(downloadURL(url).href, url + '?alt=media')
  assert.equal(downloadURL(url + '?alt=media').href, url + '?alt=media')
  for (const invalid of [url + '?key=secret', url + '?alt=media&alt=media', url.replace('googleapis.com', 'example.com'), url.replace('files/', 'models/')])
    assert.throws(() => downloadURL(invalid), /download scope/)
})

test('a lost submission acknowledgement remains unknown and cannot create a replacement job', async t => {
  const history = await History.open(new MemoryStore(), () => 'video-unknown'), state = new State(history)
  t.after(() => history.close())
  let posts = 0
  const provider = new MediaProvider({state, credential: async () => ({value: 'fixture'}), send: async () => {posts++; throw new Error('Lost reply')}})
  const input = {prompt: 'Original', seconds: 4}, call = {id: 'lost', signal: AbortSignal.timeout(1000)}
  await assert.rejects(provider.execute('clip', input, call), /not be repeated/)
  assert.equal(await provider.recover('clip', input, call), undefined)
  await assert.rejects(provider.execute('clip', input, call), /dispatch record/)
  assert.equal(posts, 1)
})

test('image metering requires a complete original modality breakdown and keeps inconsistent counters unknown', () => {
  const usageMetadata = {promptTokenCount: 100, candidatesTokenCount: 1120, thoughtsTokenCount: 32, totalTokenCount: 1252,
    candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 1120}]}
  assert.deepEqual(imageQuantities({usageMetadata}), {input: '100', image: '1120', text: '32'})
  assert.equal(imageQuantities({usageMetadata: {...usageMetadata, totalTokenCount: 1400}}), undefined)
  assert.equal(imageQuantities({usageMetadata: {...usageMetadata, candidatesTokensDetails: []}}), undefined)
  // Original local trial: the image exists, but 319 candidate tokens have no
  // modality. Asset recovery must not fabricate a tariff category for them.
  assert.equal(imageQuantities({usageMetadata: {promptTokenCount: 221, candidatesTokenCount: 1439, totalTokenCount: 1660,
    candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 1120}]}}), undefined)
  assert.deepEqual(imageQuantities({candidates: [{content: {}, finishReason: 'PROHIBITED_CONTENT'}],
    usageMetadata: {promptTokenCount: 244, totalTokenCount: 244}}), {input: '244', image: '0', text: '0'})
  assert.equal(imageQuantities({candidates: [{content: {}, finishReason: 'PROHIBITED_CONTENT'}],
    usageMetadata: {promptTokenCount: 244, totalTokenCount: 300}}), undefined)
})

test('the original live image counters bound exposure without guessing the missing modality', () => {
  // Retained receipt c606ad49... from original-reference Windows trial 9CZeRl.
  const usageMetadata = {promptTokenCount: 200, candidatesTokenCount: 1391, totalTokenCount: 1591,
    candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 1120}]}
  assert.equal(imageQuantities({usageMetadata}), undefined)
  assert.deepEqual(imageCeiling({usageMetadata}), {input: '200', text: '1391', image: '1391'})
  for (const change of [{totalTokenCount: 1800}, {thoughtsTokenCount: 10}, {toolUsePromptTokenCount: 1},
    {candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 1400}]},
    {candidatesTokensDetails: [{modality: 'AUDIO', tokenCount: 1}]}])
    assert.equal(imageCeiling({usageMetadata: {...usageMetadata, ...change}}), undefined)
})
