import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Api} from '../clients/shared/api.ts'
import {hostedConnection} from '../clients/shared/connection.ts'

const scope = {origin: 'https://cloud.example.test', accountId: randomUUID(), machineId: randomUUID()}
const access = (token: string) => ({contract: 'berry-hosted-connection-v1', ...scope, token, expiresAt: Date.now() + 299000})
const encode = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))

test('hosted observations select SSE without periodic resource reads', async () => {
  const paths: string[] = [], released = Promise.withResolvers<void>()
  const api = new Api(hostedConnection(access('bha1.original'), scope), async (url, init) => {
    paths.push(new URL(String(url)).pathname)
    assert.equal(init?.method, 'GET')
    return new Response(new ReadableStream({start(controller) {controller.enqueue(encode('event: resources/account\ndata: {"ready":true}\n\n'))},
      cancel() {released.resolve()}}), {headers: {'content-type': 'text/event-stream'}})
  })
  const stream = api.observe('account', AbortSignal.timeout(5000))
  assert.deepEqual((await stream.next()).value, {ready: true})
  await stream.return(undefined)
  assert.deepEqual(paths, [`/api/services/machines/v1/machines/${scope.machineId}/proxy/observations`])
  await released.promise
})

test('credential rotation resumes the delivered port cursor and discards an old partial frame', async () => {
  const requests: {path: string; method?: string; authorization: string | null}[] = []
  let reads = 0
  const page = (sequence: number, outcome: unknown = null) => ({cursor: sequence, more: false, outcome,
    records: [{sequence, at: sequence, id: 'message-' + sequence, direction: 'output', kind: 'message', content: 'value-' + sequence}]})
  const api = new Api(hostedConnection(access('bha1.original'), scope), async (url, init) => {
    const path = new URL(String(url)).pathname + new URL(String(url)).search
    requests.push({path, method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization')})
    if (init?.method === 'POST') {
      assert.deepEqual(JSON.parse(String(init.body)), {action: 'machine-access', id: scope.machineId})
      return Response.json(access('bha1.replacement'))
    }
    const first = reads++ === 0
    assert.equal(new URL(String(url)).searchParams.get('after'), first ? '0' : '1')
    return new Response(new ReadableStream({start(controller) {
      const value = first ? page(1) : page(2, {status: 'completed', content: 'done'})
      controller.enqueue(encode(`id: ${value.cursor}\ndata: ${JSON.stringify(value)}\n\n` + (first ? 'id: 2\ndata: {"unfinished":' : '')))
      if (first) init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason), {once: true})
      else controller.close()
    }}), {headers: {'content-type': 'text/event-stream'}})
  })
  const signal = AbortSignal.timeout(5000), stream = api.subscribe('retained/execution', 0, signal)
  assert.equal((await stream.next()).value!.cursor, 1)
  const next = stream.next()
  await api.renewHosted(signal)
  const resumed = await next
  assert.equal(resumed.value!.cursor, 2)
  assert.equal((await stream.next()).done, true)
  assert.equal(requests.filter(request => request.method === 'POST').length, 1)
  assert.deepEqual(requests.filter(request => request.method === 'GET').map(request => request.authorization),
    ['Bearer bha1.original', 'Bearer bha1.replacement'])
})

test('caller cancellation during credential rotation never reopens its observation', async () => {
  let reads = 0
  const cancel = new AbortController()
  const api = new Api(hostedConnection(access('bha1.original'), scope), async (_url, init) => {
    if (init?.method === 'POST') {cancel.abort(new Error('View closed')); return Response.json(access('bha1.replacement'))}
    reads++
    return new Response(new ReadableStream({start(controller) {
      controller.enqueue(encode('event: resources/account\ndata: {}\n\n'))
      init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason), {once: true})
    }}), {headers: {'content-type': 'text/event-stream'}})
  })
  const stream = api.observe('account', cancel.signal)
  await stream.next()
  const next = stream.next()
  await api.renewHosted(AbortSignal.timeout(5000))
  await assert.rejects(next, /View closed/)
  assert.equal(reads, 1)
})
