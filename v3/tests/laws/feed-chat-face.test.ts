import { test } from "node:test"
import assert from "node:assert/strict"
import { buildFeed } from "../../app/src/feed.ts"

/**
 * THE CLASS, off a live tape — twice. Chat is what the user and the model
 * SAID; the machine's own reports ride the same user-role road as input
 * for the model, and whether such a record shows in the chat must be ONE
 * decision. The landed lane learned this on an earlier tape (a fault
 * report printed as if the user had typed JSON); the QUEUE lane kept a
 * weaker filter of its own, and the next machine report — a screen fault
 * waiting in the queue while the model composed its answer — leaked into
 * the chat as a pending user bubble. A record never changes its chat face
 * by landing.
 */

const REPORT = {
  id: "sha256:" + "a".repeat(64),
  type: "message",
  provenance: { kind: "machine", data: { actor: "screen" } },
  payload: {
    role: "user",
    parts: [
      {
        kind: "json",
        value: {
          screen: { block: "sha256:" + "b".repeat(64) },
          fault: { code: "screen_claim_unbacked", detail: { observed: "machinery, not the user's words" } },
        },
      },
    ],
  },
}

const SPOKEN = {
  id: "sha256:" + "c".repeat(64),
  type: "message",
  provenance: { kind: "adapter", data: { adapter: "http" } },
  payload: { role: "user", parts: [{ kind: "text", text: "add monsters like pacman" }] },
}

const LANDING = {
  id: "sha256:" + "d".repeat(64),
  type: "message",
  provenance: { kind: "machine", data: {} },
  payload: { role: "user", parts: [{ kind: "block", block: REPORT.id }] },
}

const pageWith = (overrides: { [k: string]: unknown }): unknown => ({
  head: { name: "main", tip: "sha256:" + "e".repeat(64), epoch: 0, status: "open", inputQueue: [] },
  activity: { busy: true },
  trajectory: [],
  linked: {},
  ...overrides,
})

test("a machine report waiting in the queue never renders as the user's words", () => {
  const page = pageWith({
    head: { name: "main", tip: "sha256:" + "e".repeat(64), epoch: 0, status: "open", inputQueue: [REPORT.id, SPOKEN.id] },
    linked: { [REPORT.id]: REPORT, [SPOKEN.id]: SPOKEN },
  })
  // ONE projection renders the queue: buildFeed marks its rows pending.
  const rows = buildFeed(page as never, "chat")
  assert.deepEqual(
    rows.map((row) => (row.kind === "bubble" ? row.text : row.kind)),
    ["add monsters like pacman"],
  )
  assert.equal(rows[0]!.pending, true, "an accepted, unlanded input renders as a pending row")
  assert.ok(!JSON.stringify(rows).includes("screen_claim_unbacked"), "the machine's observation stays out of the chat")
})

test("the queue and the landed trajectory agree on a record's chat face", () => {
  const page = pageWith({
    trajectory: [LANDING, SPOKEN],
    linked: { [REPORT.id]: REPORT },
  })
  const chat = buildFeed(page as never, "chat")
  assert.ok(!JSON.stringify(chat).includes("screen_claim_unbacked"), "landed, the same report stays machinery")
  assert.ok(
    chat.some((row) => row.kind === "bubble" && row.text === "add monsters like pacman"),
    "the user's greeting is never taken out of their chat with it",
  )
  // Trace is the record's face: the report is visible there.
  const trace = buildFeed(page as never, "trace")
  assert.ok(JSON.stringify(trace).includes("screen_claim_unbacked"), "trace hides nothing")
})
