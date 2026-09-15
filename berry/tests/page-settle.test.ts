import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { setTimeout as delay } from "node:timers/promises"

const { PageProtocol } = createRequire(import.meta.url)("../adapters/browser/page-protocol.cjs")

const door = (settleMs = 3000) => {
  const events: any[] = []
  const protocol = new PageProtocol({ debugger: { sendCommand: async (method: string) =>
    method === "Target.getTargetInfo" ? { targetInfo: { targetId: "guest", type: "page" } } : {} } }, (event: unknown) => events.push(event), settleMs)
  const names = () => events.map(event => event.method === "Page.lifecycleEvent" ? `lifecycle:${event.params.name}` : event.method)
  return { protocol, events, names }
}
const main = (loaderId: string) => ({ frame: { id: "guest", loaderId, url: "http://site/grid" } })
const lifecycle = (name: string, loaderId: string, frameId = "guest") => ({ frameId, loaderId, name, timestamp: 1 })

test("the page's load is delivered once its network settles: a driver that waits for load then reads the settled document", async () => {
  const { protocol, names, events } = door()
  await protocol.command({ method: "Page.setLifecycleEventsEnabled", params: { enabled: true } })
  protocol.event("Page.frameNavigated", main("L1"))
  protocol.event("Page.lifecycleEvent", lifecycle("init", "L1"))
  protocol.event("Page.lifecycleEvent", lifecycle("DOMContentLoaded", "L1"))
  protocol.event("Page.lifecycleEvent", lifecycle("load", "L1"))
  protocol.event("Page.loadEventFired", { timestamp: 2 })
  protocol.event("Network.loadingFinished", { requestId: "grid-xhr" })
  assert.deepEqual(names(), ["Page.frameNavigated", "lifecycle:init", "lifecycle:DOMContentLoaded", "Network.loadingFinished"], "load waits while the document's connections are still open")
  protocol.event("Page.lifecycleEvent", lifecycle("networkIdle", "L1"))
  assert.deepEqual(names().slice(4), ["lifecycle:networkIdle", "lifecycle:load", "Page.loadEventFired"], "networkIdle releases the held load, in order")
  assert.deepEqual(events.at(-1).params, { timestamp: 2 })
  // The same document does not load twice: a later load passes at once, the settle already seen.
  protocol.event("Page.lifecycleEvent", lifecycle("load", "L1"))
  assert.equal(names().at(-1), "lifecycle:load")
})

test("a page whose connections never settle reports its load at the bound, and a superseding document drops the old load", async () => {
  const { protocol, names } = door(40)
  await protocol.command({ method: "Page.setLifecycleEventsEnabled", params: { enabled: true } })
  protocol.event("Page.frameNavigated", main("L1"))
  protocol.event("Page.lifecycleEvent", lifecycle("load", "L1"))
  assert.ok(!names().includes("lifecycle:load"))
  await delay(80)
  assert.equal(names().at(-1), "lifecycle:load", "the bound delivers the load of a page that never idles")
  protocol.event("Page.frameNavigated", main("L2"))
  protocol.event("Page.lifecycleEvent", lifecycle("load", "L2"))
  protocol.event("Page.frameNavigated", main("L3"))
  protocol.event("Page.lifecycleEvent", lifecycle("networkIdle", "L3"))
  await delay(80)
  assert.deepEqual(names().filter(name => name === "lifecycle:load").length, 1, "the load of a document the next navigation superseded is never delivered as the new document's")
})

test("idle seen before load, subframes, iframe sessions and drivers without lifecycle events pass through untouched", async () => {
  const { protocol, names } = door()
  protocol.event("Page.frameNavigated", main("L0"))
  protocol.event("Page.lifecycleEvent", lifecycle("load", "L0"))
  assert.equal(names().at(-1), "lifecycle:load", "a driver that did not enable lifecycle events will never hear networkIdle and is not held")
  await protocol.command({ method: "Page.setLifecycleEventsEnabled", params: { enabled: true } })
  protocol.event("Page.frameNavigated", main("L1"))
  protocol.event("Page.lifecycleEvent", lifecycle("networkIdle", "L1"))
  protocol.event("Page.lifecycleEvent", lifecycle("load", "L1"))
  assert.deepEqual(names().slice(-2), ["lifecycle:networkIdle", "lifecycle:load"], "a document idle before its load is loaded at once")
  protocol.event("Page.frameNavigated", main("L2"))
  protocol.event("Page.frameNavigated", { frame: { id: "child", parentId: "guest", loaderId: "C1" } })
  protocol.event("Page.lifecycleEvent", lifecycle("load", "C1", "child"))
  assert.equal(names().at(-1), "lifecycle:load", "a subframe's load is not the page's")
  protocol.event("Target.attachedToTarget", { sessionId: "iframe-1", targetInfo: { type: "iframe" } })
  protocol.event("Page.lifecycleEvent", lifecycle("load", "I1", "iframe"), "iframe-1")
  assert.equal(names().at(-1), "lifecycle:load", "an iframe session's events are its own")
  const delivered = names().length
  protocol.event("Page.lifecycleEvent", lifecycle("load", "L2"))
  assert.equal(names().length, delivered, "the main frame's own load waits")
})
