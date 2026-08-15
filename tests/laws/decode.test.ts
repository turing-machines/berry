import { test } from "node:test"
import assert from "node:assert/strict"
import type { ModelEvent } from "../../ports/model.ts"
import { foldPass } from "../../mmi/decode.ts"

const stream = (...events: readonly ModelEvent[]): AsyncIterable<ModelEvent> =>
  (async function* () {
    yield* events
  })()

test("§17 decode is a fold: text accumulates, the carry surfaces, and transient heartbeats leave no content", async () => {
  const pass = await foldPass(
    stream(
      { kind: "reasoning", tokens: 10 },
      { kind: "progress" },
      { kind: "text", delta: "Hel" },
      { kind: "reasoning", tokens: 40 },
      { kind: "text", delta: "lo" },
      { kind: "end", carry: { plan: "opaque" }, usage: null },
    ),
  )
  assert.equal(pass.text, "Hello")
  // Heartbeats stay transient (§10.10): the decoded pass carries neither kind.
  assert.deepEqual(pass.carry, { plan: "opaque" })
})

test("§17 call fragments assemble by index in first-seen order", async () => {
  const pass = await foldPass(
    stream(
      { kind: "call", index: 0, tool: "sys_load", inputDelta: '{"key":', tokens: 0 },
      { kind: "call", index: 1, tool: "search", inputDelta: '{"q":"x"}', tokens: 0 },
      { kind: "call", index: 0, tool: "sys_load", inputDelta: '{"ref":"a"}}', tokens: 0 },
      { kind: "end", carry: null, usage: null },
    ),
  )
  assert.deepEqual(pass.calls.map((c) => c.tool), ["sys_load", "search"])
  assert.deepEqual(pass.calls[0]?.input, { key: { ref: "a" } })
  assert.deepEqual(pass.calls[1]?.input, { q: "x" })
})

test("§14.6 input that never parses stays the raw string — the pass survives", async () => {
  const pass = await foldPass(stream({ kind: "call", index: 0, tool: "search", inputDelta: "not json {", tokens: 0 }, { kind: "end", carry: null, usage: null }))
  assert.equal(pass.calls[0]?.input, "not json {")
})

test("§17 Priors 2: a string husk holding one JSON object IS the call input — a double-encoded emission reads, never rides raw to the program", async () => {
  // The live tape: a model stringified a whole bash input — the husk
  // passed to the program verbatim, which refused with its own fault
  // after the Computer spawn was already burned.
  const husk = JSON.stringify(JSON.stringify({ command: "echo hi" }))
  const pass = await foldPass(stream({ kind: "call", index: 0, tool: "bash", inputDelta: husk, tokens: 0 }, { kind: "end", carry: null, usage: null }))
  assert.deepEqual(pass.calls[0]?.input, { command: "echo hi" })
  // a string whose content is not an object stays itself — no invented reading
  const plain = await foldPass(
    stream({ kind: "call", index: 0, tool: "search", inputDelta: JSON.stringify("just words"), tokens: 0 }, { kind: "end", carry: null, usage: null }),
  )
  assert.equal(plain.calls[0]?.input, "just words")
  const array = await foldPass(
    stream({ kind: "call", index: 0, tool: "search", inputDelta: JSON.stringify(JSON.stringify([1, 2])), tokens: 0 }, { kind: "end", carry: null, usage: null }),
  )
  assert.equal(array.calls[0]?.input, JSON.stringify([1, 2]))
})

test("§17 Priors 5: identical consecutive calls collapse into the first carrying the count", async () => {
  const pass = await foldPass(
    stream(
      { kind: "call", index: 0, tool: "search", inputDelta: '{"q":"same"}', tokens: 0 },
      { kind: "call", index: 1, tool: "search", inputDelta: '{"q":"same"}', tokens: 0 },
      { kind: "call", index: 2, tool: "search", inputDelta: '{"q":"same"}', tokens: 0 },
      { kind: "call", index: 3, tool: "search", inputDelta: '{"q":"other"}', tokens: 0 },
      { kind: "end", carry: null, usage: null },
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
    stream({ kind: "media", mediaType: "image/png", bytes }, { kind: "call", index: 0, tool: "sys_close", inputDelta: "", tokens: 0 }, { kind: "end", carry: null, usage: null }),
  )
  assert.deepEqual(pass.media, [{ mediaType: "image/png", bytes }])
  assert.deepEqual(pass.calls[0]?.input, {})
})

test("§10.10 foldPass carries the provider's usage — the pass's settlement fact beside observation's live copy", async () => {
  const pass = await foldPass(
    stream(
      { kind: "text", delta: "hi" },
      { kind: "end", carry: null, usage: { input: 42, output: 7, reasoning: 3 } },
    ),
  )
  assert.deepEqual(pass.usage, { input: 42, output: 7, reasoning: 3 })
  const unstated = await foldPass(stream({ kind: "text", delta: "hi" }, { kind: "end", carry: null, usage: null }))
  assert.equal(unstated.usage, null)
})
