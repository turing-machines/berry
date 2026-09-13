import assert from "node:assert/strict"
import test from "node:test"
import { BrowserControls } from "../adapters/browser/browser-controls.ts"

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

test("browser state bursts coalesce while startup is blocked, preserving discrete input and reads", async () => {
  const ready = deferred()
  const applied: unknown[] = []
  const queue = new BrowserControls(ready.promise, async (kind, value) => { applied.push([kind, value]) }, error => { throw error })
  for (let n = 0; n < 1000; n++) {
    queue.push("geometry", { width: n + 1, height: 480 })
    queue.push("input", { kind: "mouse", type: "mouseMoved", x: n, buttons: 0 })
  }
  queue.push("input", { kind: "key", key: "a" })
  queue.push("geometry", { width: 640, height: 480 })
  const read = queue.barrier()
  ready.resolve()
  await read
  assert.deepEqual(applied, [
    ["geometry", { width: 1000, height: 480 }],
    ["input", { kind: "mouse", type: "mouseMoved", x: 999, buttons: 0 }],
    ["input", { kind: "key", key: "a" }],
    ["geometry", { width: 640, height: 480 }],
  ])
})

test("browser read barriers wait for actual input application, and prevent coalescing across reads", async () => {
  const input = deferred()
  const applied: number[] = []
  const queue = new BrowserControls(Promise.resolve(), async (_kind, value) => { await input.promise; applied.push(value.width) }, error => { throw error })
  queue.push("geometry", { width: 100 })
  let observed: number[] | undefined
  const first = queue.barrier().then(() => { observed = [...applied] })
  queue.push("geometry", { width: 200 })
  await Promise.resolve()
  assert.equal(observed, undefined)
  input.resolve()
  await first
  assert.deepEqual(observed, [100])
  await queue.barrier()
  assert.deepEqual(applied, [100, 200])
})

test("startup failure rejects browser barriers without unhandled work", async () => {
  const failure = new Error("navigation refused")
  const faults: unknown[] = []
  const queue = new BrowserControls(Promise.reject(failure), async () => {}, error => { faults.push(error) })
  await assert.rejects(queue.barrier(), /navigation refused/)
  assert.deepEqual(faults, [failure])
  assert.throws(() => queue.push("geometry", {}), /ended/)
})
