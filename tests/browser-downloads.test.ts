import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {join, dirname, basename} from 'node:path'
import {tmpdir} from 'node:os'

test('guest downloads retain distinct paths, report outcomes and cannot configure another context', async () => {
  const {BrowserDownloads} = await import(new URL('../clients/desktop/browser-downloads.mjs', import.meta.url).href)
  const session = new EventEmitter(), events: {method: string; params: Record<string, unknown>}[] = []
  const owner = {frameId: 'frame'}, page = {}
  const downloads = new BrowserDownloads(session, (event: typeof events[number]) => events.push(event), (candidate: unknown) => candidate === page ? owner : undefined)
  const policy = {behavior: 'allowAndName', eventsEnabled: true, downloadPath: join(tmpdir(), 'managed-downloads')}
  for (const patch of [{browserContextId: 'another'}, {behavior: 'allow'}, {downloadPath: '../outside'}, {eventsEnabled: false}]) {
    assert.throws(() => downloads.configure({...policy, ...patch}), /Only managed downloads/)
  }
  class Item extends EventEmitter {
    saved: string | undefined
    getURL() {return 'https://example.test/file'}
    getFilename() {return '../report.txt'}
    getTotalBytes() {return 3}
    getReceivedBytes() {return 3}
    setSavePath(path: string) {this.saved = path}
    cancel() {this.emit('done', {}, 'cancelled')}
  }
  let refused = 0
  const event = {preventDefault() {refused++}}
  session.emit('will-download', event, new Item(), page)
  assert.equal(refused, 1, 'A disconnected guest cannot open Save As')
  downloads.configure(policy)
  session.emit('will-download', event, new Item(), {})
  assert.equal(refused, 2, 'Unknown WebContents cannot start a download')
  const first = new Item(), second = new Item()
  session.emit('will-download', event, first, page)
  session.emit('will-download', event, second, page)
  downloads.configure(policy)
  assert.throws(() => downloads.configure({...policy, downloadPath: join(tmpdir(), 'different-downloads')}), /active/)
  assert.ok(first.saved); assert.ok(second.saved)
  assert.notEqual(first.saved, second.saved)
  assert.equal(dirname(first.saved), policy.downloadPath)
  assert.equal(events[0]!.params.guid, basename(first.saved))
  assert.notEqual(events[0]!.params.suggestedFilename, events[1]!.params.suggestedFilename)
  assert.match(String(events[0]!.params.suggestedFilename), /^report-[\da-f-]+\.txt$/)
  first.emit('done', {}, 'completed')
  assert.equal(events[2]!.params.state, 'completed')
  assert.equal(events[2]!.params.filePath, first.saved)
  assert.throws(() => downloads.cancel({guid: events[1]!.params.guid, browserContextId: 'other'}), /Only guest downloads/)
  downloads.cancel({guid: events[1]!.params.guid})
  assert.equal(events[3]!.params.state, 'canceled')
  const pending = new Item()
  session.emit('will-download', event, pending, page)
  let cancelled = false
  pending.once('done', () => {cancelled = true})
  const count = events.length
  downloads.disconnect()
  assert.equal(cancelled, true)
  downloads.configure(policy)
  pending.emit('updated')
  assert.equal(events.length, count, 'An old download cannot send events to a replacement driver')
  const interrupted = new Item()
  session.emit('will-download', event, interrupted, page)
  interrupted.emit('updated', {}, 'interrupted')
  assert.equal(events.at(-1)!.params.state, 'canceled', 'An interrupted transfer cannot wait forever without a resume owner')
  downloads.close()
  assert.equal(session.listenerCount('will-download'), 0, 'A closed host cannot block downloads of a replacement owner')
})
