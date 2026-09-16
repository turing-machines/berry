import assert from "node:assert/strict"
import test from "node:test"
import { joinFeed, nextWindow, PAGE } from "../clients/app/src/feed-store.ts"
import type { WireConversation } from "../server/wire.ts"

const message = (id: string, text = id) => ({ id, role: "user" as const, content: [{ kind: "text" as const, text }] })
const page = (head: string, ids: readonly string[], extra: Partial<WireConversation> = {}): WireConversation => ({ head, messages: ids.map(id => message(id)), addresses: ids.map(id => `a-${id}`), ...extra })

test("the feed store is one window onto the line: a tail, older pages in front, newer pages at the end, a stale page starting over", () => {
  assert.deepEqual(nextWindow(undefined), { limit: PAGE }, "a first look asks for the tail")
  const tail = joinFeed(undefined, page("h1", ["m5", "m6"], { older: "m5" }), "tail")
  assert.deepEqual(tail, { head: "h1", messages: [message("m5"), message("m6")], addresses: ["a-m5", "a-m6"], older: "m5" })
  assert.deepEqual(nextWindow(tail), { since: "m6" }, "afterwards only what the line says since the newest held")
  const older = joinFeed(tail, page("h1", ["m3", "m4"], { older: "m3" }), "older")
  assert.deepEqual(older.messages.map(item => item.id), ["m3", "m4", "m5", "m6"])
  assert.equal(older.older, "m3")
  const first = joinFeed(older, page("h1", ["m1", "m2"]), "older")
  assert.deepEqual(first.messages.map(item => item.id), ["m1", "m2", "m3", "m4", "m5", "m6"])
  assert.equal(first.older, undefined, "the origin is held: no older page waits")
  assert.deepEqual(first.addresses, ["a-m5", "a-m6", "a-m3", "a-m4", "a-m1", "a-m2"])
  // A newer page rereads the message it was read since: the reread replaces what was held, the rest follows.
  const newer = joinFeed(first, page("h2", ["m6", "m7"]), "newer")
  assert.deepEqual(newer.messages.map(item => item.id), ["m1", "m2", "m3", "m4", "m5", "m6", "m7"])
  assert.equal(newer.head, "h2")
  assert.equal(newer.older, undefined)
  assert.deepEqual(joinFeed(newer, page("h2", ["m7"], {}), "newer").messages.map(item => item.id), ["m1", "m2", "m3", "m4", "m5", "m6", "m7"], "nothing new rereads the newest alone")
  const replaced = joinFeed(newer, page("h2", ["m7", "m8"]), "newer")
  assert.equal(replaced.messages.at(-1)!.id, "m8")
  // A stale page is the line's newest page and replaces the window whole: what was held was of another line.
  const restarted = joinFeed(replaced, page("h9", ["x1", "x2"], { older: "x1", stale: true }), "newer")
  assert.deepEqual(restarted, { head: "h9", messages: [message("x1"), message("x2")], addresses: ["a-x1", "a-x2"], older: "x1" })
  assert.deepEqual(joinFeed(restarted, page("h9", [], {}), "older").messages.map(item => item.id), ["x1", "x2"], "an empty older page ends the paging")
  assert.equal(joinFeed(restarted, page("h9", [], {}), "older").older, undefined)
})
