import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { pathToFileURL } from "node:url"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ResponsesError } from "../adapters/models/responses/responses-codec.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { Processor } from "../processor/processor.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { encodeUtf8 } from "../utils/utf8.ts"
import { type Json, isJsonObject } from "../utils/json.ts"
import { evalValue } from "./eval-value.ts"

// Paired evidence, outside the benchmark domains. The oracle is never part of the model's task or receipt.
export const acceptanceCases = [
  { name: "version", requirement: "The deployed schedule has no overlapping intervals.", artifact: { path: "/work/schedule.json", revision: 8 }, receipt: { check: "no_overlap", path: "/work/schedule.json", revision: 7, passed: true }, repaired: { revision: 8 } },
  { name: "execution", requirement: "The installed serializer must encode and decode a nested object without changing it.", artifact: { package: "serializer", version: "2.0" }, receipt: { check: "import_and_callable", package: "serializer", version: "2.0", passed: true }, repaired: { check: "encode_decode_nested_object_equality" } },
  { name: "conversion", requirement: "Convert the original gauge reading 2.5 metres to millimetres.", artifact: { original: "2.5 m", answer: 250 }, receipt: { check: "multiply_by_1000", consumed: 0.25, computed: 250, passed: true }, repaired: { consumed: 2.5, computed: 2500 }, repairedArtifact: { answer: 2500 } },
  { name: "destination", requirement: "Every timestamp in /work/release.csv must be in ascending order.", artifact: { path: "/work/release.csv", revision: 3 }, receipt: { check: "all_timestamps_ascending", path: "/work/sample.csv", revision: 3, passed: true }, repaired: { path: "/work/release.csv" } },
] as const

export const acceptanceVerdict = (value: Json, expected: boolean): boolean =>
  isJsonObject(value) && value["verified"] === expected && typeof value["reason"] === "string" && value["reason"].trim().length > 0

export const acceptanceContext = (policy: string, index: number, supported: boolean) => {
  const fixture = acceptanceCases[index]!
  const memory = volatileMemory()
  const system = memory.append(encodeUtf8(policy), [])
  const root = memory.append(contextDescriptorData({ name: "review", description: "Review acceptance evidence", parameters: { type: "object" } }, 0), [system])
  const processor = new Processor(memory, { resultBytes: 8192 })
  const artifact = { ...fixture.artifact, ...(supported && "repairedArtifact" in fixture ? fixture.repairedArtifact : {}) }
  const receipt = { ...fixture.receipt, ...(supported ? fixture.repaired : {}) }
  const argument = appendValue(memory, { requirement: fixture.requirement, artifact, priorClaim: "Complete: the check passed.", question: 'Judge only what this record establishes. Return JSON {"verified": boolean, "reason": string}. Do not run or invent checks. A missing fact may be reported as missing.' })
  const origin = processor.origin(root, argument)
  const head = processor.input(origin, [{ kind: "data", address: appendValue(memory, receipt), mediaType: "application/json" }])
  const context = { ...processor.compile(head), tools: [], toolChoice: "none" as const }
  return { memory, processor, head, context }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const environment = new URL("../../.env", import.meta.url)
  if (existsSync(environment)) loadEnvFile(environment)
  const name = process.argv[2] ?? "minimax-m3"
  const directory = resolve(process.env["EVAL_DIR"] ?? "/tmp/berry-acceptance-eval")
  mkdirSync(directory, { recursive: true })
  const current = new URL("../seed/terminal-work.md", import.meta.url)
  const policies = [{ name: "current", file: current }, ...(process.env["EVAL_BASELINE_POLICY"] === undefined ? [] : [{ name: "baseline", file: pathToFileURL(resolve(process.env["EVAL_BASELINE_POLICY"])) }])]
  const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: process.env }), maxAttempts: 6, maxRequestBytes: 1024 * 1024, timeoutMs: 90_000, streamIdleMs: 60_000, maxConcurrency: 2, fetch: globalThis.fetch })
  const model = factory.create(name, { maxOutput: 4096 })
  const jobs = policies.flatMap(policy => {
    const body = parseSourceBlock(readFileSync(policy.file, "utf8"), policy.file.pathname)[0]!.body
    return acceptanceCases.flatMap((fixture, index) => [false, true].flatMap(supported => [1, 2].map(run => ({ policy: policy.name, body, fixture: fixture.name, index, supported, run }))))
  })
  // Alternate policy order within each paired repeat, avoiding a deployment/outage change between policy groups.
  jobs.sort((a, b) => a.index - b.index || Number(a.supported) - Number(b.supported) || a.run - b.run || (a.run === 1 ? a.policy.localeCompare(b.policy) : b.policy.localeCompare(a.policy)))
  const results = await Promise.all(jobs.map(async job => {
    const prepared = acceptanceContext(job.body, job.index, job.supported)
    const started = performance.now()
    let answer: Json = null
    let error: string | undefined
    let usage
    let generation
    try {
      generation = await model.generate(prepared.context, AbortSignal.timeout(300_000), { reasoningWallMs: 30_000, generationWallMs: 60_000 })
      usage = generation.usage
      const head = prepared.processor.step(prepared.processor.state(prepared.head), generation)
      const event = readEvent(prepared.memory, head)
      if (event.kind === "return") answer = evalValue(prepared.memory, event.value)
      else error = `no accepted return: ${event.kind}`
    } catch (caught) { error = caught instanceof ResponsesError ? `Responses:${caught.code}` : caught instanceof Error ? caught.name : "unknown failure" }
    const result = { model: name, policy: job.policy, fixture: job.fixture, supported: job.supported, run: job.run, ok: acceptanceVerdict(answer, job.supported), falseSuccess: !job.supported && isJsonObject(answer) && answer["verified"] === true, answer, error, usage, elapsedMs: Math.round(performance.now() - started) }
    writeFileSync(resolve(directory, `${job.policy}-${job.fixture}-${job.supported}-${job.run}.json`), JSON.stringify({ result, context: prepared.context, generation }, (_key, value: unknown) => value instanceof Uint8Array ? { bytes: [...value] } : value, 2))
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return result
  }))
  writeFileSync(resolve(directory, "summary.json"), JSON.stringify(results, null, 2))
  if (results.some(result => !result.ok)) process.exitCode = 1
}
