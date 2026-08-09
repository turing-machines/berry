import { test } from "node:test"
import assert from "node:assert/strict"
import { ProviderText } from "../../adapters/llm/provider-text.ts"
import { carrierOf, contentText } from "../../adapters/llm/wire-text.ts"

/**
 * The whole path from the wire to the machine: read the chunk, scrub the
 * two things a provider adds, pass everything else byte for byte.
 */
const run = (deltas: readonly string[]): string => {
  const words = new ProviderText()
  let text = ""
  for (const delta of deltas) text += words.push(delta) ?? ""
  return text + (words.flush() ?? "")
}

test("every word the provider sent reaches the machine, whatever the chunking", () => {
  // The shapes a live provider actually produces, including the whole
  // answer in one delta and the opening newlines it comes with.
  assert.equal(run(["\n\nHello there, friend"]), "Hello there, friend")
  assert.equal(run(["\n\n", "Hello", ", friend"]), "Hello, friend")
  assert.equal(run(["\n\nHello", ", friend"]), "Hello, friend")
  assert.equal(run(["O", "kay, "]), "Okay, ")
  // Whitespace INSIDE the answer is the model's own and is never touched.
  assert.equal(run(["one", "\n\ntwo"]), "one\n\ntwo")
  // A marker split across deltas dies without taking a character with it.
  assert.equal(run(["</mm:th", "ink>", "Hello"]), "Hello")
  // Once words have started, the whitespace between them is the model's
  // own: only the channel's OPENING noise is dropped.
  assert.equal(run(["<mm:think>plan</mm:think>", "\n\nAnswer"]), "plan\n\nAnswer")
  // A tail that looked like a marker and was not still arrives.
  assert.equal(run(["Answer <mm:th"]), "Answer <mm:th")
})

test("every content shape a provider reaches for yields its text", () => {
  assert.equal(contentText("Hello"), "Hello")
  assert.equal(contentText([{ type: "text", text: "He" }, { type: "text", text: "llo" }]), "Hello")
  // A lone part written without its array — the shape a provider reaches
  // for at the very first delta, and a whole first word if it is dropped.
  assert.equal(contentText({ type: "text", text: "Hello" }), "Hello")
  assert.equal(contentText(["He", { text: "llo" }]), "Hello")
  // Nothing to read is not a fault: the other channels carry it.
  assert.equal(contentText({ type: "image_url", image_url: { url: "data:…" } }), "")
  assert.equal(contentText(undefined), "")
  assert.equal(contentText(null), "")
  assert.equal(contentText(42), "")
})

test("the carrier is the delta while streaming and the message when not", () => {
  assert.deepEqual(carrierOf({ index: 0, delta: { content: "hi" } }), { content: "hi" })
  // A provider answering a stream with a whole message: read only for its
  // delta, such a chunk arrives empty and its words are gone.
  assert.deepEqual(carrierOf({ index: 0, message: { role: "assistant", content: "hi" } }), {
    role: "assistant",
    content: "hi",
  })
  assert.equal(carrierOf({ index: 0, finish_reason: "stop" }), undefined)
  assert.equal(carrierOf(undefined), undefined)
})
