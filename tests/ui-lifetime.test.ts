import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {EventEmitter} from 'node:events'
import {runInNewContext} from 'node:vm'
import {Api} from '../clients/shared/api.ts'
import {uiCatalogFixture} from './fixtures/ui-catalog.ts'
import {htmlRenderer} from '../composition/ui-renderers.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

test('document-exit release keeps its authenticated request alive without replaying writes', async () => {
  const requests: RequestInit[] = []
  const api = new Api({url: 'http://localhost:8080', token: 'x'.repeat(32)}, async (_url, input) => {
    requests.push(input!)
    return Response.json({closed: true})
  })
  const command = {operation: 'unmount', source: {surface: 'retained', revision: 'original'}, mount: 'this-document'}
  await api.resource('ui', AbortSignal.timeout(5000), command, {keepalive: true})
  await api.resource('ui', AbortSignal.timeout(5000), command)
  assert.equal(requests[0]!.keepalive, true)
  assert.equal(requests[1]!.keepalive, undefined)
  assert.equal(requests[0]!.body, JSON.stringify(command))
  assert.equal((requests[0]!.headers as Record<string, string>).authorization, 'Bearer ' + 'x'.repeat(32))
  let attempts = 0
  const refused = new Api(api.connection, async () => {attempts++; throw Error('Connection lost')})
  await assert.rejects(refused.resource('ui', AbortSignal.timeout(5000), command, {keepalive: true}))
  assert.equal(attempts, 1, 'Release does not add an implicit command retry policy')
})

test('retained card windows share a bounded host allowance and exact release frees only its own mount', async t => {
  const f = await uiCatalogFixture(new MemoryStore(), [htmlRenderer]); t.after(f.close)
  const shown = await f.publish({format: 'html', title: 'Card', fallback: 'Retained card', actions: [], document: '<p>Retained card</p>'})
  assert.equal(shown.outcome.status, 'completed')
  const revision = f.machine.revision
  const urls = await Promise.all(Array.from({length: 128}, (_, index) => f.ui.mount(shown.source, 'card-' + index)))
  await assert.rejects(f.ui.mount(shown.source, 'overflow'), /capacity/)
  await f.ui.unmount(shown.source, 'card-0')
  assert.match(await f.ui.mount(shown.source, 'replacement'), /^http:/)
  assert.equal((await fetch(urls[1]!)).status, 200, 'Releasing one view cannot close another')
  await assert.rejects(f.ui.mount(shown.source, 'still-bounded'), /capacity/)
  assert.equal(f.machine.revision, revision, 'Mount lifetime never rewrites History')
})

test('many retained desktop frames share one native failure listener and unsubscribe independently', async () => {
  const ipc = new EventEmitter(), seen: number[] = []
  let api!: {onFrameFailure(listener: (failure: unknown) => void): () => void}
  runInNewContext(await readFile(new URL('../clients/desktop/preload.cjs', import.meta.url), 'utf8'), {
    require: () => ({ipcRenderer: ipc, contextBridge: {exposeInMainWorld: (_name: string, value: typeof api) => {api = value}}}),
    Buffer, process: {platform: 'win32', isMainFrame: true, argv: ['--berry-view=' + Buffer.from('{"id":"fixture","dedicated":true}').toString('base64')]},
  })
  const close = Array.from({length: 48}, (_, index) => api.onFrameFailure(() => {seen.push(index)}))
  assert.equal(ipc.listenerCount('view:frame-failure'), 1)
  close[0]!(); ipc.emit('view:frame-failure', {}, {url: 'http://localhost/card', code: -1, message: 'Failed'})
  assert.deepEqual(seen, Array.from({length: 47}, (_, index) => index + 1))
  close.forEach(close => close()); seen.length = 0
  ipc.emit('view:frame-failure', {}, {})
  assert.deepEqual(seen, [])
})
