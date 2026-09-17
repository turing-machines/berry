import assert from "node:assert/strict"
import test from "node:test"
import type { WireConversation, WireRecording } from "../server/wire.ts"
import { feedRows, workStatus } from "../clients/app/src/feed-rows.ts"

const recording: WireRecording = { id: "sha256:" + "r".repeat(64), head: "h".repeat(64), status: "open", source: "microphone", count: 2, began: "2026-09-17T12:00:00.000Z" }
const messages: WireConversation["messages"] = [
  { id: "1", role: "user", content: [{ kind: "text", text: "Hello" }], time: "2026-09-17T11:59:00.000Z" },
  { id: "2", role: "user", source: "machine", content: [], recording, time: "2026-09-17T12:00:00.000Z" },
  { id: "3", role: "user", source: "machine", content: [], origin: { via: "host:recordings" }, wake: false },
  { id: "4", role: "user", source: "machine", content: [{ kind: "text", text: "Heard words" }], origin: { via: "host:recordings" }, wake: false, speaker: "owner", time: "2026-09-17T12:00:03.000Z" },
  { id: "5", role: "user", source: "machine", content: [], origin: { via: "host:recordings" }, wake: false, gap: { start: 16_000, end: 48_000, reason: "inference_unavailable" } },
  { id: "6", role: "user", source: "machine", content: [], origin: { via: "host:timers" }, wake: false },
  { id: "7", role: "assistant", content: [{ kind: "text", text: "[Kitchen renovation quotes](recording:sha256:" + "r".repeat(64) + ")\n\nYou compared two quotes." }], origin: { via: "host:summaries", from: "sha256:" + "s".repeat(64) }, time: "2026-09-17T12:05:00.000Z" },
]

test("a recording's chip and its transcript's lines and gaps stand in the feed; other machine publications do not", () => {
  const rows = feedRows(messages, new Date("2026-09-17T13:00:00.000Z"))
  assert.deepEqual(rows.map(row => row.kind === "day" ? `day:${row.label}` : row.id), ["day:Today", "1", "2", "4", "5", "7"], "a heard line with no words is nothing to read; a summary the host delivered reads as Berry's message")
  assert.equal(workStatus(messages, false), undefined, "an open recording is presence, never the typing bubble")
})
