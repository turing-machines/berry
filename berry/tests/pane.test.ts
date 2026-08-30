import assert from "node:assert/strict"
import test from "node:test"
import { PANE_ENDED, PANE_HOST_ABSENT, PANE_HOST_DEPARTED, PANE_REPLACED, PaneSession } from "../world/pane.ts"
import type { PaneMessage, PaneSink } from "../world/pane.ts"

const sink = (): PaneSink & { relayed: PaneMessage[]; closed: Array<{ code: number; reason: string }> } => {
  const relayed: PaneMessage[] = []
  const closed: Array<{ code: number; reason: string }> = []
  return { relayed, closed, relay: (message) => relayed.push(message), close: (code, reason) => closed.push({ code, reason }) }
}

const text = (spoken: string): PaneMessage => ({ binary: false, data: new TextEncoder().encode(spoken) })

test("the rendezvous barrier: a driver with no host buffers within the bound and the host's arrival flushes it whole, in order", () => {
  const pane = new PaneSession("process:a", 60_000)
  const driver = sink()
  assert.notEqual(pane.attachDriver(driver), undefined)
  pane.fromDriver(text("one"))
  pane.fromDriver(text("two"))
  const host = sink()
  assert.notEqual(pane.attachHost(host), undefined)
  assert.deepEqual(host.relayed.map((held) => new TextDecoder().decode(held.data)), ["one", "two"])
  // live both ways after the flush
  pane.fromDriver(text("three"))
  pane.fromHost(text("answer"))
  assert.equal(new TextDecoder().decode(host.relayed[2]!.data), "three")
  assert.deepEqual(driver.relayed.map((held) => new TextDecoder().decode(held.data)), ["answer"])
})

test("the barrier bounds time: past the stated deadline the waiting driver is closed naming the law", async () => {
  const pane = new PaneSession("process:a", 5)
  const driver = sink()
  pane.attachDriver(driver)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(driver.closed[0]?.code, PANE_HOST_ABSENT)
})

test("the barrier bounds bytes: an overflowing buffer closes the waiting driver instead of dropping commands silently", () => {
  const pane = new PaneSession("process:a", 60_000)
  const driver = sink()
  pane.attachDriver(driver)
  pane.fromDriver({ binary: true, data: new Uint8Array(5 * 1024 * 1024) })
  assert.equal(driver.closed[0]?.code, PANE_HOST_ABSENT)
})

test("latest host wins and a replaced host severs the live driver — a stale driving session never talks to a stranger", () => {
  const pane = new PaneSession("process:a", 60_000)
  const first = sink()
  const driver = sink()
  pane.attachHost(first)
  pane.attachDriver(driver)
  const second = sink()
  pane.attachHost(second)
  assert.equal(first.closed[0]?.code, PANE_REPLACED)
  assert.equal(driver.closed[0]?.code, PANE_HOST_DEPARTED)
  // the next driver connect binds to the standing host
  const next = sink()
  pane.attachDriver(next)
  pane.fromDriver(text("hello"))
  assert.equal(new TextDecoder().decode(second.relayed[0]!.data), "hello")
})

test("a departed host severs the driver", () => {
  const pane = new PaneSession("process:a", 60_000)
  const host = sink()
  const driver = sink()
  const detach = pane.attachHost(host)
  pane.attachDriver(driver)
  detach?.()
  assert.equal(driver.closed[0]?.code, PANE_HOST_DEPARTED)
})

test("death disconnects both standing sides for good — a late connect is refused with the same law", () => {
  const pane = new PaneSession("process:a", 60_000)
  const host = sink()
  const driver = sink()
  pane.attachHost(host)
  pane.attachDriver(driver)
  pane.end()
  assert.equal(host.closed[0]?.code, PANE_ENDED)
  assert.equal(driver.closed[0]?.code, PANE_ENDED)
  const late = sink()
  assert.equal(pane.attachDriver(late), undefined)
  assert.equal(late.closed[0]?.code, PANE_ENDED)
})
