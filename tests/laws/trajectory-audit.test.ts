import { test } from "node:test"
import assert from "node:assert/strict"
import { auditTrajectoryText } from "../../scripts/trajectory-audit.ts"

const id = (char: string) => `sha256:${char.repeat(64)}`
const block = (blockId: string, payload: unknown, provenance: unknown = { kind: "machine", data: null }) => ({
  id: blockId,
  type: "message",
  payload,
  provenance,
  parents: [],
})

test("trajectory audit reports unsafe patterns without echoing credential or message content", () => {
  const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"
  const skill = block(id("a"), { role: "assistant", parts: [{ kind: "text", text: `manual carrying ${token}` }] })
  const installCall = block(id("b"), { role: "tool_call", tool: "sys_store", input: {}, targets: {} }, { kind: "model", data: { usage: { input: 100, output: 10 } } })
  const toolResult = block(id("c"), { role: "tool_result", call: installCall.id, status: "ok", store: { key: "tools/unused", block: id("d") } })
  const skillResult = block(id("e"), { role: "tool_result", call: installCall.id, status: "ok", store: { key: "skills/mcp", block: skill.id } })
  const declareCall = block(id("f"), { role: "tool_call", tool: "sys_store", input: { key: "context", value: ["skills/mcp"] }, targets: {} }, { kind: "model", data: { usage: { input: 10, output: 5 } } })
  const declareResult = block(id("g"), { role: "tool_result", call: declareCall.id, status: "ok", store: { key: "context", block: id("h") } })
  const report = auditTrajectoryText(`${JSON.stringify({ blocks: [skill, installCall, toolResult, skillResult, declareCall, declareResult], headChanges: [] })}\n`)

  assert.equal(report.credentials.signals, 1)
  assert.deepEqual(report.tools.neverCalled, ["unused"])
  assert.deepEqual(report.store.alwaysOnSkills, [{ key: "skills/mcp", chars: 56 }])
  assert.ok(!report.findings.some((finding) => finding.code === "no_model_compaction"))
  assert.ok(!JSON.stringify(report).includes(token))
})

test("trajectory audit does not confuse ordinary work with window pressure, but reports a long uncompacted run", () => {
  const passes = Array.from({ length: 24 }, (_, index) =>
    block(id((index % 10).toString()), { role: "assistant", parts: [{ kind: "text", text: "ok" }] }, { kind: "model", data: { usage: { input: 1000, output: 10 } } }),
  )
  const report = auditTrajectoryText(`${JSON.stringify({ blocks: passes, headChanges: [] })}\n`)
  assert.ok(report.findings.some((finding) => finding.code === "no_model_compaction" && finding.count === 24))
})

test("trajectory audit counts every model stamp — a live pass with usage null is still the same pass", () => {
  const chat = block(id("a"), { role: "assistant", parts: [{ kind: "text", text: "typed" }] }, { kind: "model", data: { usage: { input: 12, output: 3 } } })
  const live = block(id("b"), { role: "assistant", parts: [{ kind: "text", text: "spoken" }] }, { kind: "model", data: { model: { provider: "gemini", model: "live" }, usage: null } })
  const report = auditTrajectoryText(`${JSON.stringify({ blocks: [chat, live], headChanges: [] })}\n`)
  assert.equal(report.model.passes, 2)
  assert.equal(report.model.inputUnits, 12, "unknown live usage adds no invented units")
})

test("trajectory audit counts a real tool call and model compaction as verified behavior", () => {
  const call = block(id("a"), { role: "tool_call", tool: "verified", input: {}, targets: {} }, { kind: "model", data: { usage: { input: 20 } } })
  const toolStore = block(id("b"), { role: "tool_result", call: call.id, status: "ok", store: { key: "tools/verified", block: id("c") } })
  const compact = block(id("d"), { role: "tool_result", call: call.id, status: "ok", store: { key: "window/after", block: call.id } })
  const report = auditTrajectoryText(`${JSON.stringify({ blocks: [call, toolStore, compact], headChanges: [] })}\n`)
  assert.deepEqual(report.tools.neverCalled, [])
  assert.equal(report.store.windowAfterWrites, 1)
  assert.equal(report.store.modelWindowAfterWrites, 1)
  assert.ok(!report.findings.some((finding) => finding.code === "no_model_compaction"))
})
