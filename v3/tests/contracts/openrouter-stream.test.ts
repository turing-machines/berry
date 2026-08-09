import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { OpenRouterLlm } from "../../adapters/llm/openrouter.ts"
import type { LlmEvent } from "../../ports/llm.ts"

/**
 * The adapter against a provider that says exactly what a live one says.
 * No network: a local stream stands in for the wire, so every shape a tape
 * has shown — reasoning first, the whole answer in one delta, a call
 * written a chunk at a time — is a law here instead of a memory.
 */
const streamOf = async (
  chunks: readonly unknown[],
  options: Readonly<{ thinkingLimitMs?: number; chunkDelayMs?: number }> = {},
): Promise<readonly LlmEvent[]> => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    void (async () => {
      for (const chunk of chunks) {
        response.write(`data: ${JSON.stringify(chunk)}\n\n`)
        if (options.chunkDelayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.chunkDelayMs))
      }
      response.write("data: [DONE]\n\n")
      response.end()
    })()
  })
  server.listen(0)
  await once(server, "listening")
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  try {
    const llm = new OpenRouterLlm({
      apiKey: "test",
      baseUrl: base,
      ...(options.thinkingLimitMs !== undefined ? { thinkingLimitMs: options.thinkingLimitMs } : {}),
    })
    const events: LlmEvent[] = []
    for await (const event of llm.generate(
      { model: { provider: "openrouter", model: "test" } } as never,
      { system: [], messages: [{ role: "user", parts: [{ kind: "text", text: "hi" }] }], tools: [] } as never,
      new AbortController().signal,
    )) {
      events.push(event)
    }
    return events
  } finally {
    server.close()
  }
}

const chunk = (delta: unknown) => ({ id: "1", choices: [{ index: 0, delta }] })

test("what the provider sends is what the machine gets, in every shape a tape has shown", async () => {
  const events = await streamOf([
    chunk({ role: "assistant", content: "", reasoning: "weighing it" }),
    chunk({ content: "\n\nHello there, I" }),
    chunk({ content: " Berry" }),
  ])
  assert.deepEqual(events, [
    { kind: "reasoning", delta: "weighing it" },
    { kind: "text", delta: "Hello there, I" },
    { kind: "text", delta: " Berry" },
  ])
  // The whole answer in ONE delta, opening newlines and all — the live
  // shape that lost its first word before this layer kept count.
  assert.deepEqual(await streamOf([chunk({ content: "\n\nOkay, doing it." })]), [
    { kind: "text", delta: "Okay, doing it." },
  ])
})

test("a call being written says so, though it says no word", async () => {
  // The live class: a model writing a game file into a call sends
  // kilobytes and not one text delta, and a surface showing only text
  // freezes exactly as a dead connection does.
  const events = await streamOf([
    chunk({ tool_calls: [{ index: 0, function: { name: "write_file", arguments: '{"file":"a.js",' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: '"content":"…"}' } }] }),
  ])
  assert.deepEqual(events, [
    { kind: "drafting", characters: 15 },
    { kind: "drafting", characters: 14 },
    { kind: "tool_call", tool: "write_file", input: { file: "a.js", content: "…" } },
  ])
})

test("a stray reasoning marker dies on the wire, and nothing else does", async () => {
  assert.deepEqual(await streamOf([chunk({ content: "</mm:think>" }), chunk({ content: "\n\nAnswer" })]), [
    { kind: "text", delta: "Answer" },
  ])
})

test("reasoning under every spelling is aliveness, including details riding alone", async () => {
  // The live trace's own shape: reasoning_details as a list of text parts.
  // A provider sending ONLY it used to read as silence — no thinking
  // phase, no counter, and a stream of pure reasoning never met its wall.
  const events = await streamOf([
    chunk({ role: "assistant", content: "", reasoning_details: [{ type: "reasoning.text", text: "weighing " }, { type: "reasoning.text", text: "it" }] }),
    chunk({ content: "done" }),
  ])
  assert.deepEqual(events, [
    { kind: "reasoning", delta: "weighing it" },
    { kind: "text", delta: "done" },
  ])
})

test("a call-bearing pass hands over its carry; a call-less pass does not", async () => {
  // The continuation contract: what the model reasoned before a call rides
  // back with the batch, in the provider's own structure. A pass without
  // calls is never continued, so its reasoning leaves with the stream.
  const withCall = await streamOf([
    chunk({ reasoning_details: [{ type: "reasoning.text", text: "the " }] }),
    chunk({ reasoning_details: [{ type: "reasoning.text", text: "plan" }] }),
    chunk({ tool_calls: [{ index: 0, function: { name: "bash", arguments: "{}" } }] }),
  ])
  assert.deepEqual(withCall[withCall.length - 2], {
    kind: "carry",
    value: { reasoning_details: [{ type: "reasoning.text", text: "the plan" }] },
  })
  assert.deepEqual(withCall[withCall.length - 1], { kind: "tool_call", tool: "bash", input: {} })

  const noCall = await streamOf([chunk({ reasoning: "hm" }), chunk({ content: "answer" })])
  assert.ok(noCall.every((event) => event.kind !== "carry"))
})

test("aliveness without output meets the wall, whatever shape the chunks take", async () => {
  // A stream of chunks the reader knows nothing about: every arrival
  // refreshes the silence guard, nothing is ever produced. The wall is
  // judged per CHUNK — judged only on reasoning deltas, this stream would
  // outlive any limit.
  const strange = Array.from({ length: 6 }, () => chunk({ keepalive: true }))
  // Its own code, never llm_timeout's: silence is the wire's failure, this
  // one is the window's, and the scheduler treats the two differently.
  await assert.rejects(
    () => streamOf(strange, { thinkingLimitMs: 10, chunkDelayMs: 8 }),
    (error: Error) => /llm_no_progress/.test(error.message) && /without producing any output/.test(error.message),
  )
  // And a slow first answer SURVIVES the wall: the chunk that carries the
  // words is read before it is judged.
  const slow = await streamOf(
    [chunk({ role: "assistant", content: "", reasoning: "hm" }), chunk({ content: "late but here" })],
    { thinkingLimitMs: 10, chunkDelayMs: 25 },
  )
  assert.deepEqual(slow[slow.length - 1], { kind: "text", delta: "late but here" })
})
