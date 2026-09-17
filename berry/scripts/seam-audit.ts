/** The seam audit over a round's records: every generation classified by what decided it (R ritual, A a reading
 * after the act, A2 a reading after an act whose reply carried no page, C2 a page read one per generation beyond the
 * first pair, C3 a filter panel opened or applied, P a refused prior, B a blind probe, L a loop, D a decision), with
 * the model seconds per class, the replies that rode by a page's head and the stale references that followed. See
 * .claude/skills/seam-audit/SKILL.md. Usage: node scripts/seam-audit.ts [--story] <results/<run>/1 | task dir>...;
 * --story prints each record as a storyboard first, one line per generation step (the words, the call, what the
 * reply carried), which is how the classes are settled by reading. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { FilePersistence } from "../adapters/storage/file-persistence.ts"
import { Memory } from "../memory/memory.ts"
import { Address } from "../memory/address.ts"
import { eventReader, decodeContent, type Event } from "../processor/record.ts"
import { contextDescriptorAt, toolDefinition } from "../processor/context-descriptor.ts"
import { decodeJson } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"

type Step = Readonly<{ kind: "call" | "words" | "rejection" | "return"; tool?: string; arg: string; words: string; receipt: string }>
const ACTIONS = new Set(["browser_click", "browser_navigate", "browser_type", "browser_fill_form", "browser_select_option", "browser_press_key", "browser_navigate_back", "browser_hover", "browser_drag"])
const READS = new Set(["browser_snapshot", "browser_evaluate", "browser_find", "browser_console_messages", "browser_network_requests", "browser_take_screenshot"])
const PAGELESS = new Set(["browser_type", "browser_fill_form", "browser_select_option", "browser_press_key"])
const PROBE = /"command":"(ls|find|cat|ps|docker|grep|for|mysql|php|which|env|printenv)/
const REST = /\/rest\/|\/V1\/|api_key|Bearer|admin\/export|graphql/
const ID_URL = /\/(?:id|edit|view)\/\d+/
const APPLY = /"element":"[^"]*(Apply Filters|Search button|Search|Apply)[^"]*"/i
const FILTERS = /"element":"[^"]*(Filters button|Filters)[^"]*"/i
const CLASSES = ["D", "R", "A", "A2", "C2", "C3", "P", "B", "L"] as const
type Class = typeof CLASSES[number]

const text = (memory: Memory, address: Address, max: number): string => {
  const block = memory.get(address)
  if (!block) return ""
  try { return decodeContent(block).map(part => part.kind === "text" ? part.text : `<data ${part.mediaType}>`).join(" | ").slice(0, max) }
  catch { const s = new TextDecoder().decode(block.data()); return s.slice(0, max) }
}
const toolName = (memory: Memory, address: Address): string => {
  const descriptor = contextDescriptorAt(memory, address)
  if (descriptor !== undefined) return descriptor.name
  try { return toolDefinition(decodeJson(memory.get(address)!.data()), "tool definition").name } catch { return String(address).slice(0, 12) }
}

/** The steps of a record, oldest first: what the model did at each generation and what came back. */
const steps = (directory: string): Step[] => {
  const persistence = new FilePersistence(directory)
  const memory = new Memory(persistence.storage)
  const read = eventReader(memory)
  let head: Address | undefined = persistence.heads.read()
  const events: Event[] = []
  for (let n = 0; head && n < 20_000; n++) {
    const event = read(head)
    events.push(event)
    if (!("predecessor" in event)) break
    head = (event as { predecessor: Address }).predecessor
  }
  events.reverse()
  const out: Step[] = []
  const pendingReceipt = new Map<string, number>()
  for (const event of events) {
    if (event.kind === "output") {
      if (event.source === "machine") continue
      const words = event.items.filter(item => item.kind === "text").map(item => (item as { text: string }).text).join(" ")
      const calls = event.items.filter(item => item.kind === "invoke") as readonly { tool: Address; argument: Address }[]
      if (calls.length === 0) { out.push({ kind: "words", arg: "", words, receipt: "" }); continue }
      calls.forEach((call, slot) => { pendingReceipt.set(`${slot}`, out.length); out.push({ kind: "call", tool: toolName(memory, call.tool), arg: text(memory, call.argument, 600), words, receipt: "" }) })
    } else if (event.kind === "result") {
      const at = out.length - 1 - [...out].reverse().findIndex(step => step.kind === "call")
      if (at >= 0 && at < out.length) out[at] = { ...out[at]!, receipt: text(memory, event.value, 400_000) }
    } else if (event.kind === "rejection") out.push({ kind: "rejection", arg: "", words: event.reason.slice(0, 160), receipt: "" })
    else if (event.kind === "return" && event.source !== "machine") out.push({ kind: "return", arg: "", words: text(memory, event.value, 300), receipt: "" })
  }
  return out
}

const classify = (steps: readonly Step[], prelude: boolean): Class[] => {
  const out: Class[] = []
  steps.forEach((step, i) => {
    const before = steps.slice(0, i).filter(held => held.kind === "call")
    const previous = before[before.length - 1]
    let c: Class = "D"
    if (step.kind === "rejection" || step.kind === "words") c = "P"
    else if (step.kind === "call") {
      const tool = step.tool ?? "", arg = step.arg
      const readsInARow = (): number => { let n = 0; for (const held of [...before].reverse()) { if (READS.has(held.tool ?? "")) n += 1; else break } return n }
      if (!prelude && before.length < 3 && ["load", "browser", "browser_snapshot"].includes(tool)) c = "R"
      else if (tool === "load") c = "C3"
      else if (tool === "browser_snapshot") c = previous && PAGELESS.has(previous.tool ?? "") ? "A2" : previous && ACTIONS.has(previous.tool ?? "") ? "A" : previous && previous.tool === "browser_snapshot" ? "L" : previous && READS.has(previous.tool ?? "") ? "A" : "D"
      else if (tool === "read_file" && arg.includes("page-")) c = "A"
      else if (tool === "exec" && PROBE.test(arg)) c = "B"
      else if (["browser_network_requests", "browser_network_request", "web_fetch", "browser_wait_for"].includes(tool)) c = "B"
      else if (tool === "browser_evaluate" && REST.test(arg)) c = "B"
      else if (tool === "browser_click" && APPLY.test(arg) && previous && ["browser_fill_form", "browser_type", "browser_select_option"].includes(previous.tool ?? "")) c = "C3"
      else if (tool === "browser_click" && FILTERS.test(arg)) c = "C3"
      else if (tool === "browser_evaluate" && previous?.tool === "browser_navigate" && ID_URL.test(previous.arg) && before.slice(0, -1).some(held => held.tool === "browser_evaluate") && before.filter(held => held.tool === "browser_navigate" && ID_URL.test(held.arg)).length >= 2) c = "C2"
      else if (READS.has(tool)) c = readsInARow() >= 2 ? "L" : "D"
      else if (tool === "browser_navigate" && ID_URL.test(arg)) { let run = 0; for (const held of [...before].reverse()) { if (held.tool === "browser_navigate" && ID_URL.test(held.arg)) run += 1; else break } c = run >= 1 ? "C2" : "D" }
    }
    out.push(c)
  })
  return out
}

const generationsMs = (directory: string): number[] => {
  const log = join(directory, "..", "berry.log")
  if (!existsSync(log)) return []
  return readFileSync(log, "utf8").split("\n").filter(line => line.includes('"model.generate.end"')).map(line => { try { return Number((parseJson(line, { repair: false }) as { data: { ms: number } }).data.ms) / 1000 } catch { return 0 } })
}

const taskDirs = (given: readonly string[]): string[] => given.flatMap(path => existsSync(join(path, ".berry")) ? [path] : readdirSync(path).map(name => join(path, name)).filter(child => statSync(child).isDirectory() && existsSync(join(child, ".berry"))))

const story = process.argv.includes("--story")
const dirs = taskDirs(process.argv.slice(2).filter(arg => arg !== "--story"))
/** What a reply carried, in a line: its verdict, its note, the page's change, the refusal. */
const carried = (receipt: string): string => {
  try {
    const value = parseJson(receipt, { repair: false }) as Record<string, unknown>
    const page = value["page"] as Record<string, unknown> | undefined
    return [value["ok"] === false ? "REFUSED" : "", typeof value["error"] === "string" ? `error=${value["error"].slice(0, 120)}` : "", page?.["change"] === undefined ? "" : `change="${String(page["change"])}"`, page?.["readings"] === undefined ? "" : `readings="${String(page["readings"])}"`, typeof value["note"] === "string" ? `note="${value["note"].slice(0, 160)}"` : "", value["pageNow"] === undefined ? "" : "pageNow", value["indeterminate"] === true ? "indeterminate" : ""].filter(Boolean).join(" ")
  } catch { return receipt.slice(0, 120).replace(/\s+/g, " ") }
}
if (story) for (const dir of dirs) {
  console.log(`\n=== ${dir}`)
  let generation = 0
  for (const step of steps(join(dir, ".berry"))) {
    if (step.kind === "call") { generation += 1; console.log(`[${generation}] ${step.words.replace(/\s+/g, " ").slice(0, 200)}\n    CALL ${step.tool} ${step.arg.replace(/\s+/g, " ").slice(0, 220)}\n    GOT ${step.receipt.length}b ${carried(step.receipt)}`) }
    else if (step.kind === "words") { generation += 1; console.log(`[${generation}] words: ${step.words.replace(/\s+/g, " ").slice(0, 300)}`) }
    else if (step.kind === "rejection") console.log(`    REJECTED: ${step.words}`)
    else console.log(`    RETURN ${step.words.replace(/\s+/g, " ").slice(0, 300)}`)
  }
}
if (dirs.length === 0) { console.error("usage: node scripts/seam-audit.ts <results/<run>/1 | task dir>..."); process.exit(1) }
const totals = new Map<Class, number>(); const seconds = new Map<Class, number>()
let heads = 0, stale = 0, receipts = 0, pairs = 0, pairsBeyondFirst = 0
console.log("task            gens " + CLASSES.map(c => c.padStart(3)).join(" ") + "  head stale pairs")
for (const dir of dirs) {
  const record = steps(join(dir, ".berry"))
  const prelude = record.slice(0, 3).some(step => step.kind === "call" && step.tool === "load") === false
  const classes = classify(record, prelude)
  const ms = generationsMs(join(dir, ".berry"))
  const counts = new Map<Class, number>()
  classes.forEach((c, i) => { counts.set(c, (counts.get(c) ?? 0) + 1); totals.set(c, (totals.get(c) ?? 0) + 1); seconds.set(c, (seconds.get(c) ?? 0) + (ms[i] ?? 0)) })
  let taskHeads = 0, taskStale = 0, taskPairs = 0
  const calls = record.filter(step => step.kind === "call")
  for (const step of calls) { receipts += 1; if (/\[the head: \d+ of \d+ bytes/.test(step.receipt)) taskHeads += 1; if (step.receipt.includes("named no element of the page")) taskStale += 1 }
  for (let i = 0; i + 1 < calls.length; i += 1) {
    const opens = (calls[i]!.tool === "browser_navigate" && ID_URL.test(calls[i]!.arg)) || (calls[i]!.tool === "browser_click" && /"element":"[^"]*(Edit|review \d+|row \d+)/i.test(calls[i]!.arg))
    if (opens && ["browser_evaluate", "browser_snapshot", "browser_navigate_back"].includes(calls[i + 1]!.tool ?? "")) taskPairs += 1
  }
  heads += taskHeads; stale += taskStale; pairs += taskPairs; pairsBeyondFirst += Math.max(0, taskPairs - 1) * 2
  console.log(`${dir.split("/").slice(-1)[0]!.padEnd(15)} ${String(classes.length).padStart(4)} ` + CLASSES.map(c => String(counts.get(c) ?? 0).padStart(3)).join(" ") + `  ${String(taskHeads).padStart(4)} ${String(taskStale).padStart(5)} ${String(taskPairs).padStart(5)}`)
}
const total = [...totals.values()].reduce((a, b) => a + b, 0)
const decisions = totals.get("D") ?? 0
console.log(`\n${dirs.length} tasks, ${total} generations, decisions ${decisions} (${Math.round(100 * decisions / Math.max(1, total))}%), non-decisions ${total - decisions}`)
console.log("model seconds by class: " + CLASSES.map(c => `${c} ${Math.round(seconds.get(c) ?? 0)}s`).join(", "))
console.log(`replies ${receipts}, by a page's head ${heads}, stale references refused ${stale}, page-read pairs ${pairs} (${pairsBeyondFirst} generations beyond the first pair)`)
