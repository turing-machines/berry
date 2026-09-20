import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { CallClient, type CallState } from "../clients/app/src/call-client.ts"
import type { CallMedia } from "../clients/app/src/call-media-port.ts"
import { callCaptions } from "../clients/app/src/call-captions.ts"

class Wire {
  readyState = 1
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  sent: any[] = []
  closed = 0
  send(text: string) { this.sent.push(JSON.parse(text)) }
  close() { this.closed++; this.onclose?.() }
  receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }) }
}
const media = (close: () => void): CallMedia => ({ offer: async () => {}, signal: async () => {}, mute() {}, close })

test("capture attaches to a model-invoked call by its existing session identity", async () => {
  const wire = new Wire(), sessid = `sha256:${"ab".repeat(32)}`
  const client = new CallClient("ws://test", { socket: async () => wire as unknown as WebSocket, media: async () => media(() => {}) }, () => {}, sessid)
  await setImmediate()
  wire.receive({ type: "available", models: ["voice"] })
  await setImmediate()
  const starts = wire.sent.filter(value => value.type === "start")
  assert.equal(starts.length, 1)
  assert.equal(starts[0].sessid, sessid)
  wire.receive({ type: "ready", sessid })
  client.close()
  assert.equal(wire.sent.filter(value => value.type === "start").length, 1)
})

test("hangup during a microphone prompt releases the late capture without starting inference", async () => {
  const wire = new Wire()
  let capture!: (value: CallMedia) => void
  const states: CallState[] = []
  let closed = 0
  const client = new CallClient("ws://test", { socket: async () => wire as unknown as WebSocket, media: () => new Promise(resolve => { capture = resolve }) }, state => states.push(state))
  await setImmediate()
  wire.receive({ type: "available", models: ["voice"], iceServers: [] })
  client.close()
  capture(media(() => { closed++ }))
  await setImmediate()
  assert.equal(closed, 1)
  assert.equal(wire.sent.some(value => value.type === "start"), false)
  assert.equal(states.at(-1)?.phase, "ended")
  assert.equal(wire.closed, 1)
})

test("provider errors explain the cause and release capture without redial", async () => {
  const wire = new Wire()
  let state!: CallState
  let closed = 0
  new CallClient("ws://test", { socket: async () => wire as unknown as WebSocket, media: async () => media(() => { closed++ }) }, value => { state = value })
  await setImmediate()
  wire.receive({ type: "available", models: ["voice"] })
  await setImmediate()
  wire.receive({ type: "ready", sessid: "sessid" })
  wire.receive({ type: "ended", code: "gemini_ws_1011" })
  assert.equal(state.phase, "ended")
  assert.match(state.error!, /interrupted.*conversation is saved/i)
  assert.doesNotMatch(state.error!, /1011|repeat your last request/)
  assert.equal(closed, 1)
  assert.equal(wire.sent.filter(value => value.type === "start").length, 1)
})

test("denied microphone is terminal and a later call can connect and hang up", async () => {
  const wire = new Wire()
  let state!: CallState
  new CallClient("ws://test", { socket: async () => wire as unknown as WebSocket, media: async () => { throw new DOMException("denied", "NotAllowedError") } }, value => { state = value })
  await setImmediate()
  wire.receive({ type: "available", models: ["voice"] })
  await setImmediate()
  assert.equal(state.phase, "ended")
  assert.match(state.error!, /microphone/)
  const next = new Wire()
  let closed = 0
  const client = new CallClient("ws://test", { socket: async () => next as unknown as WebSocket, media: async () => media(() => { closed++ }) }, value => { state = value })
  await setImmediate()
  next.receive({ type: "available", models: ["voice"] })
  await setImmediate()
  assert.equal(next.sent[0].type, "start")
  assert.equal(next.sent[0].model, "voice")
  assert.ok(next.sent[0].languages === undefined || (Array.isArray(next.sent[0].languages) && next.sent[0].languages.length <= 4), "the client's languages ride as a hint when it knows them")
  next.receive({ type: "ready", sessid: "sessid" })
  assert.equal(state.phase, "active")
  client.close()
  client.close()
  assert.equal(closed, 1)
  assert.equal(state.phase, "ended")
})

test("a call's captions stand under its session at once, give way when the record holds them, and end with the call", async () => {
  const wire = new Wire()
  let state!: CallState
  const client = new CallClient("ws://test", { socket: async () => wire as unknown as WebSocket, media: async () => media(() => {}) }, value => { state = value })
  await setImmediate()
  wire.receive({ type: "available", models: ["voice"] })
  await setImmediate()
  wire.receive({ type: "ready", sessid: "sessid" })
  wire.receive({ type: "caption", side: "heard", text: "What is on" })
  wire.receive({ type: "caption", side: "said", text: "A map" })
  assert.deepEqual(callCaptions.snapshot(), { sessid: "sessid", heard: "What is on", said: "A map" })
  wire.receive({ type: "caption", side: "heard", text: "" })
  assert.equal(callCaptions.snapshot().heard, "What is on", "the words stand until the feed shows the record's row")
  callCaptions.recorded()
  assert.deepEqual(callCaptions.snapshot(), { sessid: "sessid", heard: "", said: "A map" }, "only the side the record holds gives way")
  assert.equal(state.phase, "active", "a caption is no fault")
  client.close()
  assert.deepEqual(callCaptions.snapshot(), { heard: "", said: "" })
})
