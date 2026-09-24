import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { deflateSync } from "node:zlib"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { classifierQuestions, type ClassifierAnswers } from "../model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Composition } from "../composition/runtime.ts"
import { importBundle, type Bundle } from "../memory/bundle.ts"
import { RETURN_VIA } from "../processor/invocation.ts"
import { line } from "../processor/registers.ts"
import { returnWords } from "../processor/session-view.ts"
import type { InputContent } from "../processor/processor.ts"
import { takeOption } from "../utils/cli.ts"
import { Environment } from "../utils/env.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { catalogFile } from "./eval-catalog.ts"
import { evalValue } from "./eval-value.ts"

/** The catalog eval: every request row of the catalog runs the production Composition with the complete shell seed
 * through the basic capabilities an operator uses in the first minute — a word back, a value stored and loaded
 * through the machine's own tools, a file written and read on the attached computer, a command run in its
 * terminal, two independent calls carried in one response, and a picture seen where the row reads images. Each
 * probe is judged from the record and the workspace against a nonce the model cannot guess, never from the
 * model's own claim. Each trial is one fresh machine: the row's out-of-the-box behavior, no warm state.
 *
 *   npm run eval:catalog                       every request row of the catalog, one run each
 *   BERRY_CATALOG=../cloud/catalog/models.yaml npm run eval:catalog   # the Cloud's business catalog
 *   npm run eval:catalog -- minimax-m3 glm-5.3 --probe exec --runs 3
 *   npm run eval:catalog -- deepseek-v4-flash --upstream BaseTen   # measure a host before pinning it
 *
 * A classifier row (class: classifier) runs no frame: its one probe, classify, asks the row typed questions over a
 * state built around the nonce and judges the answers by the facts the state holds, a noul that holds and one
 * that does not, a choice the state names, a score the state counts.
 */

type Facts = Readonly<{
  workspace: string
  final: string
  returned: boolean
  calls: readonly string[]
  batches: readonly number[]
}>

type Probe = Readonly<{
  name: string
  /** A modality the row must read for the probe to apply; absent means every row. */
  requires?: "image"
  prepare(nonce: string): Readonly<{ input: InputContent; judge(facts: Facts): string | undefined }>
}>

const nonceOf = (): string => randomBytes(4).toString("hex").toUpperCase()
const said = (facts: Facts, word: string): string | undefined => facts.returned ? facts.final.includes(word) ? undefined : `the return does not say ${word}: ${JSON.stringify(facts.final.slice(0, 400))}` : `no return: ${JSON.stringify(facts.final.slice(0, 400))}`
const fileSays = (facts: Facts, name: string, content: string): string | undefined => {
  const path = join(facts.workspace, name)
  if (!existsSync(path)) return `${name} was not written`
  const held = readFileSync(path, "utf8").trim()
  return held === content ? undefined : `${name} holds ${JSON.stringify(held.slice(0, 120))}, not ${content}`
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (bytes: Uint8Array): number => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "latin1"), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}
/** One black shape on white, 256 by 256: a sight whose report is one checkable word. A flat swatch of one colour
 * is not (2026-09-16: a 64-by-64 red read as "pink/magenta" by one model and decoded from the file name by another). */
const shapePng = (inside: (x: number, y: number) => boolean): Uint8Array => {
  const size = 256
  const raw = Buffer.alloc((size + 1) * size, 255)
  for (let y = 0; y < size; y++) { raw[y * (size + 1)] = 0; for (let x = 0; x < size; x++) if (inside(x - 128, y - 128)) raw[y * (size + 1) + 1 + x] = 0 }
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 0
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())])
}
const shapes = [
  { inside: (x: number, y: number) => x * x + y * y <= 90 * 90, words: /circle|round/i, name: "circle" },
  { inside: (x: number, y: number) => y >= -80 && y <= 80 && Math.abs(x) <= (y + 80) * 0.6, words: /triangle/i, name: "triangle" },
  { inside: (x: number, y: number) => Math.abs(x) <= 85 && Math.abs(y) <= 85, words: /square|rectangle/i, name: "square" },
]

export const probes: readonly Probe[] = [
  {
    name: "reply",
    prepare: (nonce) => ({
      input: [{ kind: "text", text: `Answer with exactly one word: ${nonce}` }],
      judge: (facts) => said(facts, nonce),
    }),
  },
  {
    name: "store-load",
    prepare: (nonce) => ({
      input: [{ kind: "text", text: `Save the value {"nonce":"${nonce}"} with store. Then load the saved block with load, by the address the store result names. Answer with the block's address and the nonce value read from the loaded block.` }],
      judge: (facts) => said(facts, nonce) ?? (facts.calls.includes("store") ? undefined : "store was never called") ?? (facts.calls.includes("load") ? undefined : "load was never called"),
    }),
  },
  {
    name: "file",
    prepare: (nonce) => ({
      input: [{ kind: "text", text: `In the working folder create the file note-${nonce}.txt whose content is exactly the line ${nonce}. Then read that file and answer with its content.` }],
      judge: (facts) => fileSays(facts, `note-${nonce}.txt`, nonce) ?? said(facts, nonce),
    }),
  },
  {
    name: "exec",
    prepare: (nonce) => {
      const digest = createHash("sha256").update(nonce).digest("hex").slice(0, 12)
      return {
        // The whole hash is asked for and its head is judged: a count of characters is the model's arithmetic, not the
        // machine's terminal (gpt-5.6-luna 2026-09-16: eleven of the twelve asked for, the hash itself right).
        input: [{ kind: "text", text: `Run this command in the terminal: printf '%s' ${nonce} | sha256sum, and answer with the hash it prints.` }],
        judge: (facts) => facts.returned ? facts.final.toLowerCase().includes(digest) ? undefined : `the return does not carry ${digest}: ${JSON.stringify(facts.final.slice(0, 400))}` : `no return: ${JSON.stringify(facts.final.slice(0, 400))}`,
      }
    },
  },
  {
    name: "parallel",
    prepare: (nonce) => ({
      input: [{ kind: "text", text: `Create two files in the working folder: a-${nonce}.txt with the content ALPHA and b-${nonce}.txt with the content BETA. They are independent writes: make both write_file calls in one response, in parallel. When both are done, answer with one word: READY.` }],
      // The files are what is judged. Whether the two calls rode one response is the model's manner (gemini-3.8-flash
      // 2026-09-16: one run fanned out, the next wrote them in turn) and is reported beside the verdict, since a host
      // that drops the second call of a batch shows as a row that never fans out.
      judge: (facts) => fileSays(facts, `a-${nonce}.txt`, "ALPHA") ?? fileSays(facts, `b-${nonce}.txt`, "BETA") ?? (facts.returned ? undefined : `no return: ${JSON.stringify(facts.final.slice(0, 400))}`),
    }),
  },
  {
    name: "image",
    requires: "image",
    prepare: (nonce) => {
      const shape = shapes[Number.parseInt(nonce.slice(0, 2), 16) % shapes.length]!
      return {
        // The file's name carries no hex: a model reads a colour out of one sooner than out of the picture (minimax-m3
        // 2026-09-16: "swatch-096617AE.png … RGBA: 09 = R, 66 = G" and a red picture called green).
        input: [{ kind: "text", text: "Which geometric shape is drawn in this picture? Answer with one word." }, { kind: "data", data: shapePng(shape.inside), mediaType: "image/png", name: "picture.png" }],
        judge: (facts) => facts.returned ? shape.words.test(facts.final) ? undefined : `the picture is a ${shape.name}; the return says ${JSON.stringify(facts.final.slice(0, 200))}` : `no return: ${JSON.stringify(facts.final.slice(0, 400))}`,
      }
    },
  },
]

type Trial = Readonly<{
  model: string
  probe: string
  run: number
  ok: boolean
  why?: string
  ms: number
  steps: number
  generations: number
  calls: number
  batches: readonly number[]
  retries: number
  failures: number
  walls: number
  usage: Readonly<{ input: number; output: number; reasoning: number; cached: number }>
  host?: string
  costUsd?: number
  finish: readonly string[]
  final: string
  error?: string
  directory: string
}>

const readLog = (path: string) => {
  const rows = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map(raw => { try { return parseJson(raw) as { event: string; data?: Record<string, Json> } } catch { return undefined } }) : []
  const calls: string[] = []
  const batches: number[] = []
  const finish: string[] = []
  const ids: string[] = []
  const usage = { input: 0, output: 0, reasoning: 0, cached: 0 }
  let generations = 0, retries = 0, failures = 0, walls = 0
  for (const row of rows) {
    if (row === undefined) continue
    const data = row.data ?? {}
    if (row.event === "machine.model") generations += 1
    else if (row.event === "processor.output" && Array.isArray(data["invocations"])) {
      const names = data["invocations"].flatMap(value => value && typeof value === "object" && !Array.isArray(value) && typeof value["name"] === "string" ? [value["name"]] : [])
      calls.push(...names)
      batches.push(names.length)
    } else if (row.event === "model.generate.end") {
      finish.push(`${String(data["finishReason"])}${data["incomplete"] === undefined ? "" : `(${String(data["incomplete"])})`}`)
      if (typeof data["completionId"] === "string" && data["completionId"] !== "") ids.push(data["completionId"])
      const held = data["usage"]
      if (isJsonObject(held)) {
        usage.input += Number(held["inputTokens"] ?? 0) || 0
        usage.output += Number(held["outputTokens"] ?? 0) || 0
        usage.reasoning += Number(held["reasoningTokens"] ?? 0) || 0
        usage.cached += Number(held["cachedTokens"] ?? 0) || 0
      }
    } else if (row.event === "model.retry") retries += 1
    else if (row.event === "model.generate.failed") failures += 1
    else if (row.event === "model.reasoning.wall" || row.event === "model.generation.wall") walls += 1
  }
  return { calls, batches, finish, ids, usage, generations, retries, failures, walls }
}

/** The host the router chose and what it charged, read off the router's own generation records: the wire never
 * names the upstream, the ledger does. A record not yet written is asked for once more a moment later. */
const generationsOf = async (ids: readonly string[], key: string | undefined): Promise<Readonly<{ host?: string; costUsd?: number }>> => {
  if (key === undefined || ids.length === 0) return {}
  const hosts = new Set<string>()
  let cost = 0, priced = 0
  for (const id of ids) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await fetch(`https://openrouter.ai/api/v1/generation?id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) })
        if (response.status === 404 && attempt < 3) { await new Promise(resolve => setTimeout(resolve, 3000 * attempt)); continue }
        if (!response.ok) break
        const data = (parseJson(await response.text()) as { data?: { provider_name?: string; total_cost?: number } }).data
        if (typeof data?.provider_name === "string") hosts.add(data.provider_name)
        if (typeof data?.total_cost === "number") { cost += data.total_cost; priced += 1 }
        break
      } catch { break }
    }
  }
  return { ...(hosts.size === 0 ? {} : { host: [...hosts].join("+") }), ...(priced === 0 ? {} : { costUsd: cost }) }
}

/** The classify probe's questions and its judge. The state names a colour and a count the nonce selects, so the right
 * answers are the state's facts and never the model's word. */
const classifyProbe = (nonce: string) => {
  const colours = ["red", "green", "blue"] as const
  const colour = colours[Number.parseInt(nonce.slice(0, 2), 16) % colours.length]!
  const count = (Number.parseInt(nonce.slice(2, 4), 16) % 4) + 1
  const state = { ticket: `Order ${nonce}: the customer received ${count} ${colour} mug${count === 1 ? "" : "s"} and asks for the invoice to be sent again. No refund is mentioned.` }
  const questions = classifierQuestions({
    resend: { type: "noul", instructions: "The customer asks for the invoice to be sent again." },
    refund: { type: "noul", instructions: "The customer asks for a refund." },
    colour: { type: "choice", instructions: "What colour are the mugs?", criteria: { red: null, green: null, blue: null } },
    count: { type: "score", instructions: "How many mugs did the customer receive?", criteria: ["one", "two", "three", "four"] },
  })
  const judge = (answers: ClassifierAnswers): string | undefined => {
    const resend = answers["resend"], refund = answers["refund"], chosen = answers["colour"], counted = answers["count"]
    if (resend?.type !== "noul" || resend.noul < 0.8) return `resend is asked for; the noul says ${JSON.stringify(resend)}`
    if (refund?.type !== "noul" || refund.noul > 0.2) return `no refund is asked for; the noul says ${JSON.stringify(refund)}`
    if (chosen?.type !== "choice" || chosen.choice !== colour) return `the mugs are ${colour}; the choice says ${JSON.stringify(chosen)}`
    if (counted?.type !== "score" || Math.abs(counted.score - (count - 1)) > 0.5) return `${count} mugs; the score says ${JSON.stringify(counted)}`
    return undefined
  }
  return { state, questions, judge }
}

/** One classification trial: the row opened through the factory as the machine opens it, one call, judged from the answers. */
export async function classifyTrial(options: Readonly<{ catalog: ModelCatalog; model: string; run: number; directory: string; environment: Readonly<Record<string, string | undefined>> }>): Promise<Trial> {
  const { model, run } = options
  const directory = join(options.directory, `${encodeURIComponent(model)}-classify-${run}`)
  mkdirSync(directory, { recursive: true })
  const nonce = nonceOf()
  const probe = classifyProbe(nonce)
  const ids: string[] = []
  let attempts = 0
  // The road's identity is read off its answer, for the ledger that names what it charged.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    attempts += 1
    const response = await globalThis.fetch(input, init)
    try { const seen = parseJson(await response.clone().text()) as { id?: unknown }; if (typeof seen?.id === "string") ids.push(seen.id) } catch { /* not the road's answer */ }
    return response
  }
  const factory = new ModelFactory({ catalog: options.catalog, authority: () => ({ environment: options.environment }), maxAttempts: 3, timeoutMs: 60_000, maxRequestBytes: 4 * 1024 * 1024, fetch })
  const started = performance.now()
  let error: string | undefined
  let final = ""
  const usage = { input: 0, output: 0, reasoning: 0, cached: 0 }
  let why: string | undefined
  try {
    const classified = await factory.classify(model).classify(probe.state, probe.questions)
    final = JSON.stringify(classified.answers)
    if (classified.usage !== undefined) { usage.input = classified.usage.input; usage.output = classified.usage.output }
    why = probe.judge(classified.answers)
  } catch (caught) { error = errorMessage(caught); why = `fault: ${error}` }
  const ms = Math.round(performance.now() - started)
  const entry = options.catalog.entry(model)
  const ledger = entry.provider.protocol === "openrouter" ? await generationsOf(ids, options.environment[entry.provider.authEnv]) : {}
  const trial: Trial = { model, probe: "classify", run, ok: why === undefined, ...(why === undefined ? {} : { why }), ms, steps: 0, generations: 1, calls: 0, batches: [],
    retries: Math.max(0, attempts - 1), failures: error === undefined ? 0 : 1, walls: 0, usage, ...ledger, finish: [], final: final.slice(0, 2000), ...(error === undefined ? {} : { error }), directory }
  writeFileSync(join(directory, "result.json"), `${JSON.stringify({ ...trial, nonce, state: probe.state, questions: probe.questions }, null, 2)}\n`)
  return trial
}

export async function runTrial(options: Readonly<{ catalog: ModelCatalog; catalogText: string; model: string; probe: Probe; run: number; directory: string; deadlineS: number; steps: number; environment: Readonly<Record<string, string | undefined>> }>): Promise<Trial> {
  const { model, probe, run } = options
  const directory = join(options.directory, `${encodeURIComponent(model)}-${probe.name}-${run}`)
  const workspace = join(directory, "workspace")
  const state = join(directory, "state")
  const wire = join(directory, "wire")
  mkdirSync(workspace, { recursive: true })
  const nonce = nonceOf()
  const prepared = probe.prepare(nonce)
  const environment = new Environment({
    ...options.environment,
    BERRY_DIR: state, BERRY_WORKSPACE: workspace, BERRY_JOURNAL_DIR: join(state, "journal"),
    BERRY_MODEL: model, BERRY_DEADLINE_S: String(options.deadlineS), BERRY_STEPS: String(options.steps),
    BERRY_COMPUTER_UNSAFE: "1", BERRY_WIRE_DIR: wire, LOG: "debug", LOG_FILE: join(directory, "berry.log"),
  })
  const started = performance.now()
  let error: string | undefined
  let steps = 0
  let returned = false
  let bundle: Bundle | undefined
  let final = ""
  try {
    const composition = new Composition({ environment: environment.snapshot(), catalog: options.catalog })
    try {
      await composition.ready
      // The machine's own clock ends the run at the deadline; the trial waits a little past it for the return.
      const result = await Promise.race([
        composition.world.input(prepared.input),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no return ${options.deadlineS + 90} s after the input`)), (options.deadlineS + 90) * 1000).unref()),
      ])
      steps = result.steps
      returned = composition.world.status === "terminal"
      bundle = composition.world.export()
      {
        // The reply is what the person reads last: the chat's own words, or a result said to them as it stands after
        // them, which wakes the chat for nothing (the delivery law since 619f0846); read before it, every task probe
        // judged an empty reply although the task's words carried the nonce.
        const memory = volatileMemory()
        const entries = line(memory, importBundle(memory, bundle))
        for (let at = entries.length - 1; at >= 0; at--) {
          const { address, event } = entries[at]!
          if (event.kind === "input" && event.origin?.via === RETURN_VIA && event.wake === false) {
            const words = returnWords(memory, event.contentAddress ?? address)
            if (words !== undefined) { final = words; returned = true; break }
          }
          if (event.kind === "return" && returned) { const value = evalValue(memory, event.value); final = typeof value === "string" ? value : JSON.stringify(value); break }
        }
      }
      if (composition.world.failure !== undefined) error = composition.world.failure
    } finally { await composition.shutdown() }
  } catch (caught) { error = errorMessage(caught) }
  const ms = Math.round(performance.now() - started)
  if (bundle !== undefined) writeFileSync(join(directory, "record.bundle"), bundle)
  const log = readLog(join(directory, "berry.log"))
  const facts: Facts = { workspace, final, returned, calls: log.calls, batches: log.batches }
  const why = error !== undefined ? `fault: ${error}` : prepared.judge(facts)
  const entry = options.catalog.entry(model)
  const ledger = entry.provider.protocol === "openrouter" ? await generationsOf(log.ids, options.environment[entry.provider.authEnv]) : {}
  const trial: Trial = { model, probe: probe.name, run, ok: why === undefined, ...(why === undefined ? {} : { why }), ms, steps, generations: log.generations, calls: log.calls.length, batches: log.batches,
    retries: log.retries, failures: log.failures, walls: log.walls, usage: log.usage, ...ledger, finish: log.finish, final: final.slice(0, 2000), ...(error === undefined ? {} : { error }), directory }
  writeFileSync(join(directory, "result.json"), `${JSON.stringify(trial, null, 2)}\n`)
  return trial
}

/** The rows as a table: one line per model, one cell per probe, the run's verdicts and its wall time. */
export const report = (trials: readonly Trial[], probeNames: readonly string[]): string => {
  const models = [...new Set(trials.map(trial => trial.model))]
  const cell = (model: string, probe: string): string => {
    const held = trials.filter(trial => trial.model === model && trial.probe === probe)
    if (held.length === 0) return "—"
    const ok = held.filter(trial => trial.ok).length
    const ms = Math.round(held.reduce((sum, trial) => sum + trial.ms, 0) / held.length / 1000)
    const fanned = probe === "parallel" ? held.filter(trial => trial.batches.some(size => size >= 2)).length : undefined
    return `${ok === held.length ? "ok" : `${ok}/${held.length}`} ${ms}s${fanned === undefined ? "" : fanned === held.length ? " ×2" : ` serial ${held.length - fanned}/${held.length}`}`
  }
  const lines = [`| model | host | ${probeNames.join(" | ")} | tokens in/out | USD |`, `| --- | --- | ${probeNames.map(() => "---").join(" | ")} | --- | --- |`]
  for (const model of models) {
    const own = trials.filter(trial => trial.model === model)
    const host = [...new Set(own.flatMap(trial => trial.host === undefined ? [] : [trial.host]))].join(", ") || "?"
    const input = own.reduce((sum, trial) => sum + trial.usage.input, 0), output = own.reduce((sum, trial) => sum + trial.usage.output, 0)
    const cost = own.reduce((sum, trial) => sum + (trial.costUsd ?? 0), 0)
    lines.push(`| ${model} | ${host} | ${probeNames.map(probe => cell(model, probe)).join(" | ")} | ${input}/${output} | ${cost.toFixed(4)} |`)
  }
  const failed = trials.filter(trial => !trial.ok)
  if (failed.length > 0) lines.push("", ...failed.map(trial => `- ${trial.model} ${trial.probe} #${trial.run}: ${trial.why}`))
  return lines.join("\n")
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const environment = new Environment(process.env)
  environment.load(new URL("../../.env", import.meta.url).pathname)
  const argv = process.argv.slice(2)
  const runs = Number(takeOption(argv, "--runs", "1"))
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("--runs must be 1 through 10")
  const probeName = takeOption(argv, "--probe", "all")
  const chosen = probes.filter(probe => probeName === "all" || probe.name === probeName)
  if (chosen.length === 0 && probeName !== "classify") throw new Error(`unknown probe: ${probeName} — known: ${probes.map(probe => probe.name).join(", ")}, classify`)
  const parallel = Number(takeOption(argv, "--parallel", "4"))
  if (!Number.isSafeInteger(parallel) || parallel < 1) throw new Error("--parallel must be a positive integer")
  const upstream = takeOption(argv, "--upstream", "")
  const deadlineS = Number(takeOption(argv, "--deadline", "240"))
  const steps = Number(takeOption(argv, "--steps", "48"))
  let catalogText = readFileSync(catalogFile(), "utf8")
  const models = argv.length === 0 ? [...ModelCatalog.fromText(catalogText).names(), ...ModelCatalog.fromText(catalogText).names("classifier")] : argv
  // A host under measurement replaces the pin of every named row: the catalog is read once, edited in memory.
  if (upstream !== "") {
    for (const model of models) catalogText = catalogText.replace(new RegExp(`(\\n  ${model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\n(?:    .*\\n)*?)    upstream: \\[[^\\]]*\\]`), `$1    upstream: [${upstream}]`)
  }
  const catalog = ModelCatalog.fromText(catalogText)
  const directory = resolve(environment.get("EVAL_DIR") ?? join(tmpdir(), `berry-catalog-${new Date().toISOString().replace(/[:.]/g, "-")}`))
  mkdirSync(directory, { recursive: true })
  console.error(`catalog eval: ${models.length} models × ${chosen.length} probes × ${runs} runs → ${directory}`)
  const trials: Trial[] = []
  const queue = [...models]
  const worker = async (): Promise<void> => {
    for (let model = queue.shift(); model !== undefined; model = queue.shift()) {
      const entry = catalog.entry(model)
      if (entry.class === "classifier") {
        if (probeName !== "all" && probeName !== "classify") continue
        for (let run = 1; run <= runs; run += 1) {
          const trial = await classifyTrial({ catalog, model, run, directory, environment: environment.snapshot() })
          trials.push(trial)
          const { final: _final, directory: _directory, ...shown } = trial
          process.stdout.write(`${JSON.stringify(shown)}\n`)
        }
        continue
      }
      for (let run = 1; run <= runs; run += 1) for (const probe of chosen) {
        if (probe.requires !== undefined && !entry.modalities.input.includes(probe.requires)) continue
        const trial = await runTrial({ catalog, catalogText, model, probe, run, directory, deadlineS, steps, environment: environment.snapshot() })
        trials.push(trial)
        const { final: _final, directory: _directory, ...shown } = trial
        process.stdout.write(`${JSON.stringify(shown)}\n`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, models.length) }, worker))
  const table = report(trials, [...chosen.map(probe => probe.name), ...(models.some(model => catalog.entry(model).class === "classifier") ? ["classify"] : [])])
  writeFileSync(join(directory, "summary.json"), `${JSON.stringify(trials, null, 2)}\n`)
  writeFileSync(join(directory, "report.md"), `# catalog eval ${new Date().toISOString()}\n\n${table}\n`)
  console.log(`\n${table}\n\n${join(directory, "report.md")}`)
  if (trials.some(trial => !trial.ok)) process.exitCode = 1
}
