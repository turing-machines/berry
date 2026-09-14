import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const { ResidentDesktop } = createRequire(import.meta.url)("../clients/desktop/resident-desktop.cjs")
const { DesktopPreferences } = createRequire(import.meta.url)("../clients/desktop/desktop-preferences.cjs")
const { LocalRuntime } = createRequire(import.meta.url)("../clients/desktop/local-runtime.cjs")

test("window close preserves runtime by default; tray and second launch reopen it; quit drains once", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-resident-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const preferences = new DesktopPreferences(join(directory, "preferences.json"))
  let stopped = 0, shown = 0, hidden = 0, checked = 0, exited = 0
  class App extends EventEmitter {
    quit() { let prevented = false; this.emit("before-quit", { preventDefault() { prevented = true } }); if (!prevented) exited++ }
  }
  const app = new App()
  const window = Object.assign(new EventEmitter(), { isMinimized: () => false, show: () => shown++, focus() {}, hide: () => hidden++ })
  let tray: { menu: any[]; emit(event: string): void; destroyed: boolean }
  class Tray extends EventEmitter {
    menu: any[] = []
    destroyed = false
    constructor() { super(); tray = this }
    setToolTip() {}
    setContextMenu(menu: any[]) { this.menu = menu }
    destroy() { this.destroyed = true }
  }
  new ResidentDesktop({ app, window, Tray, icon: {}, Menu: { buildFromTemplate: (menu: any[]) => menu }, preferences,
    stop: async () => { stopped++ }, ensure: async () => { checked++ }, profile: async () => {} })
  let prevented = false
  window.emit("close", { preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(hidden, 1)
  assert.equal(stopped, 0)
  app.emit("second-instance")
  tray!.emit("click")
  assert.equal(shown, 2)
  assert.equal(checked, 2)
  tray!.menu.find(item => item.type === "checkbox").click({ checked: false })
  assert.equal(new DesktopPreferences(join(directory, "preferences.json")).read().background, false)
  window.emit("close", { preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stopped, 1)
  assert.equal(exited, 1)
  assert.equal(tray!.destroyed, true)
})

test("owned runtime health reuses a live child and recovers a crashed child without trusting a saved port", { timeout: 15000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-health-"))
  const module = join(directory, "child.cjs")
  writeFileSync(module, `const server=require('node:http').createServer((q,r)=>{r.end(String(process.pid))});
process.on('message',m=>{if(m.kind==='boot')server.listen(0,'127.0.0.1',()=>process.send({kind:'ready',origin:'http://127.0.0.1:'+server.address().port}));
else if(m.kind==='health')process.send({kind:'health',nonce:m.nonce,origin:'http://127.0.0.1:'+server.address().port});else if(m.kind==='stop')process.exit(0)});
process.on('disconnect',()=>process.exit(0));`)
  let crashes = 0
  const runtime = new LocalRuntime({ directory, module, executable: process.execPath, environment: {}, stopped: () => { crashes++ } })
  t.after(async () => { await runtime.stop(); rmSync(directory, { recursive: true, force: true }) })
  const origin = await runtime.start({})
  assert.equal(await runtime.healthy(), true)
  assert.equal(await runtime.start({}), origin)
  const pid = Number(await (await fetch(origin)).text())
  process.kill(pid, "SIGKILL")
  for (let n = 0; runtime.origin && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(await runtime.healthy(), false)
  assert.equal(crashes, 1)
  const restored = await runtime.start({})
  assert.notEqual(Number(await (await fetch(restored)).text()), pid)
  const checking = runtime.start({})
  await runtime.stop()
  await assert.rejects(checking, /cancelled/)
  assert.equal(runtime.origin, undefined)
  assert.equal(crashes, 1, "intentional stop never enters crash recovery")
})

test("incompatible startup is actionable and cannot enter the crash recovery loop", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-admission-"))
  const module = join(directory, "child.cjs")
  writeFileSync(module, "process.on('message', m => { if (m.kind === 'boot') process.send({kind:'failed',code:'runtime_incompatible'}) })")
  let crashes = 0
  const runtime = new LocalRuntime({ directory, module, executable: process.execPath, environment: {}, stopped: () => { crashes++ } })
  t.after(async () => { await runtime.stop(); rmSync(directory, { recursive: true, force: true }) })
  await assert.rejects(runtime.start({}), { code: "runtime_incompatible" })
  assert.equal(crashes, 0)
  assert.equal(runtime.origin, undefined)
})
