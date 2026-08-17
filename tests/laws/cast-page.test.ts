import { test } from "node:test"
import assert from "node:assert/strict"
import { castPage } from "../../server/display/cast-page.ts"
import { USER_FOCUS_TTL_MS } from "../../machine/display/focus.ts"

/**
 * §12: the machine-authored cast viewer — trusted glass every cast
 * view receives identically. Its contract with the cast door is a set
 * of relative routes and the §12.11 presence law; unwitnessed, a
 * renamed route or a drifted heartbeat pace would break every viewer
 * at once and no test would redden.
 */

const page = castPage(`a <title> with "marks" & such`)

test("§12 the viewer speaks the cast door's relative routes — frames in over SSE, input/ack/geometry/focus out; nothing here holds an address", () => {
  for (const route of ["'stream'", "'ack'", "'geometry'", "'input'", "'focus'"]) {
    assert.ok(page.includes(route), `the ${route} route stands`)
  }
  assert.ok(page.includes("const base = location.pathname"), "every route is relative to the page's own /cast/<token>/ base")
  assert.ok(!page.includes("http://") && !page.includes("https://"), "the machine does not know its door's address — no absolute address may appear")
})

test("§12.11 the heartbeat DERIVES from the claim window — half the TTL, so two beats always land inside one claim", () => {
  assert.ok(page.includes(`setInterval(presence, ${Math.floor(USER_FOCUS_TTL_MS / 2)})`), "the pace is derived, never a second spelling")
  assert.ok(page.includes("post('focus', { present: false })"), "blur states absence — presence is evidence, both ways")
})

test("§12.2 the title lands escaped — page content can never break out of the machine-authored markup", () => {
  assert.ok(!page.includes(`<title>a <title>`), "raw angle brackets never land")
  assert.ok(page.includes("&#60;title&#62;"), "the title's markup arrives as text")
})

test("§12.11 per-frame acknowledgment rides the render — the presentation proof answers the frame it painted", () => {
  assert.ok(page.includes("post('ack', { seq: frame.seq })"), "each frame acks its own seq")
  assert.ok(page.includes("requestAnimationFrame"), "the ack follows the PAINT, not the fetch — presentation, not receipt")
})
