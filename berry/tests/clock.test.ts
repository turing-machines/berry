import test from "node:test"
import assert from "node:assert/strict"
import { MemoryBlobStore, MemoryTape } from "../adapters/memory-storage.ts"
import { hostClock } from "../adapters/host-clock.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { Processor } from "../processor/processor.ts"
import { recordOfContent } from "../tape/block.ts"
import type { Hash } from "../tape/hash.ts"
import type { Clock, OffsetDateTime } from "../world/clock.ts"
import { DATE_TOOL, rfc3339, dateRead, timestamped, weekdayOf } from "../world/clock.ts"
import { peerMessage, senderOf } from "../world/peer.ts"
import { Port } from "../world/port.ts"
import { Processes } from "../world/processes.ts"

/**
 * The clock (§8): a device of the world, never a part of the processor
 * — time enters the machine as content alone: the timestamp a world's message
 * carries, the result of the date tool call. A test passes a FIXED
 * reading; the notation is pure over it.
 */

/** 2026-08-21 03:15:03 UTC — a Friday. */
const INSTANT = Date.UTC(2026, 7, 21, 3, 15, 3)
const fixed = (offsetMinutes: number): Clock => () => ({ epochMs: INSTANT, offsetMinutes })

test("the one statement: a fixed reading pins its RFC 3339 text on any host — the host's own offset, east or west, and its weekday", () => {
  assert.equal(rfc3339({ epochMs: INSTANT, offsetMinutes: 180 }), "2026-08-21T06:15:03+03:00")
  assert.equal(rfc3339({ epochMs: INSTANT, offsetMinutes: -330 }), "2026-08-20T21:45:03-05:30")
  assert.equal(rfc3339({ epochMs: INSTANT, offsetMinutes: 0 }), "2026-08-21T03:15:03+00:00")
  assert.equal(weekdayOf({ epochMs: INSTANT, offsetMinutes: 180 }), "Fri")
  assert.equal(weekdayOf({ epochMs: INSTANT, offsetMinutes: -330 }), "Thu") // the weekday follows the shifted instant
  // the host's clock reads the host: the instant now, the offset as the host keeps it
  const reading: OffsetDateTime = hostClock()
  assert.ok(Math.abs(reading.epochMs - Date.now()) < 60_000)
  assert.equal(reading.offsetMinutes, -new Date().getTimezoneOffset())
})

test("the timestamp is the event's second coordinate: the port leads the local world's message with { at }, joins a leading record, never overwrites a timestamp already there — and an unwired port timestamps nothing", () => {
  const processor = new Processor(new MemoryTape(), new ScriptedModel([]))
  const port = new Port(processor, fixed(180))
  const bare = processor.read(port.deliver("hello"))
  assert.ok(bare?.body.kind === "input")
  assert.deepEqual(bare.body.content, [{ kind: "json", value: { at: "2026-08-21T06:15:03+03:00" } }, { kind: "text", text: "hello" }])
  // a message that leads with its record (the names' ride) takes the timestamp INTO that record — one leading record: what it carries, when it was spoken
  const led = processor.read(port.deliver([{ kind: "json", value: { attachments: { "sha256:x": "clip.mp4" } } }, { kind: "text", text: "watch" }]))
  assert.ok(led?.body.kind === "input")
  assert.deepEqual(recordOfContent(led.body.content), { at: "2026-08-21T06:15:03+03:00", attachments: { "sha256:x": "clip.mp4" } })
  assert.equal(led.body.content.length, 2)
  // a timestamp already written by the hand nearest the event stands — a later hand never re-dates a message
  const dated = processor.read(port.deliver([{ kind: "json", value: { at: "2026-01-01T00:00:00+00:00", peer: "someone" } }]))
  assert.ok(dated?.body.kind === "input")
  assert.equal(recordOfContent(dated.body.content)?.["at"], "2026-01-01T00:00:00+00:00")
  // no clock, no timestamp: the embedded fixture and the spec kit are lawful machines without a time sense
  const timeless = new Processor(new MemoryTape(), new ScriptedModel([]))
  const mute = timeless.read(new Port(timeless).deliver("hello"))
  assert.ok(mute?.body.kind === "input")
  assert.deepEqual(mute.body.content, [{ kind: "text", text: "hello" }])
  assert.deepEqual(timestamped([], undefined), [])
})

test("the read is STORE CLOCK's road: the date tool call's pair carries the reading — now and the weekday — onto the tape; the compile stays a function of the tape", async () => {
  const processor = new Processor(new MemoryTape(), new ScriptedModel([]))
  const handler = dateRead({ clock: fixed(-330) })
  const outcome = await handler({ read: processor.read, scan: () => [], registers: { bindings: new Map() }, args: {}, call: `sha256:${"a".repeat(64)}` as Hash })
  assert.deepEqual(outcome.content, [{ kind: "json", value: { now: "2026-08-20T21:45:03-05:30", weekday: "Thu" } }])
  assert.equal(DATE_TOOL.name, "date")
})

test("a peer's message carries its SENDER's clock beside its sender — the endpoint still reads who spoke, and the same words at one moment stay one record", () => {
  const name = `ed25519:${"b".repeat(64)}`
  const contentOf = (draft: ReturnType<typeof peerMessage>) => (draft.body.kind === "input" ? draft.body.content : [])
  const message = peerMessage(name, [{ kind: "text", text: "hello" }], { clock: fixed(0) })
  assert.deepEqual(recordOfContent(contentOf(message)), { at: "2026-08-21T03:15:03+00:00", peer: name })
  assert.equal(senderOf(message.body), name)
  // timestamped once, as composed: the same sender, the same instant — the same bytes, the same address
  assert.deepEqual(peerMessage(name, [{ kind: "text", text: "hello" }], { clock: fixed(0) }), message)
  // unwired, the message leads with its sender alone
  assert.deepEqual(recordOfContent(contentOf(peerMessage(name, [{ kind: "text", text: "hello" }]))), { peer: name })
})

test("a program's frame is timestamped by the hand nearest it — the session manager — beside { process, stream }", () => {
  const processor = new Processor(new MemoryTape(), new ScriptedModel([]))
  const port = new Port(processor)
  const manager = new Processes({ port, blobs: new MemoryBlobStore(), clock: fixed(60) })
  const id = `sha256:${"c".repeat(64)}` as Hash
  const { content } = manager.frameParts(id, { stream: "stdout", part: { kind: "text", text: "tick" } })
  assert.deepEqual(recordOfContent(content), { at: "2026-08-21T04:15:03+01:00", process: id, stream: "stdout" })
  assert.deepEqual(content[1], { kind: "text", text: "tick" })
})
