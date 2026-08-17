import { test } from "node:test"
import assert from "node:assert/strict"
import { groupRuns, joinsPrecedingBubble, stackFaceOf, type FeedItem } from "../../clients/glass/src/feed.ts"
import { salientOf } from "../../clients/glass/src/payload.ts"

/** The feed's two readings and the step row's one human line — pure
 * folds, witnessed without a browser. */

test("the chat reading folds a run to a trace that NAMES what it holds — the tools with their counts and the run's worst tone; a problem never hides", () => {
  const card = (id: string, title: string, tone: "ok" | "bad" | "pending" | "info"): Extract<FeedItem, { kind: "card" }> => ({
    kind: "card",
    id,
    title,
    preview: "x",
    body: "{}",
    tone,
  })
  // the live tape's exact shape: prose ":" then bash, edit_file, sys_store —
  // the first cut filtered these out and drew scene dots over the gap
  const run = [card("c1", "bash", "ok"), card("c2", "bash", "ok"), card("c3", "edit_file", "ok")]
  assert.deepEqual(stackFaceOf(run), { label: "bash ×2, edit_file", tone: "ok" })
  // the worst tone wins: one fault paints the whole trace
  assert.equal(stackFaceOf([...run, card("c4", "write_file", "bad")]).tone, "bad")
  assert.equal(stackFaceOf([card("c1", "bash", "ok"), card("c2", "bash", "pending")]).tone, "pending")
  // a single action names itself — one face for any run
  assert.deepEqual(stackFaceOf([card("c1", "bash", "info")]), { label: "bash", tone: "ok" })
})

test("groupRuns folds consecutive steps into one bounded group; anything else breaks the run; the group wears its first step's id", () => {
  const card = (id: string): FeedItem => ({ kind: "card", id, title: "bash", preview: "ls", body: "{}", tone: "ok" })
  const runs = groupRuns([
    card("c1"),
    card("c2"),
    { kind: "bubble", id: "b1", side: "assistant", parts: [{ kind: "words", text: "done" }] },
    card("c3"),
  ])
  assert.equal(runs.length, 3)
  assert.deepEqual(
    runs.map((run) => run.kind),
    ["steps", "bubble", "steps"],
  )
  const first = runs[0]
  assert.ok(first !== undefined && first.kind === "steps")
  assert.equal(first.id, "steps·c1")
  assert.deepEqual(
    first.cards.map((held) => held.id),
    ["c1", "c2"],
  )
})

test("salientOf answers the call's one human line: the first string the input carries, never braces when a word will do", () => {
  assert.equal(salientOf("ls -la"), "ls -la")
  assert.equal(salientOf({ value: "npm test", timeout: 30 }), "npm test")
  assert.equal(salientOf({ file: "app/main.ts", content: "…" }), "app/main.ts")
  assert.equal(salientOf({ count: 3 }), "{count: 3}")
  assert.equal(salientOf(undefined), "")
  const long = "x".repeat(200)
  assert.equal(salientOf(long).length, 97) // 96 chars and the ellipsis
})

test("the inline join: a run directly after the same turn's assistant document joins it; after the user, after a chip or at the turn's opening it stands alone", () => {
  const bubble = (id: string, side: "user" | "assistant"): FeedItem => ({ kind: "bubble", id, side, parts: [{ kind: "words", text: "x:" }] })
  const step = (id: string): FeedItem => ({ kind: "card", id, title: "bash", preview: "x", body: "{}", tone: "ok" })
  const after = groupRuns([bubble("a1", "assistant"), step("c1"), step("c2")])
  assert.ok(joinsPrecedingBubble(after, 1), "the same turn's acts join its words")
  const afterUser = groupRuns([bubble("u1", "user"), step("c1")])
  assert.ok(!joinsPrecedingBubble(afterUser, 1), "the user's words never absorb the machine's acts")
  const opening = groupRuns([step("c1"), bubble("a1", "assistant")])
  assert.ok(!joinsPrecedingBubble(opening, 0), "a call-only opening stands alone")
  const afterChip = groupRuns([bubble("a1", "assistant"), { kind: "head", id: "h1", head: "w" }, step("c1")])
  assert.ok(!joinsPrecedingBubble(afterChip, 2), "a chip breaks the join — the run is not those words' tail")
})
