/** One program of the bench's own (programs/*.md), run once on a machine of its own: volatile memory, no tools, the
 * program's returns schema held by the Processor. The judge and the scripted person run here, never inside the machine
 * under test, so neither their words nor their generations enter its record or its budget. */
import { join } from "node:path"
import { ModelFactory } from "../../adapters/models/model-factory.ts"
import { ModelCatalog } from "../../adapters/models/model-catalog.ts"
import { createHostYield } from "../../adapters/scheduling/host-yield.ts"
import { VolatileHead } from "../../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../../adapters/storage/volatile-storage.ts"
import { compileSeed } from "../../composition/seed.ts"
import { readSource } from "../../composition/source.ts"
import { Machine } from "../../machine.ts"
import { appendValue } from "../../processor/invocation.ts"
import type { Json } from "../../utils/json.ts"

export type ProgramRun = Readonly<{ value: Json; generations: number; ms: number }>
type Environment = Readonly<Record<string, string | undefined>>

/** The catalog the machine under test boots with: BERRY_CATALOG, else the package's own beside this snapshot. */
const catalogOf = (environment: Environment): ModelCatalog =>
  ModelCatalog.fromFile(environment["BERRY_CATALOG"] ?? join(import.meta.dirname, "..", "..", "catalog", "models.yaml"))

/** The JSON value a return's words end with: the Processor admitted it under the schema, words before it are notes. */
export const returned = (text: string): Json => {
  const trimmed = text.trim()
  try { return JSON.parse(trimmed) as Json } catch { /* notes stand before the value */ }
  for (let at = trimmed.indexOf("{"); at >= 0; at = trimmed.indexOf("{", at + 1)) {
    try { return JSON.parse(trimmed.slice(at)) as Json } catch { /* not the value's opening brace */ }
  }
  throw new Error("the program returned no JSON value")
}

/** Words from another machine's record name Blocks that do not stand in this one (a `session:sha256:` link in a reply),
 * and an argument's reference must stand: here they are words to read, so the prefix is unmade and the digits kept short. */
export const unbound = (value: Json): Json => typeof value === "string" ? value.replace(/sha256:([0-9a-f]{12})[0-9a-f]*/g, "sha256-$1")
  : Array.isArray(value) ? value.map(unbound) : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, held]) => [key, unbound(held as Json)])) : value

export async function runProgram(name: string, argument: Json, options: Readonly<{ model: string; environment: Environment; timeoutMs: number; maxOutput?: number }>): Promise<ProgramRun> {
  const factory = new ModelFactory({ catalog: catalogOf(options.environment), authority: () => ({ environment: options.environment }),
    maxRequestBytes: 8 * 1024 * 1024, maxConcurrency: 4, maxAttempts: 3, timeoutMs: options.timeoutMs, fetch: globalThis.fetch })
  const model = factory.create(options.model, { maxOutput: options.maxOutput ?? 8192 })
  const memory = volatileMemory()
  let generations = 0
  // A refused return (not the schema's JSON) is answered by another generation of the same frame: eight are plenty.
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 1_000_000, model: () => model, frameSteps: 8,
    yield: createHostYield(), clock: () => performance.now(), observe: event => { if (event.kind === "machine.model") generations++ } })
  const started = performance.now()
  await machine.start(compileSeed(readSource(join(import.meta.dirname, "programs")), name, new Map()), appendValue(memory, unbound(argument), "argument"))
  try {
    await machine.run(8, AbortSignal.timeout(options.timeoutMs))
    if (machine.status !== "terminal") throw new Error(`the ${name} program did not return (${machine.status})`)
    const last = [...machine.compile().messages].reverse().find(message => message.role === "assistant")
    const text = last?.content.filter(part => part.kind === "text").map(part => part.text).join("\n") ?? ""
    return { value: returned(text), generations, ms: Math.round(performance.now() - started) }
  } finally { await machine.stop() }
}
