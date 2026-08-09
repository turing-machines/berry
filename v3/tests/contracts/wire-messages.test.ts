import { test } from "node:test"
import assert from "node:assert/strict"
import type { LlmContext } from "../../ports/llm.ts"
import { wireMessages } from "../../adapters/llm/wire-messages.ts"

/**
 * ONE PASS, ONE ASSISTANT MESSAGE. The wire contract for continuing past
 * a tool call: hand back the message the model produced — content, the
 * call batch and the continuation carry together, unmodified. The class
 * this pins: the projection split a pass into a bare text message and a
 * contentless batch, and never returned the carry at all, so every
 * continuation started from the model's visible words alone.
 */
const keep = (text: string): string => text

const CARRY = { reasoning_details: [{ type: "reasoning.text", text: "the plan" }] }

test("a pass's text, batch and carry reconstruct as the one message the model produced", () => {
  const context = {
    system: ["be brief"],
    messages: [
      { role: "user", parts: [{ kind: "text", text: "make a game" }] },
      { role: "assistant", parts: [{ kind: "text", text: "checking first" }] },
      { role: "tool_call", call: "sha256:aa", tool: "bash", input: { command: "echo ready" }, carry: CARRY },
      { role: "tool_result", call: "sha256:aa", tool: "bash", rendered: { stdout: "ready" } },
    ],
    tools: [],
  } as unknown as LlmContext
  assert.deepEqual(wireMessages(context, keep), [
    { role: "system", content: "be brief" },
    { role: "user", content: [{ type: "text", text: "make a game" }] },
    {
      role: "assistant",
      content: "checking first",
      tool_calls: [{ id: "sha256:aa", type: "function", function: { name: "bash", arguments: '{"command":"echo ready"}' } }],
      reasoning_details: CARRY.reasoning_details,
    },
    { role: "tool", tool_call_id: "sha256:aa", content: '{"stdout":"ready"}' },
  ])
})

test("a batch with no words keeps null content and still returns its carry", () => {
  const context = {
    system: [],
    messages: [{ role: "tool_call", call: "sha256:bb", tool: "sys_read", input: { at: "x" }, carry: { reasoning: "why" } }],
    tools: [],
  } as unknown as LlmContext
  const wire = wireMessages(context, keep)
  assert.deepEqual(wire, [
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "sha256:bb", type: "function", function: { name: "sys_read", arguments: '{"at":"x"}' } }],
      reasoning: "why",
    },
  ])
})

test("passes without calls stay separate plain messages and carry nothing", () => {
  const context = {
    system: [],
    messages: [
      { role: "assistant", parts: [{ kind: "text", text: "first pass" }] },
      { role: "assistant", parts: [{ kind: "text", text: "second pass" }] },
      { role: "user", parts: [{ kind: "text", text: "go on" }] },
    ],
    tools: [],
  } as unknown as LlmContext
  assert.deepEqual(wireMessages(context, keep), [
    { role: "assistant", content: "first pass" },
    { role: "assistant", content: "second pass" },
    { role: "user", content: [{ type: "text", text: "go on" }] },
  ])
})

test("the descriptor line the wire prints reads back as the pin it teaches", async () => {
  // Models copy what they see: a live session ended its answer with this
  // exact line, meaning "here is the screen". The wire's print and the
  // machine's echo reader live on opposite sides of the layer wall, so
  // this round-trip is the one gate against their drift.
  const { echoedProjectionLine } = await import("../../aci/written-screen.ts")
  const block = `sha256:${"e".repeat(64)}`
  const context = {
    system: [],
    messages: [{ role: "user", parts: [{ kind: "descriptor", block, mediaType: "text/html", size: 512 }] }],
    tools: [],
  } as unknown as LlmContext
  const wire = wireMessages(context, keep)
  const printed = (wire[0]!["content"] as { text: string }[])[0]!.text
  assert.deepEqual(echoedProjectionLine(printed), { kind: "blob", block, mediaType: "text/html" })
})
