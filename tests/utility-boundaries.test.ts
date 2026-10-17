import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import type {IncomingMessage} from 'node:http'
import {UIOutbox} from '../clients/app/src/ui-outbox.ts'
import {body} from '../server/request.ts'
import {compose} from '../composition/compose.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {downloadTool} from '../components/web/download.ts'
import {webTools} from '../components/web/tools.ts'
import {fileBytes, readFile} from '../machine/files.ts'
import type {Json} from '../machine/memory/value.ts'
import {Api} from '../clients/shared/api.ts'

for (const kind of ['sparse array', 'hidden field', 'accessor'] as const) test(`UI admission rejects ${kind} without evaluating or dispatching it`, async () => {
  let reads = 0, writes = 0, sends = 0
  let saved: string | null = null
  const value = kind === 'sparse array' ? new Array(1) : kind === 'hidden field'
    ? Object.defineProperty({visible: true}, 'hidden', {value: 'lost'})
    : Object.defineProperty({}, 'value', {enumerable: true, get() {reads++; return 'effect'}})
  const box = new UIOutbox({change: async (_key, update) => {writes++; saved = update(saved); return saved}},
    {machineId: 'controlled', generation: 0, source: {surface: `surface:${'a'.repeat(64)}`, revision: 1}},
    async () => {sends++; return {interactionId: 'one', executionId: 'one'}})
  await assert.rejects(box.submit('save', value as Json, 'one'), /JSON/)
  assert.deepEqual({reads, writes, sends}, {reads: 0, writes: 0, sends: 0})
})

test('HTTP JSON admission shares MIME parsing and refuses ambiguous parameters before reading', async () => {
  let reads = 0
  const request = (type: string) => Object.assign(Readable.from((async function* () {reads++; yield Buffer.from('{"exact":true}')} )()),
    {headers: {'content-type': type}}) as unknown as IncomingMessage
  assert.deepEqual(await body(request('Application/JSON; charset="utf-8"')), {exact: true})
  const before = reads
  await assert.rejects(body(request('application/json; charset=utf-8; CHARSET=latin1')), /Expected uncompressed application\/json/)
  assert.equal(reads, before)
})

test('retained downloads preserve MIME parameters and original text bytes', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const mediaType = 'Text/Plain; charset=windows-1251; profile="a;b"', bytes = Buffer.from([0xef, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
  const binding = downloadTool('web', {stream: async (url, _signal, receive) => receive({url, status: 200, headers: {'content-type': mediaType}}, (async function* () {yield bytes})())},
    new ComponentAccess(machine, new SystemClock(), 'web'))
  assert.ok('tool' in binding)
  const result = await binding.tool.execute({url: 'https://example.com/file.txt', filename: 'file.txt'}, {id: 'download', signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, false)
  const content = result.content as {file: {$ref: string}; mediaType: string}
  assert.equal(content.mediaType, mediaType)
  const manifest = readFile(await machine.value(content.file.$ref))
  assert.equal(manifest.mediaType, mediaType)
  assert.deepEqual(Buffer.concat(await Array.fromAsync(fileBytes({get: machine.value.bind(machine)}, manifest))), bytes)
})

test('web reading recognizes the same YAML text family as retained-file readers', async () => {
  const binding = webTools('web', {read: async url => ({url, status: 200, headers: {'content-type': 'Application/YAML; charset=utf-8'}, bytes: Buffer.from('title: retained text')})})[0]!
  assert.ok('tool' in binding)
  const result = await binding.tool.execute({url: 'https://example.com/data.yaml'}, {id: 'read', signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, false)
  assert.match(JSON.stringify(result.content), /title: retained text/)
})

test('inline HTTP media preserves the original charset alongside exact bytes', async () => {
  const mediaType = 'Text/Plain; charset=windows-1251', bytes = Buffer.from([0xef, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
  const binding = webTools('web', {read: async url => ({url, status: 200, headers: {'content-type': mediaType}, bytes})})[0]!
  assert.ok('tool' in binding)
  const result = await binding.tool.execute({url: 'https://example.com/file.txt', format: 'media'}, {id: 'inline', signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, false)
  assert.deepEqual((result.content as {parts: Json[]}).parts[1], {mediaType, raw: bytes.toString('base64')})
})

test('client event streams use exact MIME essence and release a refused response body', async () => {
  const connection = {url: 'http://127.0.0.1:8080', token: 'controlled-token-at-least-32-characters'}
  const api = new Api(connection, async () => new Response('event: resources/controlled\ndata: {"exact":true}\n\n', {headers: {'content-type': 'Text/Event-Stream; charset=utf-8'}}))
  const exact = api.observe('controlled', AbortSignal.timeout(5000))
  assert.deepEqual((await exact.next()).value, {exact: true})
  await exact.return(undefined)
  for (const type of ['text/event-stream-extra', 'text/event-stream; charset=utf-8; charset=latin1']) {
    let cancelled = 0
    const client = new Api(connection, async () => new Response(new ReadableStream({
      start(controller) {controller.enqueue(new TextEncoder().encode('event: resources/controlled\ndata: {"exact":true}\n\n'))}, cancel() {cancelled++},
    }), {headers: {'content-type': type}}))
    const events = client.observe('controlled', AbortSignal.timeout(5000))
    try {await assert.rejects(events.next(), /Machine observation is unavailable/)}
    finally {await events.return(undefined)}
    assert.equal(cancelled, 1)
  }
})
