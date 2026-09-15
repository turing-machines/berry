import { parseJson } from "../utils/parse-json.cjs"
import { createReadStream, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { createInterface } from "node:readline"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { checkRecursion } from "./recursion-check.ts"
import { checkFanout, checkStress } from "./fanout-check.ts"
import { checkWorkflow } from "./workflow-check.ts"

if (process.argv.length < 3) throw new Error("supply one or more workflow .summary.json paths")
for (const file of process.argv.slice(2)) {
  const source = parseJson(readFileSync(file, "utf8")) as { scenario?: string; n?: number; model: string; artifacts: { log: string; bundle: string } }
  const memory = volatileMemory()
  const head = importBundle(memory, new Uint8Array(readFileSync(source.artifacts.bundle)))
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const machine = new Machine({ memory, heads, resultBytes: 1_000_000, model: () => { throw new Error("inspection cannot invoke a Model") } })
  const initial = (await machine.start())
  const trace: (MachineTrace | ProcessorTrace)[] = []
  for await (const line of createInterface({ input: createReadStream(source.artifacts.log), crlfDelay: Infinity })) {
    if (!line.includes('"channel":"machine"') && !line.includes('"channel":"processor"')) continue
    const record = parseJson(line) as { data: MachineTrace | ProcessorTrace }
    trace.push(record.data)
  }
  const checked = source.scenario === "recursion" ? checkRecursion(memory, machine, initial.sessid, trace, source.n ?? 4) : source.scenario === "stress" ? checkStress(memory, machine, initial.sessid, trace) : source.scenario === "fanout" ? checkFanout(memory, machine, initial.sessid, trace) : checkWorkflow(memory, machine, initial.sessid, trace)
  const report = { scenario: source.scenario ?? "workflow", model: source.model, source: resolve(file), ...checked }
  const output = `${file}.verified.json`
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify({ ...report, output }))
  if (!report.ok) process.exitCode = 1
}
