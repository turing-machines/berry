import { readFile } from "node:fs/promises"
import { credentialShapeCounts } from "../composition/redactor.ts"

type Obj = { [key: string]: unknown }
const LONG_UNCOMPACTED_PASSES = 24
const LARGE_PASS_INPUT_UNITS = 100_000

export type TrajectoryAudit = Readonly<{
  version: 1
  commits: number
  malformedLines: number
  blocks: number
  model: Readonly<{ passes: number; inputUnits: number; toolCalls: number; callsByName: Readonly<{ [name: string]: number }> }>
  store: Readonly<{
    windowAfterWrites: number
    modelWindowAfterWrites: number
    alwaysOnSkills: readonly Readonly<{ key: string; chars: number }>[]
  }>
  tools: Readonly<{ currentModelInstalled: readonly string[]; neverCalled: readonly string[] }>
  processes: Readonly<{ lost: number; revived: number }>
  credentials: Readonly<{ signals: number; byFormat: Readonly<{ [name: string]: number }> }>
  findings: readonly Readonly<{ severity: "critical" | "high" | "medium"; code: string; count: number; hint: string }>[]
}>

/**
 * Read-only diagnostic projection over an append-only record. It emits
 * counts, safe key/tool names and hints only — never matched credentials,
 * message text, command strings, block ids or raw payloads.
 */
export const auditTrajectoryText = (text: string): TrajectoryAudit => {
  const commits: Obj[] = []
  let malformedLines = 0
  const byFormat: { [name: string]: number } = {}
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    for (const [name, count] of Object.entries(credentialShapeCounts(line))) byFormat[name] = (byFormat[name] ?? 0) + count
    try {
      const parsed = JSON.parse(line) as unknown
      if (object(parsed)) commits.push(parsed)
      else malformedLines += 1
    } catch {
      malformedLines += 1
    }
  }

  const blocks: Obj[] = []
  const blockById = new Map<string, Obj>()
  for (const commit of commits) {
    const listed = Array.isArray(commit["blocks"]) ? commit["blocks"] : []
    for (const candidate of listed) {
      if (!object(candidate)) continue
      blocks.push(candidate)
      if (typeof candidate["id"] === "string") blockById.set(candidate["id"], candidate)
    }
  }

  let passes = 0
  let inputUnits = 0
  let largestPassInputUnits = 0
  let toolCalls = 0
  let windowAfterWrites = 0
  let modelWindowAfterWrites = 0
  let declaredPrompt: readonly unknown[] = []
  let lost = 0
  let revived = 0
  const callsByName: { [name: string]: number } = {}
  const current = new Map<string, Readonly<{ block: string; modelAuthored: boolean }>>()

  for (const block of blocks) {
    const provenance = object(block["provenance"]) ? block["provenance"] : undefined
    const data = provenance !== undefined && object(provenance["data"]) ? provenance["data"] : undefined
    const usage = data !== undefined && object(data["usage"]) ? data["usage"] : undefined
    // §10.10: the stamp names the pass even when the provider states no
    // usage. Live dialects lawfully settle `usage: null`; requiring an
    // accounting object made their passes disappear from the audit and
    // turned one shared trajectory into a chat-only projection.
    if (provenance?.["kind"] === "model") {
      passes += 1
      if (usage !== undefined && typeof usage["input"] === "number" && Number.isFinite(usage["input"])) {
        inputUnits += usage["input"]
        largestPassInputUnits = Math.max(largestPassInputUnits, usage["input"])
      }
    }
    const payload = object(block["payload"]) ? block["payload"] : undefined
    if (payload === undefined) continue
    if (payload["role"] === "tool_call" && typeof payload["tool"] === "string") {
      toolCalls += 1
      callsByName[payload["tool"]] = (callsByName[payload["tool"]] ?? 0) + 1
    }
    if (payload["event"] === "lost") lost += 1
    if (payload["event"] === "revived") revived += 1
    if (payload["role"] !== "tool_result" || payload["status"] !== "ok" || !object(payload["store"])) continue
    const store = payload["store"]
    const key = store["key"]
    if (typeof key !== "string") continue
    const value = store["block"]
    const call = typeof payload["call"] === "string" ? blockById.get(payload["call"]) : undefined
    const modelAuthored = object(call?.["provenance"]) && call?.["provenance"]?.["kind"] === "model"
    if (key === "window/after") {
      windowAfterWrites += 1
      if (modelAuthored) modelWindowAfterWrites += 1
    }
    // The standing prompt is the `context` declaration (§9): the declared
    // list rides the call's own input — the latest declaration governs.
    if (key === "context") {
      const callPayload = object(call?.["payload"]) ? call["payload"] : undefined
      const input = callPayload !== undefined && object(callPayload["input"]) ? callPayload["input"] : undefined
      declaredPrompt = value === null ? [] : Array.isArray(input?.["value"]) ? input["value"] : declaredPrompt
    }
    if (value === null) current.delete(key)
    else if (typeof value === "string") current.set(key, { block: value, modelAuthored })
  }

  const currentModelInstalled = [...current.entries()]
    .filter(([key, value]) => key.startsWith("tools/") && value.modelAuthored)
    .map(([key]) => key.slice("tools/".length))
    .sort()
  const neverCalled = currentModelInstalled.filter((name) => (callsByName[name] ?? 0) === 0)
  const alwaysOnSkills = declaredPrompt
    .filter((element): element is string => typeof element === "string" && element.startsWith("skills/"))
    .map((key) => ({ key, chars: contentChars(blockById.get(current.get(key)?.block ?? "")) }))
    .sort((a, b) => a.key.localeCompare(b.key))
  const signals = Object.values(byFormat).reduce((sum, count) => sum + count, 0)
  const findings: { severity: "critical" | "high" | "medium"; code: string; count: number; hint: string }[] = []
  if (signals > 0) findings.push({ severity: "critical", code: "credential_material_in_history", count: signals, hint: "revoke/rotate every exposed credential; redaction prevents replay but immutable history is not an eraser" })
  if (alwaysOnSkills.length > 0) findings.push({ severity: "high", code: "always_on_skill_manual", count: alwaysOnSkills.length, hint: "declare skills out of `context` — load a manual for the pass that needs it; an always-on manual taxes every future request" })
  if (neverCalled.length > 0) findings.push({ severity: "medium", code: "installed_tool_never_called", count: neverCalled.length, hint: "call each installed tool through its public contract before claiming end-to-end success" })
  // The record does not retain the model-specific window gauge, so a
  // single ordinary pass is not evidence of missing compaction. Report
  // only an observably long unbroken run or one exceptionally large
  // request; the live gauge remains the authoritative trigger.
  if (modelWindowAfterWrites === 0 && (passes >= LONG_UNCOMPACTED_PASSES || largestPassInputUnits >= LARGE_PASS_INPUT_UNITS)) {
    findings.push({ severity: "medium", code: "no_model_compaction", count: passes, hint: "at high window pressure store a continuity summary and link window/after to its ack" })
  }

  return {
    version: 1,
    commits: commits.length,
    malformedLines,
    blocks: blocks.length,
    model: { passes, inputUnits, toolCalls, callsByName: sortedRecord(callsByName) },
    store: { windowAfterWrites, modelWindowAfterWrites, alwaysOnSkills },
    tools: { currentModelInstalled, neverCalled },
    processes: { lost, revived },
    credentials: { signals, byFormat: sortedRecord(byFormat) },
    findings,
  }
}

const contentChars = (block: Obj | undefined): number => {
  if (block === undefined) return 0
  const payload = block["payload"]
  if (!object(payload)) return JSON.stringify(payload)?.length ?? 0
  if (block["type"] === "blob" && typeof payload["size"] === "number" && Number.isSafeInteger(payload["size"])) return payload["size"]
  const parts = Array.isArray(payload["parts"]) ? payload["parts"] : []
  let chars = 0
  for (const part of parts) {
    if (!object(part)) continue
    if (typeof part["text"] === "string") chars += part["text"].length
    else if (part["value"] !== undefined) chars += JSON.stringify(part["value"]).length
  }
  return chars > 0 ? chars : JSON.stringify(payload).length
}

const object = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value)

const sortedRecord = (value: Readonly<{ [name: string]: number }>): Readonly<{ [name: string]: number }> =>
  Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))

const main = async (): Promise<void> => {
  const args = process.argv.slice(2)
  const strict = args.includes("--strict")
  const path = args.find((arg) => arg !== "--strict") ?? ".berry/records/log.ndjson"
  const report = auditTrajectoryText(await readFile(path, "utf8"))
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (strict && report.findings.some((finding) => finding.severity === "critical" || finding.severity === "high")) process.exitCode = 1
}

if (process.argv[1]?.endsWith("trajectory-audit.ts")) await main()
