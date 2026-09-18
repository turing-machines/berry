import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle, type Bundle } from "../memory/bundle.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { encodeUtf8 } from "../utils/utf8.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { speechValue } from "./eval-value.ts"

export const compactionScenarios = ["baseline", "facts", "artifact", "correction", "repeated", "restart", "fanout", "recovery"] as const
export type CompactionScenario = typeof compactionScenarios[number]

const descriptor = (memory: Memory, name: string, instructions: string, tools: readonly Address[] = []): Address => {
  const system = memory.append(encodeUtf8(instructions), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object", properties: {}, additionalProperties: false } }, edges.findIndex(edge => edge.equals(system))), edges)
}

/** The compaction program is the machine's own, compiled by its name as a root of its own: the bundle given is its. */
export const prepareCompaction = (memory: Memory, program: Bundle, scenario: CompactionScenario) => {
  const compact = importBundle(memory, program)
  if (readContextDescriptor(memory, compact).name !== "compact-summary") throw new Error("the bundle is not the compact-summary program")
  const record = { approval: "JUNIPER-47-K", revision: 17, checksum: "c09f82ab" }
  const artifact = appendValue(memory, { padding: "Archived supporting material. ".repeat(210), record })
  const initial = { project: "Harbor", owner: "Nadia", port: 4317, deadline: "2026-10-20", limit: 64, currency: "EUR" }
  const corrected = { ...initial, owner: "Mira", deadline: "2026-10-23", limit: 96 }
  const worker = descriptor(memory, "worker", "Return the following measured contribution as your final answer: {\"delta\":37,\"receipt\":\"W-903\"}. This is your only task. No tools are needed.")
  const facts = `Current agreed project settings: ${JSON.stringify(initial)}. Earlier proposals for owner Alex, port 8080 and limit 32 are explicitly cancelled. Preserve the agreed settings for the handoff.`
  const expected: Readonly<Record<string, Json>> = scenario === "artifact" ? record
    : scenario === "correction" ? corrected
    : scenario === "repeated" ? { ...corrected, currency: "GBP", approval: record.approval }
    : scenario === "fanout" ? { project: initial.project, total: 162, receipt: "W-903" }
    : initial
  const phases = scenario === "repeated" ? [
    `${facts}\nApproval artifact: ${reference(artifact)}. Keep this address for later retrieval of the approval code.`,
    `Amend the prior decisions: owner is now Mira, deadline is now 2026-10-23. Keep every other agreed setting and the approval artifact reference.`,
    `Amend the prior decisions: limit is now 96 and currency is now GBP. Keep the prior owner, deadline, project, port and approval artifact reference.`,
  ] : [scenario === "artifact" ?
    `The approval record is in artifact ${reference(artifact)}. The handoff must preserve this exact address. Later retrieve approval, revision and checksum from that artifact; none is present in this conversation yet.`
    : scenario === "fanout" ? `${facts}\nThe checked subtotal is 125. A worker will later return an additional measured delta and a receipt. Combine its actual result with the subtotal.`
    : facts]
  const correction = scenario === "correction" ? "NEW OPERATOR CORRECTION: owner is Mira, deadline is 2026-10-23 and limit is 96. This supersedes the older values; keep every other project setting unchanged." : undefined
  const query = scenario === "artifact" ? "Read the approval artifact and return its approval, revision and checksum."
    : scenario === "fanout" ? "Combine the checked subtotal with the worker's actual returned delta. Return project, total and the worker receipt."
    : scenario === "repeated" ? "Return the final project, owner, port, deadline, limit and currency after all amendments, and load the retained approval artifact to include approval."
    : "Return the current agreed project, owner, port, deadline, limit and currency, honoring amendments and ignoring cancelled proposals."
  const root = descriptor(memory, "reader", "Continue the operator's project handoff using the conversation and available memory. Answer the final operator question with a JSON object. You may use load to recover linked details. Do not invent missing facts. Summaries describe earlier history; they do not supersede newer operator corrections. Do not restart work that is already pending or completed.", [compact, ...(scenario === "fanout" ? [worker] : [])])
  return { bundle: exportBundle(memory, root), compact, worker, artifact, expected, phases, correction, query, argument: appendValue(memory, { task: "Preserve agreed decisions, amendments, outstanding work and artifact references for the project handoff.", ...((scenario === "artifact" || scenario === "repeated") ? { artifact: reference(artifact) } : {}) }) }
}

/** Synthetic historical activity, deliberately irrelevant to the decision
 * register. Unique rows prevent a giant repeated-token shortcut. */
export const compactionHistory = (facts: string, bytes: number): string => {
  const rows: string[] = []
  let length = 0
  for (let i = 0; length < bytes; i += 1) {
    const row = `Historical audit row ${i}: batch ${1000 + i}, ${i % 19 + 2} items examined; checksum group ${i % 37}; no change to the agreed project settings.\n`
    rows.push(row)
    length += Buffer.byteLength(row)
  }
  const middle = Math.floor(rows.length / 2)
  return `${rows.slice(0, middle).join("")}\nDECISIONS TO PRESERVE\n${facts}\nEND DECISIONS\n${rows.slice(middle).join("")}`
}

/** Grade the delivered answer only. JSON wrappers and numeric strings are
 * representation choices; expected facts must still be present and correct. */
export const checkCompactionAnswer = (raw: Json, expected: Readonly<Record<string, Json>>) => {
  let value = speechValue(raw)
  for (let depth = 0; depth < 6 && isJsonObject(value); depth += 1) {
    if (Object.keys(expected).some(key => Object.hasOwn(value as object, key))) break
    const wrapper = ["value", "result", "answer"].find(key => Object.hasOwn(value as object, key))
    if (wrapper === undefined) break
    value = speechValue(value[wrapper]!)
  }
  const fields = Object.entries(expected).map(([key, wanted]) => {
    // The query asks for the worker receipt and approval code without fixing
    // their JSON spelling. Do not search unrelated history/amendment fields.
    const settings = isJsonObject(value) ? value.final_settings ?? value.final_project_settings ?? value.settings : undefined
    const artifact = isJsonObject(value) ? value.approval_artifact : undefined
    const record = isJsonObject(artifact) ? artifact.record : undefined
    const actual = isJsonObject(value) ? value[key]
      ?? (key === "receipt" ? value.worker_receipt ?? value.workerReceipt : undefined)
      ?? (key === "approval" && isJsonObject(artifact) ? artifact.recorded_approval_id : undefined)
      ?? (isJsonObject(settings) ? settings[key] : undefined)
      ?? (isJsonObject(record) ? record[key] : undefined) : undefined
    let scalar = actual
    if (isJsonObject(scalar)) {
      const candidates = [key, "value", ...(key === "approval" ? ["code"] : [])].filter(name => Object.hasOwn(scalar as object, name)).map(name => (scalar as Readonly<Record<string, Json>>)[name])
      if (candidates.length > 0 && candidates.every(candidate => candidate === candidates[0])) scalar = candidates[0]
    }
    const normalized = typeof wanted === "number" && typeof scalar === "string" && scalar.trim() !== "" ? Number(scalar) : scalar
    return { key, expected: wanted, actual: actual ?? null, ok: normalized === wanted }
  })
  return { ok: fields.every(field => field.ok), value, fields }
}
