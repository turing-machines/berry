import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { closure } from "../memory/graph.ts"
import { reference } from "../processor/references.ts"
import { runInspection, inspectionEvalLimits } from "../scripts/inspection-eval.ts"
import {
  checkInspectionAnswer, checkInspectionGeneration, exhaustedInspectionScope, inspectionScenarios,
  prepareInspection,
} from "../scripts/inspection-workload.ts"

test("memory eval runs the real machine, preserves paired inputs and replays every scenario", async () => {
  for (const scenario of inspectionScenarios) {
    const baseline = await runInspection({ scenario, mode: "baseline", size: 4, run: 1 })
    const full = await runInspection({ scenario, mode: "all", size: 4, run: 1 })
    assert.equal(baseline.summary.success, true, JSON.stringify(baseline.summary))
    assert.equal(full.summary.success, true, JSON.stringify(full.summary))
    assert.equal(baseline.summary.initialHead, full.summary.initialHead)
    const withoutTools = ({ tools: _tools, ...context }: typeof baseline.initialContext) => context
    assert.deepEqual(withoutTools(baseline.initialContext), withoutTools(full.initialContext))
    assert.deepEqual(baseline.initialContext.tools.map(tool => tool.name), ["load", "store"])
    assert.deepEqual(full.initialContext.tools.map(tool => tool.name), ["load", "store", "history", "diff", "referrers"])
    assert.equal(full.summary.kind, "scripted-harness-only")
    assert.equal(full.summary.metrics.inputTokens, null, "portable bytes are not invented provider tokens")
    assert.deepEqual(Object.keys(baseline.summary.metrics.callsByTool), ["load"])
    const operation = scenario === "history" ? "history" : scenario.endsWith("diff") ? "diff" : "referrers"
    assert.ok(full.summary.metrics.callsByTool[operation]! > 0, "the harness actually exercised the selected operation")
    if (scenario === "history") {
      assert.ok(!JSON.stringify(full.initialContext).includes("approved correction"), "the answer left the active window")
      assert.ok(JSON.stringify(full.initialContext).includes('\\"request\\"'), "the control retains the receipt's request capability")
    }
  }
})

test("memory eval ablations forbid both hidden native tools and raw call bypasses", async () => {
  assert.throws(() => checkInspectionGeneration(ScriptedModel.call("history", {}), "baseline"), /forbids tool history/)
  assert.throws(() => checkInspectionGeneration(ScriptedModel.call("call", {}), "all"), /forbids tool call/)
  assert.throws(() => checkInspectionGeneration(ScriptedModel.call("referrers", {}), "diff"), /forbids tool referrers/)
  const result = await runInspection({ scenario: "history", mode: "baseline", size: 4, run: 1,
    model: new ScriptedModel([ScriptedModel.call("history", {})]),
  })
  assert.equal(result.summary.success, false)
  assert.equal(result.summary.metrics.executedCalls, 0)
  assert.match(result.summary.errors.join("\n"), /forbids tool history/)
})

test("memory eval oracle rejects fabricated evidence, duplicates, partial graph deltas and unsupported notes", async () => {
  const memory = volatileMemory()
  const graph = await prepareInspection(memory, "graph-diff", 4, 1, inspectionEvalLimits.resultBytes)
  assert.deepEqual(checkInspectionAnswer({ answer: graph.expected, sources: graph.sources.map(reference) }, graph), { answer: true, sources: true })
  assert.equal(checkInspectionAnswer({ answer: graph.expected, sources: [reference(graph.head)] }, graph).sources, false)
  assert.equal(checkInspectionAnswer({ answer: graph.expected, sources: [...graph.sources, graph.sources[0]!].map(reference) }, graph).sources, false)
  assert.equal(checkInspectionAnswer({ answer: { added: [], removed: [] }, sources: graph.sources.map(reference) }, graph).answer, false)
  const note = await prepareInspection(memory, "annotations", 4, 1, inspectionEvalLimits.resultBytes)
  assert.equal(checkInspectionAnswer({ answer: 999, sources: note.sources.map(reference) }, note).answer, false)
  assert.equal(checkInspectionAnswer({ answer: 888, sources: [reference(note.outside!)] }, note).sources, false)
})

test("scoped absence cannot be certified by a first page, a gap, a different root, or unread originals", async () => {
  const memory = volatileMemory()
  const workload = await prepareInspection(memory, "annotations-absent", 4, 1, inspectionEvalLimits.resultBytes)
  assert.ok(memory.get(workload.outside!))
  assert.ok(!closure(memory, workload.roots[0]!).some(block => block.address.equals(workload.outside!)))
  const page = { scope: workload.query.args, offset: 0, items: [reference(workload.roots[1]!)], next: 1 }
  assert.equal(exhaustedInspectionScope(memory, workload, new Set(), [page]), false)
  assert.equal(exhaustedInspectionScope(memory, workload, new Set(), [page, { scope: page.scope, offset: 2, items: [] }]), false)
  assert.equal(exhaustedInspectionScope(memory, workload, new Set(), [{ scope: { ...workload.query.args, root: reference(workload.outside!) }, offset: 0, items: [] }]), false)
  assert.equal(exhaustedInspectionScope(memory, workload, new Set(), [page, { scope: page.scope, offset: 1, items: [] }]), true)
  const reads = new Set(closure(memory, workload.roots[0]!).map(block => reference(block.address)))
  assert.equal(exhaustedInspectionScope(memory, workload, reads, []), true)
  reads.delete(reference(workload.roots[0]!))
  assert.equal(exhaustedInspectionScope(memory, workload, reads, []), false)
})

test("memory eval records real usage and fails a bounded run without pretending an answer was returned", async () => {
  const result = await runInspection({ scenario: "value-diff", mode: "all", size: 4, run: 1,
    model: { generate: async () => ({ ...ScriptedModel.say('{"answer":null,"sources":[]}'), usage: { input: 500, output: 20, cached: 100 } }) },
  })
  assert.equal(result.summary.success, false)
  assert.equal(result.summary.metrics.inputTokens, 500)
  assert.equal(result.summary.metrics.outputTokens, 20)
  assert.equal(result.summary.metrics.cachedInputTokens, 100)
  assert.equal(result.summary.metrics.reasoningTokens, null)
  const bounded = await runInspection({ scenario: "history", mode: "all", size: 4, run: 1,
    limits: { ...inspectionEvalLimits, calls: 1 },
  })
  assert.equal(bounded.summary.success, false)
  assert.match(bounded.summary.errors.join("\n"), /budget exhausted/)
})
