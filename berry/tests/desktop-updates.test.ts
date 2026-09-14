import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"
import { createRequire } from "node:module"

const { DesktopUpdates } = createRequire(import.meta.url)("../clients/desktop/desktop-updates.cjs")
const tick = () => new Promise(resolve => setImmediate(resolve))
const presentation = { prepare: async () => ({ ready: true }), confirm: () => {}, release: () => {}, close: () => {} }
const candidate = { stage: async () => {}, inspect: async () => {}, confirm: async () => {}, clear: async () => {} }
class Vendor extends EventEmitter {
  installed = 0
  downloaded = 0
  token = { cancelled: false, cancel() { this.cancelled = true } }
  async checkForUpdates() { return { updateInfo: { version: "1.1.0" }, cancellationToken: this.token } }
  async downloadUpdate() { this.downloaded++; this.emit("download-progress", { percent: 50 }); this.emit("update-downloaded", { version: "1.1.0" }) }
  quitAndInstall() { this.installed++ }
}

test("download is automatic but installation waits for explicit intent and the runtime barrier", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const vendor = new Vendor(), order: string[] = []
  let ready = false
  const updates = new DesktopUpdates({ updater: vendor, presentation, candidate, version: "1.0.0", enabled: true, runtime: {
    prepareUpdate: async () => { order.push("prepare"); return { ready, reason: "Call is active" } },
    finishUpdate: async () => { order.push("stopped") }, cancelUpdate: async () => { order.push("cancel") },
  } })
  t.after(() => updates.close())
  await updates.check()
  assert.equal(vendor.downloaded, 1)
  assert.equal(vendor.installed, 0)
  assert.equal((vendor as any).autoInstallOnAppQuit, false)
  await updates.action("install")
  await tick()
  assert.equal(updates.state.phase, "waiting")
  assert.equal(vendor.installed, 0)
  ready = true
  t.mock.timers.tick(3000)
  await tick()
  assert.equal(vendor.installed, 1)
  assert.deepEqual(order, ["prepare", "prepare", "stopped"])
  await updates.action("install")
  assert.equal(vendor.installed, 1)
})

test("cancelling while preparation is in flight releases a late barrier and never installs", async t => {
  const vendor = new Vendor()
  let resolve!: (value: { ready: boolean }) => void
  let cancelled = 0
  const updates = new DesktopUpdates({ updater: vendor, presentation, candidate, version: "1", enabled: true, runtime: {
    prepareUpdate: () => new Promise(done => { resolve = done }),
    finishUpdate: async () => { throw new Error("must not stop") },
    cancelUpdate: async () => { cancelled++ },
  } })
  t.after(() => updates.close())
  await updates.check()
  await updates.action("install")
  await updates.action("cancel")
  resolve({ ready: true })
  await tick()
  assert.equal(vendor.installed, 0)
  assert.equal(updates.state.phase, "ready")
  assert.equal(cancelled, 2)
})

test("an unconfirmed runtime stop prevents installation and recovers admission", async t => {
  const vendor = new Vendor()
  let released = 0
  const updates = new DesktopUpdates({ updater: vendor, presentation, candidate, version: "1", enabled: true, runtime: {
    prepareUpdate: async () => ({ ready: true }), finishUpdate: async () => { throw new Error("stop unconfirmed") },
    cancelUpdate: async () => { released++ },
  } })
  t.after(() => updates.close())
  await updates.check(); await updates.action("install"); await tick()
  assert.equal(vendor.installed, 0)
  assert.equal(updates.state.phase, "error")
  assert.equal(released, 1)
})

test("manual download preference is honored and an unavailable build does not contact a feed", async t => {
  const vendor = new Vendor()
  const updates = new DesktopUpdates({ updater: vendor, presentation, candidate, version: "1", enabled: true, automatic: false, runtime: {} })
  const disabled = new DesktopUpdates({ updater: vendor, presentation, candidate, version: "1", enabled: false, runtime: {} })
  t.after(() => { updates.close(); disabled.close() })
  await disabled.action("check")
  assert.equal(disabled.state.phase, "unavailable")
  await updates.check()
  assert.equal(updates.state.phase, "available")
  assert.equal(vendor.downloaded, 0)
  await updates.action("download"); await tick()
  assert.equal(updates.state.phase, "ready")
})

test("a late download event after cancellation cannot offer an update for installation", async t => {
  const vendor = new Vendor()
  let finish!: () => void
  vendor.downloadUpdate = async () => new Promise<void>(resolve => { finish = resolve })
  const updates = new DesktopUpdates({ updater: vendor, presentation, candidate, version: "1", enabled: true, runtime: { cancelUpdate: async () => {} } })
  t.after(() => updates.close())
  const checking = updates.check()
  await tick()
  assert.equal(updates.state.phase, "downloading")
  await updates.action("cancel")
  vendor.emit("update-downloaded", { version: "1.1.0" })
  finish(); await checking
  assert.equal(updates.state.phase, "idle")
  assert.equal(vendor.installed, 0)
})

test("an unsaved workspace releases runtime admission without stopping it", async t => {
  const vendor = new Vendor()
  let stops = 0, cancelled = 0, released = 0
  const updates = new DesktopUpdates({ updater: vendor, candidate, version: "1", enabled: true,
    presentation: { ...presentation, prepare: async () => ({ ready: false, reason: "Draft storage is full" }), release: () => { released++ } },
    runtime: { prepareUpdate: async () => ({ ready: true }), finishUpdate: async () => { stops++ }, cancelUpdate: async () => { cancelled++ } },
  })
  t.after(() => updates.close())
  await updates.check(); await updates.action("install"); await tick()
  assert.equal(updates.state.phase, "waiting")
  assert.equal(updates.state.message, "Draft storage is full")
  assert.equal(stops, 0)
  assert.equal(vendor.installed, 0)
  assert.equal(cancelled, 1)
  assert.equal(released, 1)
})

test("cancelling while Glass saves cannot install after a late acknowledgement", async t => {
  const vendor = new Vendor()
  let resolve!: (value: { ready: boolean }) => void
  const updates = new DesktopUpdates({ updater: vendor, candidate, version: "1", enabled: true,
    presentation: { ...presentation, prepare: () => new Promise(done => { resolve = done }) },
    runtime: { prepareUpdate: async () => ({ ready: true }), finishUpdate: async () => { throw new Error("Must not stop") }, cancelUpdate: async () => {} },
  })
  t.after(() => updates.close())
  await updates.check(); await updates.action("install"); await tick()
  await updates.action("cancel")
  resolve({ ready: true }); await tick()
  assert.equal(updates.state.phase, "ready")
  assert.equal(vendor.installed, 0)
})

test("a rejected candidate never stops the installed runtime and releases admission", async t => {
  const vendor = new Vendor()
  let released = 0, inspected = 0
  const updates = new DesktopUpdates({ updater: vendor, presentation, version: "1", enabled: true,
    candidate: { ...candidate, inspect: async () => { inspected++; throw Object.assign(new Error("Unreadable candidate format"), { code: "update_incompatible" }) } },
    runtime: { prepareUpdate: async () => ({ ready: true }), finishUpdate: async () => { throw new Error("Must not stop") }, cancelUpdate: async () => { released++ } },
  })
  t.after(() => updates.close())
  await updates.check(); await updates.action("install"); await tick()
  assert.equal(inspected, 1)
  assert.equal(released, 1)
  assert.equal(vendor.installed, 0)
  assert.match(updates.state.message, /cannot safely open your machine/)
})

test("cancellation during candidate staging or inspection cannot authorize a late installation", async t => {
  const vendor = new Vendor()
  let staged!: () => void, inspected!: () => void
  const updates = new DesktopUpdates({ updater: vendor, presentation, version: "1", enabled: true,
    candidate: { ...candidate, stage: () => new Promise<void>(resolve => { staged = resolve }), inspect: () => new Promise<void>(resolve => { inspected = resolve }) },
    runtime: { prepareUpdate: async () => ({ ready: true }), finishUpdate: async () => { throw new Error("Must not stop") }, cancelUpdate: async () => {} },
  })
  t.after(() => updates.close())
  const downloading = updates.check()
  await tick()
  assert.equal(updates.state.phase, "downloading")
  await updates.action("install")
  assert.equal(vendor.installed, 0)
  staged(); await downloading
  await updates.action("install"); await tick()
  await updates.action("cancel")
  inspected(); await tick()
  assert.equal(updates.state.phase, "ready")
  assert.equal(vendor.installed, 0)
})
