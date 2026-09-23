import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { RecordingClient, type RecordingState } from "../clients/app/src/recording-client.ts"
import { CALL_CAPTURE, nativeMicrophoneConstraints, RECORDING_CAPTURE, type CallMedia } from "../clients/app/src/call-media-port.ts"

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

test("capture attaches to a model-invoked recording by its existing session identity", async () => {
  const wire = new Wire(), sessid = `sha256:${"cd".repeat(32)}`
  const client = new RecordingClient("ws://test/record", { socket: async () => wire as unknown as WebSocket, media: async () => media(() => {}) }, () => {}, sessid)
  await setImmediate()
  wire.receive({ type: "available", iceServers: [] })
  await setImmediate()
  assert.deepEqual(wire.sent.filter(value => value.type === "start"), [{ type: "start", device: "phone", sessid }], "the device names where the voice was captured (Node, like a phone, has no document)")
  wire.receive({ type: "ready", recording: "sha256:recording" })
  client.close()
  assert.equal(wire.sent.filter(value => value.type === "start").length, 1)
})

test("a recording starts on the offer without a model, names its recording when ready, and explains its own endings", async () => {
  const wire = new Wire()
  const states: RecordingState[] = []
  let closed = 0
  let profile: unknown
  const client = new RecordingClient("ws://test/record", { socket: async () => wire as unknown as WebSocket, media: async (_ice, _send, _fail, capture) => { profile = capture; return media(() => { closed++ }) } }, state => states.push(state))
  assert.equal(client.kind, "recording")
  assert.deepEqual(states, [{ phase: "connecting" }])
  await setImmediate()
  wire.receive({ type: "available", iceServers: [] })
  await setImmediate()
  assert.deepEqual(wire.sent.filter(value => value.type === "start"), [{ type: "start", device: "phone" }], "a recording start names no model, only the device it captures on")
  assert.deepEqual(profile, { echoCancellation: false, noiseSuppression: false, autoGainControl: false, system: true }, "a recording keeps the room as it sounds, adapts no gain, and takes what the computer plays where the platform gives it")
  assert.deepEqual(nativeMicrophoneConstraints(RECORDING_CAPTURE), { googEchoCancellation: false, googNoiseSuppression: false, googAutoGainControl: false },
    "native WebRTC reads only the goog* switches: under the standard names Android kept its echo canceller and noise suppressor on")
  assert.deepEqual(nativeMicrophoneConstraints(CALL_CAPTURE), { googEchoCancellation: true, googNoiseSuppression: true, googAutoGainControl: true })
  wire.receive({ type: "ready", recording: "sha256:recording" })
  assert.deepEqual(states.at(-1), { phase: "active", recording: "sha256:recording" })
  assert.equal(client.recording, "sha256:recording")
  wire.receive({ type: "ended", code: "speech_duration_expired" })
  assert.equal(states.at(-1)?.phase, "ended")
  assert.match(states.at(-1)?.error ?? "", /time limit.*saved/i)
  assert.equal(closed, 1)
  const denied = new Wire()
  let last!: RecordingState
  new RecordingClient("ws://test/record", { socket: async () => denied as unknown as WebSocket, media: async () => { throw new DOMException("denied", "NotAllowedError") } }, state => { last = state })
  await setImmediate()
  denied.receive({ type: "available", iceServers: [] })
  await setImmediate()
  assert.equal(last.phase, "ended")
  assert.match(last.error ?? "", /microphone access.*record/i)
  assert.equal(denied.sent.some(value => value.type === "start"), false)
})
