import { test } from "node:test"
import assert from "node:assert/strict"
import type { ModelEvent } from "../../ports/model.ts"
import { foldPass } from "../../mmi/decode.ts"

const stream = (...events: readonly ModelEvent[]): AsyncIterable<ModelEvent> =>
  (async function* () {
    yield* events
  })()

test("§17 decode is a fold: text accumulates, the carry surfaces, reasoning volume is monotone", async () => {
  const pass = await foldPass(
    stream(
      { kind: "reasoning", volume: 10 },
      { kind: "text", delta: "Hel" },
      { kind: "reasoning", volume: 40 },
      { kind: "text", delta: "lo" },
      { kind: "end", carry: { plan: "opaque" } },
    ),
  )
  assert.equal(pass.text, "Hello")
  // reasoning stays transient (§10.10): the decoded pass carries no volume
  assert.deepEqual(pass.carry, { plan: "opaque" })
})

test("§17 call fragments assemble by index in first-seen order", async () => {
  const pass = await foldPass(
    stream(
      { kind: "call", index: 0, tool: "sys_read", inputDelta: '{"address":' },
      { kind: "call", index: 1, tool: "search", inputDelta: '{"q":"x"}' },
      { kind: "call", index: 0, tool: "sys_read", inputDelta: '{"ref":"a"}}' },
      { kind: "end", carry: null },
    ),
  )
  assert.deepEqual(pass.calls.map((c) => c.tool), ["sys_read", "search"])
  assert.deepEqual(pass.calls[0]?.input, { address: { ref: "a" } })
  assert.deepEqual(pass.calls[1]?.input, { q: "x" })
})

test("§14.6 input that never parses stays the raw string with its reading — the pass survives", async () => {
  const pass = await foldPass(stream({ kind: "call", index: 0, tool: "search", inputDelta: "not json {" }, { kind: "end", carry: null }))
  assert.equal(pass.calls[0]?.input, "not json {")
  assert.deepEqual(pass.calls[0]?.readings, ["input_not_json"])
})

test("§17 Priors 5: identical consecutive calls collapse into the first carrying the count", async () => {
  const pass = await foldPass(
    stream(
      { kind: "call", index: 0, tool: "search", inputDelta: '{"q":"same"}' },
      { kind: "call", index: 1, tool: "search", inputDelta: '{"q":"same"}' },
      { kind: "call", index: 2, tool: "search", inputDelta: '{"q":"same"}' },
      { kind: "call", index: 3, tool: "search", inputDelta: '{"q":"other"}' },
      { kind: "end", carry: null },
    ),
  )
  assert.deepEqual(pass.calls.map((c) => ({ tool: c.tool, repeated: c.repeated })), [
    { tool: "search", repeated: 3 },
    { tool: "search", repeated: 1 },
  ])
})

test("media units ride whole; an empty input reads as {}", async () => {
  const bytes = new TextEncoder().encode("png-ish")
  const pass = await foldPass(
    stream({ kind: "media", mediaType: "image/png", bytes }, { kind: "call", index: 0, tool: "sys_close", inputDelta: "" }, { kind: "end", carry: null }),
  )
  assert.deepEqual(pass.media, [{ mediaType: "image/png", bytes }])
  assert.deepEqual(pass.calls[0]?.input, {})
})
