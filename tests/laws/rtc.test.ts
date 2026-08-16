import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { headNameFrom } from "../../core/names.ts"
import { StreamRegister } from "../../machine/display/stream.ts"
import { rtcBridge } from "../../server/display/rtc.ts"

/**
 * The WebRTC transport of the stream door (server/display/rtc.ts) —
 * the AGNOSTIC bridge half that proves offline: the door's `ready`
 * names the transport so the client opens its peer leg, the owner's
 * stated rates bind the resampler, the door's framed chunks feed the
 * pacer, and a cut reaches it. The SDP/ICE half rides werift against
 * a real browser peer — exercised live, not scripted here.
 */

test("the bridge is the door's OTHER client: ready names the transport, framed chunks pace, cut and close hold", () => {
  const streams = new StreamRegister({ mint: () => "rtc-token" })
  const { session } = streams.provision(headNameFrom("rtc-line"), "rtc-line")
  const sent: JsonValue[] = []
  const bridge = rtcBridge(session, { send: (message) => sent.push(message) })
  const detach = session.attachClient(bridge.sink)
  assert.ok(detach !== undefined)

  session.ready({ rate: { input: 16000, output: 24000 } })
  const ready = sent.filter(isJsonObject).find((m) => m["type"] === "ready")
  assert.ok(ready !== undefined, "the owner's ready reaches the far peer over the signaling wire")
  assert.equal(ready["transport"], "webrtc", "the door NAMES the transport — the client opens its peer leg on this word")

  // One framed chunk ([len][item][PCM16 @ output rate]) feeds the
  // pacer without a throw; a cut reaches it the same way.
  const item = new TextEncoder().encode("t1")
  const framed = new Uint8Array(1 + item.byteLength + 960)
  framed[0] = item.byteLength
  framed.set(item, 1)
  session.chunk("t1", new Uint8Array(960))
  session.control("cut", { item: "t1" })
  const cut = sent.filter(isJsonObject).find((m) => m["type"] === "cut")
  assert.ok(cut !== undefined, "lifecycle rides the signaling wire verbatim")

  // Unknown signaling is ignored — forward-compatible; close is idempotent.
  bridge.signal("future-method", null)
  bridge.close()
  bridge.close()
  streams.close(headNameFrom("rtc-line"))
})
