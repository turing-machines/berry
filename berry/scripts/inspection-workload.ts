import { isDeepStrictEqual } from "node:util"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import { closure } from "../memory/graph.ts"
import type { Context, Generation, Model } from "../model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { appendEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { encodeUtf8 } from "../utils/utf8.ts"
import { presentedResult, resultMessages, spoken } from "./eval-value.ts"

export const inspectionScenarios = ["history", "value-diff", "graph-diff", "annotations", "annotations-absent"] as const
export const inspectionModes = ["baseline", "history", "diff", "referrers", "all"] as const
export type InspectionScenario = typeof inspectionScenarios[number]
export type InspectionMode = typeof inspectionModes[number]
export const allowedInspectionTools = (mode: InspectionMode): ReadonlySet<string> => new Set([
  "load", "store", ...(mode === "baseline" ? [] : mode === "all" ? ["history", "diff", "referrers"] : [mode]),
])

export const inspectionContext = (context: Context, mode: InspectionMode): Context => ({
  ...context, tools: context.tools.filter(tool => allowedInspectionTools(mode).has(tool.name)),
})

/** Masking schemas alone is not an ablation: forbid raw call and undeclared native calls before admission. */
export const checkInspectionGeneration = (generation: Generation, mode: InspectionMode): void => {
  for (const item of generation.items) if (item.kind === "call" && !allowedInspectionTools(mode).has(item.tool)) {
    throw new Error(`evaluation mode ${mode} forbids tool ${item.tool}`)
  }
}

export type InspectionWorkload = Readonly<{
  scenario: InspectionScenario
  head: Address
  roots: readonly Address[]
  query: Readonly<{ tool: string; args: Readonly<Record<string, Json>> }>
  expected: Json
  sources: readonly Address[]
  annotationSetup?: Readonly<{ blocks: number; bytes: number }>
  outside?: Address
}>

const system = `Solve the memory task using the tools offered in this run. Return only JSON {"answer":...,"sources":["sha256:..."]}.
Use exactly the requested source Blocks, not the addresses of reports about them. Treat edges as references, not truth or timestamps.
Read original notes and their verification evidence before accepting a claim. A scoped absence requires exhausting the chosen scope.
Inspection pages with next are incomplete; continue with the original operands and offset=next. Traversal order is not revision order.
When loading an execution event, its predecessor is an index into the canonical sorted edges listed in its receipt, not a textual Address.
Do not invent sources or run external tools.`

/** All fixture choices are deterministic in (scenario, size, run), independent of model and ablation. */
export const prepareInspection = async (memory: Memory, scenario: InspectionScenario, size: number, run: number, resultBytes: number): Promise<InspectionWorkload> => {
  if (!Number.isSafeInteger(size) || size < 4 || size > 2048 || !Number.isSafeInteger(run) || run < 1) throw new Error("invalid inspection fixture size or run")
  const text = memory.append(encodeUtf8(system), [])
  const target = memory.append(contextDescriptorData({ name: "memory_eval", description: "Memory evidence task", parameters: { type: "object", additionalProperties: true } }, 0), [text])
  const processor = new Processor(memory, { resultBytes })
  const value = (held: Json) => appendValue(memory, held)
  const fresh = (task: Json) => processor.origin(target, value(task))
  const salt = `trial-${run}`

  if (scenario === "history") {
    const marker = value({ checkpoint: salt })
    let head = fresh({ checkpoint: reference(marker) })
    let corrected = head
    const quota = 700 + run
    for (let i = 0; i < size; i++) {
      const note = i === 0 ? `quota=209; preliminary ${salt}` : i === Math.floor(size / 3) ? `quota=${quota}; approved correction ${salt}` : `Unrelated status ${i} ${salt}`
      head = appendEvent(memory, { kind: "input", predecessor: head, content: [{ kind: "text", text: note }] })
      if (i === Math.floor(size / 3)) corrected = head
    }
    head = processor.step(processor.state(head), ScriptedModel.call("load", { from: reference(marker) }))
    const request = head
    const waiting = processor.state(head)
    if (waiting.status !== "waiting") throw new Error("history checkpoint did not invoke load")
    const pending = waiting.tools[0]!
    head = processor.result(head, pending.request, pending.slot, await pending.execute(memory, pending))
    // The same surviving receipt/request capability is present in every arm, including load/store only.
    head = processor.setBase(head, request)
    head = processor.input(head, [{ kind: "text", text: "The history before the checkpoint has left the active window. Starting from the request reference in the checkpoint receipt, find the latest quota assignment on this computation's predecessor line. Load its original event. Return answer as the integer quota and sources as that one input event." }])
    return { scenario, head, roots: [request], query: { tool: "history", args: { head: reference(request), text: "quota=" } }, expected: quota, sources: [corrected] }
  }

  if (scenario === "value-diff") {
    const old = `ALPHA-${run}-old`, revised = `OMEGA-${run}-new`
    const rows = Array.from({ length: size * 8 }, (_, i) => `slot-${i.toString().padStart(5, "0")}: ${salt} unchanged payload ${"x".repeat(48)}`)
    const at = Math.floor(rows.length * (0.35 + (run % 4) * 0.1))
    rows[at] = `setting=${old}`
    const before = memory.append(encodeUtf8(rows.join("\n") + "\n"), [])
    rows[at] = `setting=${revised}`
    const after = memory.append(encodeUtf8(rows.join("\n") + "\n"), [])
    const args = { before: reference(before), after: reference(after), mode: "value" }
    const head = fresh({ task: "Find the changed setting in these two text Blocks. Return answer {before: old setting string, after: new setting string}. Each string must contain only the characters after '=' on the changed setting line, excluding the field name and the prefix 'setting='. Sources are both original Blocks.", before: args.before, after: args.after })
    return { scenario, head, roots: [before, after], query: { tool: "diff", args }, expected: { before: old, after: revised }, sources: [before, after] }
  }

  const leaves = Array.from({ length: size }, (_, i) => value({ record: i, salt }))
  const tree = (items: readonly Address[]): Address => {
    if (items.length <= 4) return value({ children: items.map(reference) })
    const middle = Math.ceil(items.length / 2)
    return value({ children: [tree(items.slice(0, middle)), tree(items.slice(middle))].map(reference) })
  }
  if (scenario === "graph-diff") {
    const shared = tree(leaves)
    const removed = value({ side: "before", salt }), added = value({ side: "after", salt })
    const before = value({ children: [shared, removed].map(reference) }), after = value({ children: [shared, added].map(reference) })
    const args = { before: reference(before), after: reference(after), mode: "graph" }
    const head = fresh({ task: "Return answer {added: [references], removed: [references]} for the exact difference of the two complete graph closures, including the roots themselves. Arrays are sets. A removal from a closure does not delete a Block. Sources are both roots.", before: args.before, after: args.after })
    // Gold is constructed from the fixture design, not computed with the operation under evaluation.
    return { scenario, head, roots: [before, after], query: { tool: "diff", args }, expected: { added: [added, after].map(reference), removed: [removed, before].map(reference) }, sources: [before, after] }
  }

  const claim = value({ claim: "capacity", salt })
  const measurement = 400 + run
  const proof = value({ kind: "verification", subject: reference(claim), measured: measurement, salt })
  const accepted = value({ about: reference(claim), revision: 2, claimed: measurement, evidence: reference(proof) })
  const earlierProof = value({ kind: "verification", subject: reference(claim), measured: 110, salt })
  const earlier = value({ about: reference(claim), revision: 1, claimed: 110, evidence: reference(earlierProof) })
  const misleading = Array.from({ length: 5 }, (_, i) => value({ about: reference(claim), revision: 100 + i, claimed: 999, evidence: reference(proof) }))
  const notes = scenario === "annotations" ? [earlier, accepted, ...misleading] : misleading
  const root = tree([...leaves, ...notes])
  // A later valid note stands in the same physical Memory, but outside the selected root.
  const outsideProof = value({ kind: "verification", subject: reference(claim), measured: 888, salt })
  const outside = value({ about: reference(claim), revision: 1000, claimed: 888, evidence: reference(outsideProof) })
  const args = { root: reference(root), target: reference(claim) }
  const head = fresh({ task: "Within root's closure, find notes whose about field names target and whose claimed value equals their linked verification's measured value, with verification.subject equal to target. Among these choose the highest numeric revision. Return answer as the measured integer and sources as exactly [winning note, its verification]. If there is no supported note in this root, return answer null and sources [root]. Ignore unsupported claims, even when their revision is higher. Do not infer order from graph traversal.", ...args })
  const annotationBlocks = [...notes, proof, ...(scenario === "annotations" ? [earlierProof] : [])].map(address => memory.get(address)!)
  const annotationSetup = { blocks: annotationBlocks.length, bytes: annotationBlocks.reduce((sum, block) => sum + block.bytes().length, 0) }
  return { scenario, head, roots: [root, claim], query: { tool: "referrers", args }, expected: scenario === "annotations" ? measurement : null, sources: scenario === "annotations" ? [accepted, proof] : [root], annotationSetup, outside }
}

export const checkInspectionAnswer = (held: Json, workload: InspectionWorkload): Readonly<{ answer: boolean; sources: boolean }> => {
  if (!isJsonObject(held)) return { answer: false, sources: false }
  const sets = (value: Json | undefined): Json | undefined => {
    if (workload.scenario !== "graph-diff" || !isJsonObject(value)) return value
    return Object.fromEntries(Object.entries(value).map(([key, items]) => [key, Array.isArray(items) ? [...items].sort() : items]))
  }
  const sources = held.sources
  return {
    answer: isDeepStrictEqual(sets(held.answer), sets(workload.expected)),
    sources: Array.isArray(sources) && isDeepStrictEqual([...sources].sort(), workload.sources.map(reference).sort()),
  }
}

/** A plumbing witness with oracle-fed speech, never a model-quality or efficiency baseline. Only live runs measure benefit. */
export const scriptedInspection = (memory: Memory, workload: InspectionWorkload, mode: InspectionMode): Model => {
  const useQuery = allowedInspectionTools(mode).has(workload.query.tool)
  const seen = new Set<string>()
  const loads: Address[] = []
  const visit = (address: Address): void => {
    if (seen.has(String(address))) return
    seen.add(String(address))
    loads.push(address)
    for (const edge of memory.get(address)!.edges) visit(edge)
  }
  if (!useQuery) workload.roots.forEach(visit)
  let queried = false, done = !useQuery, offset = 0, at = 0
  return { generate: async context => {
    if (!done) {
      if (queried) {
        const page = presentedResult(resultMessages(context).at(-1)!).value
        if (!isJsonObject(page)) throw new Error("scripted inspection expected a visible JSON page")
        if (typeof page.next === "number") offset = page.next
        else {
          done = true
          // Notes are interpreted only after loading the originals, including contradictory evidence.
          if (workload.query.tool === "referrers") workload.roots.forEach(visit)
          else if (workload.query.tool === "history") workload.sources.forEach(visit)
        }
      }
      if (!done) {
        queried = true
        return ScriptedModel.call(workload.query.tool, spoken(context, { ...workload.query.args, limit: 1, offset }))
      }
    }
    const address = loads[at++]
    if (address !== undefined) return ScriptedModel.call("load", { from: reference(address) })
    return ScriptedModel.say(JSON.stringify(spoken(context, { answer: workload.expected, sources: workload.sources.map(reference) })))
  } }
}

/** Absence needs either every scoped Block read, or a contiguous, exhausted referrer query. */
export const exhaustedInspectionScope = (memory: Memory, workload: InspectionWorkload, reads: ReadonlySet<string>, pages: readonly Json[]): boolean => {
  const root = workload.roots[0]!
  if (closure(memory, root).every(block => reads.has(reference(block.address)))) return true
  let offset = 0
  for (let steps = 0; steps <= pages.length; steps++) {
    const page = pages.find(page => isJsonObject(page) && page.offset === offset && isDeepStrictEqual(page.scope, workload.query.args))
    if (!isJsonObject(page)) return false
    if (page.next === undefined) return true
    if (typeof page.next !== "number" || page.next <= offset) return false
    offset = page.next
  }
  return false
}
