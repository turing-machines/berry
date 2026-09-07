import assert from "node:assert/strict"
import test from "node:test"
import { spiralDepth, CALM_OUTPUT } from "../composition/governor.ts"
import { EMPTY_LIMIT_REASON } from "../processor/processor.ts"
import type { Context } from "../processor/model.ts"

const rejection = (reason: string) => ({ role: "user" as const, content: [{ kind: "text" as const, text: `generation rejected: ${reason}\nProduce a corrected response.` }] })
const observation = { role: "user" as const, source: "machine" as const, content: [{ kind: "text" as const, text: "Current machine observation" }] }
const context = (messages: Context["messages"]): Context => ({ request: "r", system: "s", tools: [], addresses: [], messages })

test("the effort governor counts trailing reasoning spirals through the observation and nothing else", () => {
  const argument = { role: "user" as const, content: [{ kind: "text" as const, text: "Execute this invocation" }] }
  assert.equal(spiralDepth(context([argument, observation])), 0)
  assert.equal(spiralDepth(context([argument, rejection(EMPTY_LIMIT_REASON), observation])), 1)
  assert.equal(spiralDepth(context([argument, rejection(EMPTY_LIMIT_REASON), rejection(EMPTY_LIMIT_REASON), observation])), 2)
  assert.equal(spiralDepth(context([argument, rejection(EMPTY_LIMIT_REASON), { role: "assistant", content: [{ kind: "text", text: "acted" }] }, observation])), 0, "a generation that produced ends the calm")
  assert.equal(spiralDepth(context([argument, rejection("call.tool is not visible"), observation])), 0, "only the spiral calms the wire")
  assert.ok(CALM_OUTPUT >= 4096)
})
