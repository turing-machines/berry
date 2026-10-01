import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {destination} from '../clients/shared/destination.ts'

test('closing during native load cannot read destroyed handles or resurrect a view', async t => {
  const {Presentations} = await import(new URL('../clients/desktop/presentations.mjs', import.meta.url).href)
  const directory = mkdtempSync(join(tmpdir(), 'berry-window-owner-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  let sequence = 0
  class Window extends EventEmitter {
    destroyed = false
    loaded = Promise.withResolvers<void>()
    sender = Object.assign(new EventEmitter(), {id: ++sequence, isDestroyed: () => this.destroyed,
      mainFrame: {url: 'http://127.0.0.1:19999/'}, setWindowOpenHandler() {}, session: {setPermissionRequestHandler() {}}, send() {}})
    get webContents() {if (this.destroyed) throw new Error('Object has been destroyed'); return this.sender}
    setMenu() {}
    getNormalBounds() {return {x: 0, y: 0, width: 1140, height: 860}}
    setTitle() {}
    isDestroyed() {return this.destroyed}
    isMinimized() {return false}
    show() {assert.equal(this.destroyed, false)}
    focus() {assert.equal(this.destroyed, false)}
    restore() {}
    async loadURL() {await this.loaded.promise}
    destroy() {this.emit('close'); this.destroyed = true; this.emit('closed')}
  }
  const windows: Window[] = [], failures: unknown[] = [], disposed: Window[] = []
  const owner = new Presentations({origin: 'http://127.0.0.1:19999', file: join(directory, 'views.json'), destination,
    createWindow: () => {const window = new Window(); windows.push(window); return window}, failed: (error: unknown) => failures.push(error),
    disposed: (view: {window: Window}) => disposed.push(view.window)})
  t.after(() => owner.close())
  const target = {kind: 'instance', machineId: 'machine', generation: 0, id: 'machine/execution/1'}
  const loading = owner.create(target)
  windows[0]!.destroy()
  windows[0]!.loaded.resolve()
  assert.equal((await loading).status, 'cancelled')
  owner.broadcast('test', {})
  const opened = owner.create(target)
  const window = windows[1]!
  window.loaded.resolve()
  assert.equal((await opened).status, 'presented')
  const frame = window.sender.mainFrame
  assert.equal(owner.trusted({sender: window.sender, senderFrame: frame}).window, window)
  assert.throws(() => owner.trusted({sender: window.sender, senderFrame: {...frame}}), /Untrusted/)
  assert.equal((await owner.create(target)).status, 'reused')
  assert.equal(windows.length, 2)
  const before = disposed.length
  window.emit('close', {defaultPrevented: true})
  assert.equal(disposed.length, before, 'Hiding a resident window cannot detach its retained browser placement')
  window.destroy()
  assert.throws(() => owner.trusted({sender: window.sender, senderFrame: frame}), /Untrusted/)
  await owner.close()
  assert.deepEqual(failures, [])
})
