import { test } from "node:test"
import assert from "node:assert/strict"
import { chatFeed, groupRuns, salientOf, type FeedItem } from "../../app/src/feed.ts"

/** The feed's two readings and the step row's one human line — pure
 * folds, witnessed without a browser. */

test("chatFeed folds work away but keeps messages, evidence and every failure — a problem never hides", () => {
  const items: readonly FeedItem[] = [
    { kind: "bubble", id: "b1", side: "user", parts: [{ kind: "words", text: "hello" }] },
    { kind: "card", id: "c1", title: "bash", preview: "ls", body: "{}", tone: "ok" },
    { kind: "card", id: "c2", title: "bash", preview: "pending", body: "{}", tone: "pending" },
    { kind: "card", id: "c3", title: "process out", preview: "line", body: "line", tone: "info" },
    { kind: "card", id: "c4", title: "write_file", preview: "boom\nfault denied", body: "{}", tone: "bad" },
    { kind: "head", id: "h1", head: "workers/a" },
    { kind: "artifacts", id: "a1", views: [] },
    { kind: "screen", id: "s1", name: "dash", block: "sha256:dd" },
  ]
  const chat = chatFeed(items)
  assert.deepEqual(
    chat.map((item) => item.id),
    ["b1", "c4", "h1", "a1", "s1"],
  )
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
