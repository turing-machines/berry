import { test } from "node:test"
import assert from "node:assert/strict"
import { heldRecords, spokenJson } from "../../app/src/page-scan.ts"

/**
 * THE ONE WALK. Three scans (the act fold, the reported set, the face)
 * each hand-rolled "every record this page holds", and each was one
 * wrapper short somewhere: the "same bug, one wrapper deeper" class hit
 * twice in one day. The walk is now a primitive, and these laws pin it
 * for every consumer at once.
 */
const sha = (fill: string): string => `sha256:${fill.repeat(64)}`

const message = (parts: unknown[], provenance: { kind: string; data: unknown } = { kind: "machine", data: { op: "land" } }) => ({
  type: "message",
  provenance,
  payload: { role: "user", parts },
})

test("carriage is transparent to the bottom: landing → message → process → blob", () => {
  const page = {
    head: { name: "main", tip: sha("1"), epoch: 0, status: "open", inputQueue: [] },
    trajectory: [{ id: sha("1"), ...message([{ kind: "block", block: sha("2") }]) }],
    linked: {
      [sha("2")]: { id: sha("2"), ...message([{ kind: "block", block: sha("3") }]) },
      [sha("3")]: {
        id: sha("3"),
        type: "process",
        provenance: { kind: "process", data: {} },
        payload: { process: "p", event: "stdout", part: { kind: "block", block: sha("4") } },
      },
      [sha("4")]: { id: sha("4"), type: "blob", provenance: { kind: "machine", data: {} }, payload: { mediaType: "text/html", size: 5 } },
    },
  }
  const held = heldRecords(page as never)
  // Every record on the chain is held, each exactly once, all at the
  // trajectory position that brought them.
  assert.deepEqual(
    held.map((one) => [one.id, one.at]),
    [
      [sha("1"), 0],
      [sha("2"), 0],
      [sha("3"), 0],
      [sha("4"), 0],
    ],
  )
})

test("the queue is part of the truth, and counts after the landed record", () => {
  const page = {
    head: { name: "main", tip: sha("1"), epoch: 0, status: "open", inputQueue: [sha("5")] },
    trajectory: [{ id: sha("1"), ...message([]) }],
    linked: {
      [sha("5")]: { id: sha("5"), ...message([{ kind: "json", value: { screen: { block: sha("9") }, event: { name: "pick" } } }], { kind: "adapter", data: { adapter: "screen" } }) },
    },
  }
  const held = heldRecords(page as never)
  const queued = held.find((one) => one.id === sha("5"))
  assert.ok(queued !== undefined, "an accepted act must not vanish while the machine catches up")
  assert.equal(queued.queued, true)
  assert.ok(queued.at > 0, "queued records fold AFTER everything landed")
  assert.deepEqual(spokenJson(queued.block)[0]!["event"], { name: "pick" })
})

test("a cycle in a hostile payload ends the walk instead of the glass", () => {
  const page = {
    head: { name: "main", tip: sha("1"), epoch: 0, status: "open", inputQueue: [] },
    trajectory: [{ id: sha("1"), ...message([{ kind: "block", block: sha("2") }]) }],
    linked: {
      [sha("2")]: { id: sha("2"), ...message([{ kind: "block", block: sha("1") }, { kind: "block", block: sha("2") }]) },
    },
  }
  const held = heldRecords(page as never)
  assert.deepEqual(held.map((one) => one.id), [sha("1"), sha("2")], "each record once, however it points at itself")
})
