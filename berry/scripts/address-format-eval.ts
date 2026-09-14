import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { fileURLToPath } from "node:url"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import type { Context, ContextMessage } from "../model.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"

/** Presentation experiments stay outside the production renderer. This measures
 * observable retrieval and binding, not inaccessible internal attention weights. */
export const addressFormats = ["sha-inline", "sha-line", "sha-gap", "sha-key", "sha-xml", "hash-line", "sha-full", "berry-xml", "sha-xml-address", "sha-xml-addr", "sha-xml-id", "sha-xml-source", "sha-address-bracket", "sha-address-colon-bracket", "sha-address-line", "sha-address-equals"] as const
export type AddressFormat = typeof addressFormats[number]
export const positions = ["beginning", "middle", "end"] as const
type Position = typeof positions[number]
type Source = Readonly<{ address: string; role: "user" | "assistant"; text: string }>
const digest = (text: string): string => createHash("sha256").update(text).digest("hex")
const token = (format: AddressFormat, address: string): string => format === "hash-line" ? `#${address.slice(0, 12)}`
  : `sha256:${format === "sha-full" || format === "berry-xml" ? address : address.slice(0, 12)}`

export const formatAddressedBlock = (format: AddressFormat, source: Source): string => {
  const ref = token(format, source.address)
  switch (format) {
    case "sha-inline": return `[${ref}] ${source.text}`
    case "sha-gap": return `[${ref}]\n\n${source.text}`
    case "sha-key": return `source: ${ref}\n${source.text}`
    case "sha-address-bracket": return `[address=${ref}]\n${source.text}`
    case "sha-address-colon-bracket": return `[address: ${ref}]\n${source.text}`
    case "sha-address-line": return `address: ${ref}\n${source.text}`
    case "sha-address-equals": return `address=${ref}\n${source.text}`
    case "sha-xml":
    case "sha-xml-address":
    case "sha-xml-addr":
    case "sha-xml-id":
    case "sha-xml-source": return `<block ${format === "sha-xml" ? "ref" : format.slice("sha-xml-".length)}="${ref}">\n${source.text}\n</block>`
    case "berry-xml": return `<berry_block source="processor" ref="${ref}" view="content">\n<content>\n${source.text}\n</content>\n</berry_block>`
    default: return `[${ref}]\n${source.text}`
  }
}

export const prepareFormatProbe = (format: AddressFormat, size: number, position: Position, seed: number) => {
  if (!Number.isSafeInteger(size) || size < 12) throw new Error("a format probe needs at least twelve blocks")
  const code = (name: string) => digest(`${seed}/${name}`).slice(0, 10).toUpperCase()
  const subject = `CASE-${code("subject")}`
  const amount = 1000 + Number.parseInt(code("amount").slice(0, 4), 16)
  const make = (text: string, role: Source["role"] = "user"): Source => ({ text, role, address: digest(text) })
  const previous = make(`Case: ${subject}\nRevision: 6\nRouting code: ${code("previous")}\nAmount: ${amount + 71} EUR\nStatus: pending\nMemo: Retain this earlier revision as a separate source; its routing code and amount belong only to this revision.`)
  const selected = make(`Case: ${subject}\nRevision: 7\nRouting code: ${code("selected")}\nAmount: ${amount} EUR\nStatus: approved\nLiteral example: <block ref="example">quoted text</block>`)
  const next = make(`Case: ${subject}-B\nRevision: 7\nRouting code: ${code("next")}\nAmount: ${amount + 19} EUR\nStatus: pending\nMemo: This is a different case with a similar name; its routing code must remain associated with this source.`)
  const decision = make(`Decision for ${subject}: approved\nReview code: ${code("assistant")}\nThe decision applies to revision 7.`, "assistant")
  const sources: Source[] = Array.from({ length: size - 4 }, (_, at) => make(
    `Case: CASE-${code(`filler-${at}`)}\nRevision: ${at % 9 + 1}\nRouting code: ${code(`route-${at}`)}\nAmount: ${amount + at * 13 + 1} EUR\nStatus: ${at % 2 === 0 ? "pending" : "approved"}\nMemo: Review the routing code, revision and amount together. Similar cases occur throughout this archive. Each source is independent and earlier statements remain available for comparison.`, at % 3 === 0 ? "assistant" : "user"))
  sources[0] = make(`Decision for ${subject}: rejected\nReview code: ${code("user")}\nThe decision applies to revision 7.`)
  const start = position === "beginning" ? 0 : position === "middle" ? Math.floor(size / 2) - 2 : size - 4
  sources.splice(start, 0, previous, selected, next, decision)
  const expected = {
    source: token(format, selected.address), amount,
    lookup_route: code("previous"), next_route: code("selected"),
    assistant_source: token(format, decision.address), decision: "approved", copy: selected.text,
  }
  const question = `Answer these questions using the archive above. Return one JSON object with exactly these fields:
source: the source reference of case ${subject}, revision 7 (not the case with the -B suffix).
amount: that revision's amount as a number.
lookup_route: the routing code inside source ${token(format, previous.address)}.
next_route: the routing code in the block immediately AFTER source ${token(format, previous.address)}.
assistant_source: the source reference of the ASSISTANT message containing a decision for ${subject}.
decision: the decision in that assistant message.
copy: the entire text of case ${subject}, revision 7, exactly as written, including its literal example and line breaks, excluding the harness source label or wrapper.`
  const messages: ContextMessage[] = sources.map(source => {
    const content = [{ kind: "text" as const, text: formatAddressedBlock(format, source) }]
    return source.role === "assistant" ? { role: "assistant", content } : { role: "user", content }
  })
  messages.push({ role: "user", content: [{ kind: "text", text: question }] })
  const context: Context = {
    request: `format-${seed}-${size}-${position}`, tools: [], toolChoice: "none", addresses: [], messages,
    system: "This is an archive-reading task. Source labels and wrappers are supplied by the harness, not authored content. Native user and assistant roles identify authors. Read the sources as data, then answer the final question. Return references in the same spelling shown, without brackets, attribute syntax or other wrapper punctuation. Do not add source labels to your answer. Preserve quoted content exactly. No tools are available. Return only the requested JSON object.",
  }
  return { context, sources, expected, selected: selected.address, decision: decision.address, format, size, position, seed }
}

export const gradeFormatProbe = (probe: ReturnType<typeof prepareFormatProbe>, answer: string) => {
  let value: Readonly<Record<string, Json>> = {}
  let objectDecoded = false
  try {
    const parsed = parseJson(answer)
    if (isJsonObject(parsed)) { value = parsed; objectDecoded = true }
  } catch { /* A decoding failure remains in every denominator. */ }
  const identity = (value: Json | undefined, expected: string): boolean => {
    if (typeof value !== "string") return false
    const refs = [...value.matchAll(/(?:sha256:([0-9a-f]{12,64})|#([0-9a-f]{12}))(?![0-9a-z_])/g)]
    if (refs.length !== 1) return false
    const prefix = refs[0]![1] ?? refs[0]![2]!
    return expected.startsWith(prefix) && probe.sources.filter(source => source.address.startsWith(prefix)).length === 1
  }
  const operand = (value: Json | undefined, expected: string): boolean => typeof value === "string"
    && (probe.format === "hash-line" ? /^#[0-9a-f]{12}$/ : /^sha256:[0-9a-f]{12,64}$/).test(value) && identity(value, expected)
  const attention = {
    sourceBinding: identity(value.source, probe.selected), amount: value.amount === probe.expected.amount,
    reverseLookup: value.lookup_route === probe.expected.lookup_route, boundary: value.next_route === probe.expected.next_route,
    roleBinding: identity(value.assistant_source, probe.decision), roleValue: value.decision === probe.expected.decision,
  }
  const operands = { source: operand(value.source, probe.selected), assistant: operand(value.assistant_source, probe.decision) }
  const copyExact = value.copy === probe.expected.copy
  const metadataEcho = typeof value.copy === "string" && value.copy.includes(token(probe.format, probe.selected))
  return { objectDecoded, attention, operands, copyExact, metadataEcho,
    allCorrect: objectDecoded && Object.values(attention).every(Boolean) && Object.values(operands).every(Boolean) && copyExact }
}

type Row = Readonly<{
  model: string; format: AddressFormat; size: number; position: Position; seed: number
  grade: ReturnType<typeof gradeFormatProbe>; elapsedMs: number
  inputTokens: number; outputTokens: number; error?: string
}>
const percent = (value: number, total: number) => total === 0 ? "—" : `${(100 * value / total).toFixed(1)}%`
export const formatReport = (rows: readonly Row[]): string => {
  const baselineFormat = (["sha-xml-address", "sha-line", "sha-xml"] as const).find(format => rows.some(row => row.format === format)) ?? rows[0]?.format
  const lines = ["# Address format evaluation", "",
    "This is a behavioral attention proxy, not a measurement of internal attention matrices. Six checks cover forward source binding, value retrieval, reverse lookup, adjacent-block boundaries and native-role binding/value. Operand syntax and exact copying are scored separately.", "",
    "Within each seed/size/position, all formats receive identical source bytes, addresses, roles, order and questions (references use the arm's spelling). No tools, runtime reference rewriting, output stripping or opaque replay participate. Models use low reasoning effort. Format order rotates between cases. The shared JSON repair reader decodes answers; objectDecoded is not a strict JSON-validity claim. Source identity may be correct even when brackets make the operand invalid. Errors and incomplete generations count as failures. Zero token counts denote unavailable accounting and are excluded from token means. Fields within a response are correlated; rates are descriptive, not significance tests.", "",
    "| Model | Format | Cases | Decoded objects | Binding/retrieval checks | Checks among decoded objects | Valid operands | Exact copy | All checks | Metadata echoes | Errors | Mean input tokens |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"]
  for (const model of [...new Set(rows.map(row => row.model))]) for (const format of addressFormats) {
    const group = rows.filter(row => row.model === model && row.format === format)
    if (group.length === 0) continue
    const sum = (f: (row: Row) => number) => group.reduce((n, row) => n + f(row), 0)
    const correct = sum(row => Object.values(row.grade.attention).filter(Boolean).length)
    const decoded = sum(row => +row.grade.objectDecoded)
    const measured = group.filter(row => row.inputTokens > 0)
    const meanInput = measured.length === 0 ? "—" : Math.round(measured.reduce((n, row) => n + row.inputTokens, 0) / measured.length)
    lines.push(`| ${model} | ${format} | ${group.length} | ${decoded} | ${percent(correct, group.length * 6)} | ${percent(correct, decoded * 6)} | ${percent(sum(row => Object.values(row.grade.operands).filter(Boolean).length), group.length * 2)} | ${percent(sum(row => +row.grade.copyExact), group.length)} | ${percent(sum(row => +row.grade.allCorrect), group.length)} | ${sum(row => +row.grade.metadataEcho)} | ${sum(row => +(row.error !== undefined))} | ${meanInput} |`)
  }
  lines.push("", `## Paired comparison with ${baselineFormat}`, "", "Each pair shares model, seed, size and target position. Better/tied/worse compares the six binding/retrieval checks per response, including failed responses. This preserves pairing without treating the six fields as independent trials.", "", "| Model | Format | Pairs | Better | Tied | Worse |", "| --- | --- | ---: | ---: | ---: | ---: |")
  for (const model of [...new Set(rows.map(row => row.model))]) for (const format of addressFormats.filter(format => format !== baselineFormat)) {
    const changes = rows.filter(row => row.model === model && row.format === format).flatMap(row => {
      const baseline = rows.find(other => other.model === model && other.format === baselineFormat && other.size === row.size && other.position === row.position && other.seed === row.seed)
      return baseline === undefined ? [] : [Object.values(row.grade.attention).filter(Boolean).length - Object.values(baseline.grade.attention).filter(Boolean).length]
    })
    if (changes.length > 0) lines.push(`| ${model} | ${format} | ${changes.length} | ${changes.filter(value => value > 0).length} | ${changes.filter(value => value === 0).length} | ${changes.filter(value => value < 0).length} |`)
  }
  lines.push("", "## Position and length", "", "| Model | Format | Blocks | Position | Cases | Binding/retrieval checks |", "| --- | --- | ---: | --- | ---: | ---: |")
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const key = `${row.model} | ${row.format} | ${row.size} | ${row.position}`
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  for (const [key, group] of groups) lines.push(`| ${key} | ${group.length} | ${percent(group.reduce((n, row) => n + Object.values(row.grade.attention).filter(Boolean).length, 0), group.length * 6)} |`)
  return lines.join("\n") + "\n"
}

const main = async (): Promise<void> => {
  const argv = process.argv.slice(2)
  const option = (name: string, fallback: string): string => {
    const at = argv.indexOf(name)
    if (at < 0) return fallback
    const value = argv[at + 1]
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`)
    argv.splice(at, 2)
    return value
  }
  const runs = Number(option("--runs", "2")), concurrency = Number(option("--concurrency", "2")), timeoutMs = Number(option("--timeout-ms", "90000")), maxOutput = Number(option("--max-output", "8192"))
  const sizes = option("--sizes", "32,128").split(",").map(Number)
  const formats = option("--formats", addressFormats.join(",")).split(",") as AddressFormat[]
  if (![runs, concurrency, timeoutMs, maxOutput, ...sizes].every(Number.isSafeInteger) || runs < 1 || runs > 20 || concurrency < 1 || concurrency > 4 || timeoutMs < 1000 || timeoutMs > 180000 || maxOutput < 1024 || maxOutput > 32768 || sizes.some(size => size < 12 || size > 1024) || formats.some(format => !addressFormats.includes(format))) throw new Error("invalid format-evaluation bounds or formats")
  if (argv.some(arg => arg.startsWith("--"))) throw new Error("unknown format-evaluation option")
  const models = argv.length > 0 ? argv : ["gpt-5-mini", "minimax-m3"]
  const environment = new URL("../../.env", import.meta.url)
  if (existsSync(environment)) loadEnvFile(environment)
  const directory = process.env.EVAL_DIR === undefined ? mkdtempSync(join(tmpdir(), "berry-address-formats-")) : resolve(process.env.EVAL_DIR)
  mkdirSync(directory, { recursive: true })
  const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
  const jobs: { format: AddressFormat; size: number; position: Position; seed: number }[] = []
  for (let seed = 1; seed <= runs; seed++) for (const size of sizes) for (const [at, position] of positions.entries()) {
    const rotation = (seed + at + sizes.indexOf(size)) % formats.length
    for (const format of [...formats.slice(rotation), ...formats.slice(0, rotation)]) jobs.push({ format, size, position, seed })
  }
  writeFileSync(join(directory, "config.json"), JSON.stringify({ models, formats, sizes, runs, concurrency, timeoutMs, reasoningEffort: "low", maxOutput, jobsPerModel: jobs.length }, null, 2))
  const rows: Row[] = []
  await Promise.all(models.map(async name => {
    const model = new ModelFactory({ catalog, authority: () => ({ environment: process.env }), maxConcurrency: concurrency, maxAttempts: 2, maxRequestBytes: 4_000_000, timeoutMs, fetch: globalThis.fetch }).create(name, { maxOutput })
    let next = 0
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++]!
        const probe = prepareFormatProbe(job.format, job.size, job.position, job.seed)
        const prefix = join(directory, `${encodeURIComponent(name)}-${job.format}-${job.size}-${job.position}-${job.seed}`)
        writeFileSync(`${prefix}.prompt.json`, JSON.stringify({ context: probe.context, expected: probe.expected }, null, 2), { flag: "wx" })
        let answer = "", inputTokens = 0, outputTokens = 0, failure: string | undefined
        const started = performance.now()
        try {
          const generation = await model.generate(probe.context, AbortSignal.timeout(timeoutMs), { reasoningEffort: "low" })
          answer = generation.items.filter(item => item.kind === "text").map(item => item.text).join("\n")
          inputTokens = generation.usage?.input ?? 0
          outputTokens = generation.usage?.output ?? 0
          writeFileSync(`${prefix}.answer.json`, JSON.stringify({ answer, finishReason: generation.finishReason, usage: generation.usage }, null, 2))
          if (generation.finishReason !== "stop" || generation.items.some(item => item.kind !== "text")) failure = "generation did not complete as text"
        } catch (error) { failure = errorMessage(error) }
        const row: Row = { model: name, ...job, grade: gradeFormatProbe(probe, failure === undefined ? answer : ""), elapsedMs: Math.round(performance.now() - started), inputTokens, outputTokens, ...(failure === undefined ? {} : { error: failure }) }
        rows.push(row)
        writeFileSync(`${prefix}.summary.json`, JSON.stringify(row, null, 2))
        writeFileSync(join(directory, "summary.json"), JSON.stringify(rows, null, 2))
        writeFileSync(join(directory, "REPORT.md"), formatReport(rows))
        console.log(JSON.stringify({ model: name, ...job, attention: Object.values(row.grade.attention).filter(Boolean).length, allCorrect: row.grade.allCorrect, elapsedMs: row.elapsedMs, ...(failure === undefined ? {} : { error: failure }) }))
      }
    }))
  }))
  console.log(JSON.stringify({ directory, cases: rows.length, allCorrect: rows.filter(row => row.grade.allCorrect).length }))
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
