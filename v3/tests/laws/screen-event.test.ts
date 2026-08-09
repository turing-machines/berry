import { test } from "node:test"
import assert from "node:assert/strict"
import { readScreenEvent, sameScreenEvent, scrubJson } from "../../server/http.ts"
import { processReferencedBlocks } from "../../core/process.ts"

const DIGEST = `sha256:${"b".repeat(64)}`

test("the screen-event door reads a bare id and a { block } address alike, refuses shapelessness", () => {
  // The screen names the blob BLOCK the surface rendered; both spellings a
  // client naturally produces read to one canonical address.
  const bare = readScreenEvent({ screen: DIGEST, event: { pressed: "refresh" } })
  assert.equal(bare?.screen, DIGEST)
  const addressed = readScreenEvent({ screen: { block: DIGEST }, event: 1 })
  assert.equal(addressed?.screen, DIGEST)
  assert.equal(readScreenEvent({ event: {} }), undefined)
  assert.equal(readScreenEvent({ screen: DIGEST }), undefined)
  assert.equal(readScreenEvent({ screen: "not-a-digest", event: {} }), undefined)
})

test("a screen event scrubs as its serialization; an unscrubbable event is refused, never half-landed", () => {
  const redact = (text: string): string => text.replaceAll("hunter2", "[redacted KEY, 7 chars]")
  assert.deepEqual(scrubJson(redact, { token: "hunter2", keep: 1 }), {
    token: "[redacted KEY, 7 chars]",
    keep: 1,
  })
  // A redactor that breaks the JSON shape refuses the event instead of
  // landing a mangled act on the record.
  const breaking = (text: string): string => text.replaceAll("hunter2", '"broken')
  assert.equal(scrubJson(breaking, { token: "hunter2" }), undefined)
})

test("an identical unlanded screen event is recognized for coalescing; near-misses are not", () => {
  // The live-tape class: a page posted `ready` on every reload; each ping
  // re-enqueued the same content-addressed block and burned a model turn
  // ("acknowledged the third ready"). Waiting-identical is zero information.
  const value = { screen: { block: DIGEST }, event: { action: "ready" } }
  const queued = { role: "user", parts: [{ kind: "json", value }] }
  assert.equal(sameScreenEvent(queued, value), true)
  assert.equal(sameScreenEvent(queued, { screen: { block: DIGEST }, event: { action: "count", value: 1 } }), false)
  assert.equal(sameScreenEvent({ role: "user", parts: [{ kind: "text", text: "ready" }] }, value), false)
  assert.equal(sameScreenEvent({ role: "assistant", parts: [{ kind: "json", value }] }, value), false)
})

test("a process record references the artifact its part names — and nothing else", () => {
  // The live-tape class: a text/html blob delivered as a process record
  // never reached the surface — the page linker read message references
  // only, so the screen the model produced rendered as "[process …]".
  const pid = `process:v1:main:${"c".repeat(64)}`
  assert.deepEqual(
    processReferencedBlocks({ process: pid, event: "stdout", part: { kind: "block", block: DIGEST } }),
    [DIGEST],
  )
  assert.deepEqual(processReferencedBlocks({ process: pid, event: "stdout", part: { kind: "text", text: "x" } }), [])
  assert.deepEqual(processReferencedBlocks({ process: pid, event: "exit", code: 0, signal: null }), [])
  assert.deepEqual(processReferencedBlocks({ garbage: true }), [])
})
