import { test } from "node:test"
import assert from "node:assert/strict"
import { faultGate, reportOf } from "../../clients/glass/src/page-report.ts"

/** §12.2/§7.8 at the frame: the one postMessage reading and the fault
 * gate — pure, so the laws witness without a browser. */

test("§12.2 one reading — an {event} husk unwraps, a {fault} is the death report, anything else travels whole", () => {
  assert.deepEqual(reportOf({ event: { choice: "yes" } }), { event: { choice: "yes" } })
  assert.deepEqual(reportOf({ fault: { code: "page_error" } }), { fault: { code: "page_error" } })
  // a report that is not a husk travels whole — the door owns validation
  assert.deepEqual(reportOf({ choice: "yes" }), { event: { choice: "yes" } })
  assert.deepEqual(reportOf("plain words"), { event: "plain words" })
  assert.deepEqual(reportOf(null), { event: null })
  // two keys are no husk — the page's own shape travels untouched
  assert.deepEqual(reportOf({ event: 1, extra: 2 }), { event: { event: 1, extra: 2 } })
})

test("§7.8 the gate stops fault echoes at the source — first sighting teaches, identical echoes stop, events never dedupe", () => {
  const gate = faultGate()
  assert.equal(gate({ fault: { code: "page_error", detail: { line: 3 } } }), true)
  assert.equal(gate({ fault: { code: "page_error", detail: { line: 3 } } }), false) // the echo stops here
  assert.equal(gate({ fault: { code: "page_error", detail: { line: 4 } } }), true) // a different fault teaches
  assert.equal(gate({ event: { tick: 1 } }), true)
  assert.equal(gate({ event: { tick: 1 } }), true) // an identical event is a fact each time
})

test("§7.8 each frame mounts a fresh gate — a re-raised page reports its first fault once more", () => {
  const first = faultGate()
  assert.equal(first({ fault: { code: "page_error" } }), true)
  const second = faultGate()
  assert.equal(second({ fault: { code: "page_error" } }), true)
})
