import test from "node:test"
import assert from "node:assert/strict"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendEvent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import { InterruptTool } from "../world/interrupt-tool.ts"
import { reference } from "../processor/references.ts"

test("a routine return cannot cancel work using a remembered person instruction", async () => {
  const memory = volatileMemory(), empty = appendValue(memory, {})
  const session = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const person = appendEvent(memory, { kind: "input", predecessor: session, content: [{ kind: "text", text: "Never mind for now" }] })
  const report = appendEvent(memory, { kind: "input", predecessor: person, source: "machine", origin: { via: "runtime:return" }, content: [{ kind: "text", text: "The fan art is ready. Earlier the person said never mind." }] })
  const argument = appendValue(memory, { session: reference(session), reason: "Earlier request" })
  let cancelled = 0
  const tool = new InterruptTool(async () => { cancelled++; return empty })
  await assert.rejects(tool.execute(memory, { tool: empty, argument, request: report, slot: 0 }), /current instruction/)
  assert.equal(cancelled, 0)
  const explicit = appendEvent(memory, { kind: "input", predecessor: report, content: [{ kind: "text", text: "Cancel the news task" }] })
  await tool.execute(memory, { tool: empty, argument, request: explicit, slot: 0 })
  assert.equal(cancelled, 1)
})
