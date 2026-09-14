import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"
import { createRequire } from "node:module"
const { DesktopPresentation } = createRequire(import.meta.url)("../clients/desktop/desktop-presentation.cjs")

test("only the addressed application frame can acknowledge saving and navigation invalidates it", async t => {
  const ipc = new EventEmitter(), contents = new EventEmitter() as any
  let nonce: string | undefined
  contents.mainFrame = { send: (_channel: string, id: string) => { nonce = id } }
  contents.send = () => {}
  contents.isDestroyed = () => false
  const presentation = new DesktopPresentation({ contents, ipc })
  t.after(() => presentation.close())
  let settled = false
  const preparing = presentation.prepare().then((result: unknown) => { settled = true; return result })
  ipc.emit("desktop:update-prepared", { sender: contents, senderFrame: {} }, nonce, { ready: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  ipc.emit("desktop:update-prepared", { sender: contents, senderFrame: contents.mainFrame }, nonce, { ready: true })
  assert.deepEqual(await preparing, { ready: true })
  presentation.confirm()
  contents.emit("did-navigate")
  assert.throws(() => presentation.confirm(), /workspace changed/)
})

test("an unresponsive renderer and late acknowledgement cannot authorize an installation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const ipc = new EventEmitter(), contents = new EventEmitter() as any
  let nonce: string | undefined
  contents.mainFrame = { send: (_channel: string, id: string) => { nonce = id } }
  contents.send = () => {}
  contents.isDestroyed = () => false
  const presentation = new DesktopPresentation({ contents, ipc })
  t.after(() => presentation.close())
  const pending = presentation.prepare()
  t.mock.timers.tick(15_000)
  assert.equal((await pending).ready, false)
  ipc.emit("desktop:update-prepared", { sender: contents, senderFrame: contents.mainFrame }, nonce, { ready: true })
  assert.throws(() => presentation.confirm(), /workspace changed/)
})
