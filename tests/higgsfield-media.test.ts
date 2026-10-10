import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import {once} from 'node:events'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compose} from '../composition/compose.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {HiggsfieldAPIComponent} from '../components/higgsfield/api-component.ts'
import {HiggsfieldMedia} from '../components/higgsfield/media.ts'
import {fileBytes, readFile} from '../machine/files.ts'
import {modelCost} from '../machine/models/cost.ts'
import type {Tool} from '../machine/control/tool.ts'
import type {Json} from '../machine/memory/value.ts'

const requestId = 'a29bbece-1111-4444-9999-55cab44ccb55'
const input = {prompt: 'An original cinematic scene', settings: {duration: 5}}
async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-higgsfield-media-'))
  let machine = await compose(join(directory, 'history.sqlite'), [], 1)
  let received = 0, jobs = 0, polls = 0, downloads = 0, lose = false, downloadLoss = false, refuse = 0, observationStatus = 200, status = 'completed', accessible = true
  const retained = new Map<string, string>(), captured: Record<string, string>[] = []
  let origin = ''
  const receipt = () => ({request_id: requestId, status: 'queued', status_url: origin + `/requests/${requestId}/status`, cancel_url: origin + `/requests/${requestId}/cancel`})
  const handler = async (request: IncomingMessage, response: ServerResponse) => {
    const body = Buffer.concat(await Array.fromAsync(request)).toString(), key = String(request.headers['idempotency-key'])
    received++; captured.push({authorization: String(request.headers.authorization), key, body, path: request.url!})
    response.setHeader('content-type', 'application/json')
    if (refuse) {response.writeHead(refuse); response.end(JSON.stringify({detail: 'refused'})); return}
    assert.equal(request.method, 'POST'); assert.equal(request.url, '/bytedance/seedance-2.5/text-to-video')
    if (!retained.has(key)) {jobs++; retained.set(key, body)}
    else assert.equal(body, retained.get(key), 'Original body survives acknowledgement loss byte-for-byte')
    if (lose) {lose = false; request.socket.destroy(); return}
    response.end(JSON.stringify(receipt()))
  }
  const server = createServer((req, res) => {void handler(req, res).catch(error => {res.destroy(error)})})
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  const send: typeof fetch = async (url, init) => {
    if (String(url).startsWith(origin)) {
      assert.equal(init?.redirect, 'error'); assert.equal(new Headers(init?.headers).get('authorization'), 'Key api:secret'); polls++
      return Response.json({...receipt(), status, video: {url: 'https://media.higgsfield.test/result.mp4'}}, {status: observationStatus})
    }
    assert.equal(String(url), 'https://media.higgsfield.test/result.mp4')
    assert.equal(new Headers(init?.headers).has('authorization'), false); assert.equal(init?.redirect, 'error'); downloads++
    if (downloadLoss) {downloadLoss = false; throw Error('Lost original download')}
    return new Response('exact-original-video', {headers: {'content-type': 'Video/MP4; profile="original"'}})
  }
  const clock = new SystemClock(), stopped = new AbortController(), running = new Set<Promise<unknown>>()
  const descriptor = new HiggsfieldAPIComponent().describe().models.find(m => m.connection.endsWith('-seedance-2.5'))!
  const resource = () => new HiggsfieldMedia(descriptor, 'api:secret', {identity: 'retained-account', authorize: async () => {if (!accessible) throw Error('Credential changed')}},
    new ComponentAccess(machine, clock, 'higgsfield-api'), send, clock, stopped.signal, running, origin)
  const call = (id = 'original'): Parameters<Tool['execute']>[1] => ({id, signal: AbortSignal.timeout(10000)})
  t.after(async () => {stopped.abort(); await Promise.allSettled(running); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await machine.close(); await rm(directory, {recursive: true, force: true})})
  return {resource, call, descriptor, get machine() {return machine}, counts: () => ({received, jobs, polls, downloads}), captured,
    lose() {lose = true}, loseDownload() {downloadLoss = true}, refuse(code: number) {refuse = code}, refuseObservation(code: number) {observationStatus = code}, status(value: string) {status = value}, revoke() {accessible = false},
    async reopen() {await machine.close(); machine = await compose(join(directory, 'history.sqlite'), [], 1)}}
}

test('official Higgsfield SDK preserves one accepted intent across lost reply, restart and failed original download', async t => {
  const f = await setup(t); f.lose()
  const lost = await f.resource().execute(input, f.call())
  assert.equal(lost.retry?.mode, 'recover'); assert.deepEqual(f.counts(), {received: 1, jobs: 1, polls: 0, downloads: 0})
  await f.reopen(); f.loseDownload()
  const collecting = await f.resource().recover(input, f.call())
  assert.equal(collecting?.retry?.mode, 'recover'); assert.equal(f.counts().received, 2); assert.equal(f.counts().jobs, 1)
  assert.equal(f.captured[0]!.key, f.captured[1]!.key)
  await f.reopen()
  const result = await f.resource().recover(input, f.call())
  assert.equal(result?.isError, false, JSON.stringify({result, counts: f.counts()})); assert.equal(f.counts().received, 2); assert.equal(f.counts().polls, 1)
  const output = result!.content as any, manifest = readFile(await f.machine.value(output.file.$ref))
  assert.equal(manifest.mediaType, 'Video/MP4; profile="original"')
  assert.equal(Buffer.concat(await Array.fromAsync(fileBytes({get: f.machine.value.bind(f.machine)}, manifest))).toString(), 'exact-original-video')
  assert.equal(output.accounting.charge, 'not reported')
  assert.equal((modelCost(f.descriptor, null) as {basis?: string}).basis, 'account-quota')
  const before = f.counts()
  assert.deepEqual(await f.resource().recover(input, f.call()), result)
  assert.deepEqual(f.counts(), before, 'Reopening a completed result cannot dispatch, poll or download')
  assert.equal(JSON.stringify(result).includes('api:secret'), false)
})

test('mismatched recovery, changed credential and duplicate execute cannot replace or repeat an original generation', async t => {
  const f = await setup(t); f.lose()
  await f.resource().execute(input, f.call())
  assert.equal((await f.resource().recover({...input, prompt: 'changed'}, f.call()))?.isError, true)
  assert.equal((await f.resource().execute(input, f.call())).isError, true)
  f.revoke()
  await assert.rejects(f.resource().recover(input, f.call()), /Credential changed/)
  assert.equal(f.counts().received, 1); assert.equal(f.counts().jobs, 1)
})

test('Higgsfield authentication refusal has no SDK retry, and known failed jobs have no automatic replacement', async t => {
  const f = await setup(t); f.refuse(401)
  const refused = await f.resource().execute(input, f.call('refused'))
  assert.equal(refused.isError, true); assert.equal(refused.retry, undefined); assert.equal(f.counts().received, 1); assert.equal(f.counts().jobs, 0)
  f.refuse(0); f.status('failed')
  const failed = await f.resource().execute(input, f.call('failed'))
  assert.equal(failed.isError, true); assert.equal(failed.retry, undefined)
  const counts = f.counts()
  assert.deepEqual(await f.resource().recover(input, f.call('failed')), failed); assert.deepEqual(f.counts(), counts)
})

test('Higgsfield catalog refuses unsupported parameters before SDK submission', async t => {
  const f = await setup(t)
  for (const value of [{...input, settings: {duration: 31}}, {...input, reference: {$ref: 'unknown'}}, {...input, settings: {model: 'other'}}])
    await assert.rejects(f.resource().execute(value as Json, f.call()))
  assert.equal(f.counts().received, 0)
  const models = new HiggsfieldAPIComponent().describe().models
  assert.equal(models.length, 3)
  assert.ok(models.every(m => m.funding === 'account-quota' && m.pricing === null))
})

test('revoked access to an accepted Higgsfield job stops automatic observation retries', async t => {
  const f = await setup(t); f.refuseObservation(401)
  const result = await f.resource().execute(input, f.call())
  assert.equal(result.isError, true); assert.equal(result.retry, undefined)
  assert.deepEqual(f.counts(), {received: 1, jobs: 1, polls: 1, downloads: 0})
})
