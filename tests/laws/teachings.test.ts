import { test } from "node:test"
import assert from "node:assert/strict"
import { closureArrivalNote, FAILED_PASS_ACT } from "../../mmi/teachings.ts"

/**
 * §17: the standing wordings Machine lands as evidence or input.
 * These strings ARE model-facing law — a reworded teaching changes
 * what every future pass learns, so the load-bearing clauses pin
 * here; cosmetic rewording stays free.
 */

test("§10.13 the failed-pass teaching carries the one act that can change the window — and closes the self-reading loop", () => {
  assert.ok(FAILED_PASS_ACT.includes("do the WORK"), "the teaching demands the act, not an acknowledgment")
  assert.ok(FAILED_PASS_ACT.includes("HTTP door"), "the self-reading dead end is named — a failed pass once burned retries reading the machine's own doors")
})

test("§5.6/§7.1 the arrival note teaches adoption beside inertness — told just 'no entry', a live machine rebuilt a tool the closure already carried", () => {
  const bare = closureArrivalNote(false)
  assert.ok(bare.includes("inert"), "inertness is stated")
  assert.ok(bare.includes("sys_load") && bare.includes("adopt"), "both gestures are taught: read it, adopt it")
  assert.ok(bare.includes("never by rebuilding"), "the scar's exact lesson rides the note")
  const withEntries = closureArrivalNote(true)
  assert.ok(withEntries.startsWith(bare), "the entry teaching extends the bare note, never replaces it")
  assert.ok(withEntries.includes("never takes effect from an import"), "§8: a key inside an imported record does not travel")
  assert.ok(withEntries.includes("sys_store"), "the adoption gesture is spelled as one call")
})
