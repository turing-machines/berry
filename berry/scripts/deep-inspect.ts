import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import { Address } from "../memory/address.ts"
import { decodeContent, invocationAt, isInvocation, readEvent, requestId } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { decodeJson, isJsonObject, jsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { decodeUtf8 } from "../utils/utf8.ts"
import { checkDeep, readArtifact, readObject } from "./deep-check.ts"
import { deepScenarios, expectedTotal, type Plan } from "./deep-workload.ts"
import { resultScenarios } from "./result-workload.ts"
import { errorMessage } from "../utils/errors.cjs"

const directory = resolve(process.argv[2] ?? ".")
for (const file of readdirSync(directory).filter(file => file.endsWith(".summary.json") && file.startsWith(process.argv[3] ?? "")).sort()) {
  const original = parseJson(readFileSync(join(directory, file), "utf8")) as { model: string; scenario: string; run: number; generations?: number; parentGenerations?: number; parentOnly?: boolean; milliseconds: number; executionError?: string; artifacts?: { bundle: string; trace: string } }
  const scenario = [...deepScenarios, ...resultScenarios].find(scenario => scenario.name === original.scenario)
  if (scenario === undefined) throw new Error("unknown scenario: " + original.scenario)
  const memory = volatileMemory()
  const head = importBundle(memory, readFileSync(join(directory, original.artifacts === undefined ? file.replace(/\.summary\.json$/, ".bundle") : basename(original.artifacts.bundle))))
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const machine = new Machine({ memory, heads, resultBytes: 1_000_000, model: () => ({ generate: async () => { throw new Error("inspection must never call a Model") } }) })
  await machine.start()
  const trace = parseJson(readFileSync(join(directory, original.artifacts === undefined ? file.replace(/\.summary\.json$/, ".trace.json") : basename(original.artifacts.trace)), "utf8")) as Parameters<MachineObserver>[0][]
  const report = checkDeep(memory, machine, trace, scenario)
  const inspectValue = (address: Address): Json => {
    const bytes = memory.get(address)!.data()
    try { return decodeJson(bytes) } catch { return { rawBytes: bytes.length, text: decodeUtf8(bytes, false) } }
  }
  const artifactValue = (address: Address | string): Readonly<Record<string, Json>> => {
    try { return readArtifact(memory, address).value } catch (error) { return { inspectionError: errorMessage(error) } }
  }
  const artifactGraph = (address: Address) => {
    try {
      const result = readArtifact(memory, address)
      return { address: result.block.address.toString(), edges: result.block.edges.map(String), envelopes: result.envelopes }
    } catch { return undefined }
  }
  const inspectObject = (address: Address | string): Readonly<Record<string, Json>> => {
    try { return readObject(memory, address) } catch (error) { return { inspectionError: errorMessage(error) } }
  }
  const frameHeads = new Map<string, typeof head>()
  const plans = new Map<string, Plan>()
  const visit = (plan: Plan): void => { plans.set(plan.id, plan); plan.children.forEach(visit) }
  visit(scenario.plan)
  for (const { address } of machine.trace().events) frameHeads.set(line(memory, address, undefined, "computation")[0]!.address.toString(), address)
  const frames = [...frameHeads.values()].map(at => {
    const own = line(memory, at, undefined, "computation")
    const base = own[0]!.event
    const argument = base.kind === "origin" ? base.argument : base.kind === "frame" ? invocationAt(memory, base.request, base.slot).argument : undefined
    const terminal = readEvent(memory, at)
    const continuation = terminal.kind === "return" && terminal.continuation !== undefined ? readObject(memory, terminal.continuation.address) : undefined
    const rawArgs = argument === undefined ? undefined : inspectValue(argument)
    const args = isJsonObject(rawArgs) ? rawArgs : undefined
    const task = typeof args?.task === "string" ? inspectObject(args.task) : undefined
    const expected = typeof task?.id === "string" ? plans.get(task.id) : undefined
    const previous = typeof args?.previous === "string" ? artifactValue(args.previous) : undefined
    return { base: own[0]!.address.toString(), request: base.kind === "frame" ? requestId(base.request, base.slot) : undefined,
      depth: line(memory, at).filter(({ event }) => event.kind === "frame").length,
      args: rawArgs, argumentError: args === undefined ? "task invocation argument is not an object" : task?.inspectionError,
      taskId: task?.id, expectedTotal: expected === undefined ? undefined : expectedTotal(expected, previous === undefined ? 0 : Number(previous.total)),
      returned: terminal.kind === "return" ? inspectValue(terminal.value) : undefined,
      interpreted: terminal.kind === "return" ? artifactValue(terminal.value) : undefined,
      artifactGraph: terminal.kind === "return" ? artifactGraph(terminal.value) : undefined,
      finalContent: terminal.kind === "return" ? decodeContent(memory.get(terminal.value)!).filter(part => part.kind === "text") : undefined,
      nativeItems: Array.isArray(continuation?.output) ? continuation.output.map((held: Json) => {
        const item = jsonObject(held, "native output")
        return { type: item.type, status: item.status, phase: item.phase, name: item.name, arguments: item.arguments }
      }) : undefined,
      operations: own.flatMap(({ address, event }): Record<string, unknown>[] => {
        if (event.kind === "output") return event.items.filter(isInvocation).map((call, slot) => ({
          kind: "invoke", id: requestId(address, slot), target: call.tool.toString(), args: inspectValue(call.argument),
        }))
        if (event.kind === "result") return [{ kind: "result", id: requestId(event.request, event.slot), address: event.value.toString(), value: inspectValue(event.value) }]
        if (event.kind === "rejection") return [{ kind: "rejection", reason: event.reason }]
        return []
      }),
    }
  })
  const summary = { model: original.model, scenario: original.scenario, run: original.run, generations: original.generations,
    parentGenerations: original.parentGenerations, parentOnly: original.parentOnly,
    milliseconds: original.milliseconds, executionError: original.executionError, ...report, ok: report.ok && original.executionError === undefined }
  writeFileSync(join(directory, file.replace(/\.summary\.json$/, ".inspection.json")), JSON.stringify({ ...summary, frames }, null, 2) + "\n")
  console.log(JSON.stringify(summary))
}
