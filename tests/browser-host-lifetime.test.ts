import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {setTimeout as delay} from 'node:timers/promises'
import {BrowserWindow, views, reset, failDebugger} from './fixtures/electron-browser.ts'

const hooks = registerHooks({resolve(specifier, context, next) {
  return specifier === 'electron' ? {url: new URL('./fixtures/electron-browser.ts', import.meta.url).href, shortCircuit: true} : next(specifier, context)
}})
const {BrowserHost} = await import(new URL('../clients/desktop/browser.mjs', import.meta.url).href)
hooks.deregister()

async function until(predicate: () => boolean) {
  for (let n = 0; n < 200; n++) {if (predicate()) return; await delay(5)}
  assert.fail('The controlled native operation did not reach its boundary')
}
async function fixture(t: TestContext) {
  reset()
  const window = new BrowserWindow(), host = new BrowserHost(window, 'controlled-profile')
  const wire = new WebSocket(await host.listen())
  await new Promise<void>((resolve, reject) => {wire.onopen = () => resolve(); wire.onerror = reject})
  let sequence = 0
  const pending = new Map<number, (reply: {result?: unknown; error?: {message: string}}) => void>()
  wire.onmessage = event => {
    const value = JSON.parse(String(event.data))
    pending.get(value.id)?.(value); pending.delete(value.id)
  }
  wire.onclose = () => {for (const done of pending.values()) done({error: {message: 'Driver closed'}}); pending.clear()}
  const create = () => new Promise<{result?: unknown; error?: {message: string}}>(resolve => {
    const id = ++sequence
    pending.set(id, resolve)
    wire.send(JSON.stringify({id, method: 'Target.createTarget', params: {url: 'about:blank'}}))
  })
  t.after(async () => {
    // Release even an original failed implementation's provisional native handles.
    for (const view of views) view.webContents.close()
    await host.close()
  })
  return {window, host, create}
}

test('concurrent guest opening reserves the finite tab allowance before native awaits', async t => {
  const {create} = await fixture(t)
  const requests = Array.from({length: 30}, create)
  await until(() => views.length >= 24)
  await delay(25)
  const admitted = views.length
  for (const view of views) view.webContents.load.resolve()
  const replies = await Promise.all(requests)
  assert.equal(admitted, 24)
  assert.equal(replies.filter(reply => reply.error).length, 6)
})

test('host close retires an opening guest before native readiness', async t => {
  const {host, create} = await fixture(t)
  const request = create()
  await until(() => views.length === 1)
  await host.close()
  assert.equal(views[0]!.webContents.closed, true)
  await request
})

test('failed guest debugger admission releases the native allocation', async t => {
  const {window, create} = await fixture(t)
  failDebugger()
  const request = create()
  await until(() => views.length === 1)
  views[0]!.webContents.load.resolve()
  assert.match((await request).error!.message, /Controlled native debugger failure/)
  assert.equal(views[0]!.webContents.closed, true)
  assert.equal(window.children.size, 0)
})

test('a guest opened during dock movement retains its actual native parent', async t => {
  const {window, host, create} = await fixture(t)
  const request = create()
  await until(() => views.length === 1)
  const next = new BrowserWindow()
  host.present({x: 0, y: 0, width: 600, height: 400}, next)
  views[0]!.webContents.load.resolve()
  assert.equal((await request).error, undefined)
  assert.equal(window.children.has(views[0]!), false)
  assert.equal(next.children.has(views[0]!), true)
})
