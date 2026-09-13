import { errorMessage } from "../utils/errors.cjs"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { FileHead, FileStorage } from "../adapters/storage/file-storage.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { importBundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { closure } from "../memory/graph.ts"
import type { Address } from "../memory/address.ts"
import type { Context, MessagePart } from "../model.ts"
import { contextInstructions, contextContent } from "../model.ts"
import type { Json } from "../utils/json.ts"
import { Processor } from "../processor/processor.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { contextDescriptorAt, toolDefinition } from "../processor/context-descriptor.ts"
import { PROCESSOR_TOOL_NAMES } from "../processor/tools.ts"
import { readFileWindow } from "../world/files.ts"
import type { Tool } from "../processor/invocation.ts"
import type { ToolDefinition } from "../model.ts"
import { contextInvocation, line, registers } from "../processor/registers.ts"
import { decodeJson } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"

/** Folds a saved record into its portable context, using the default source presentation.
 * Usage: node scripts/window.ts BUNDLE|.berry-DIRECTORY [TEXT] [--outputs] [--tools] [--brief] */
const [file, ...rest] = process.argv.slice(2)
if (file === undefined) throw new Error("supply a .bundle path or a .berry directory, an optional match text, and --outputs, --tools or --brief")
const flags = new Set(rest.filter((word) => word.startsWith("--")))
const match = rest.find((word) => !word.startsWith("--"))
const open = (): Readonly<{ memory: Memory; head: Address }> => {
  if (!statSync(file).isDirectory()) {
    const memory = volatileMemory()
    return { memory, head: importBundle(memory, new Uint8Array(readFileSync(file))) }
  }
  const head = new FileHead(file).read()
  if (head === undefined) throw new Error(`${file} has no selected head`)
  return { memory: new Memory(new FileStorage(join(file, "blocks"))), head }
}
const { memory, head } = open()
// The record holds the definitions of the world's tools the frames named (the descriptor's edges); bound here as
// stubs that never run, they give the replayed window the same names, receipts and read windows the model saw.
const definitions = new Map<string, ToolDefinition>()
const visit = (address: Address, seen = new Set<string>()): void => {
  if (seen.has(address.toString())) return
  seen.add(address.toString())
  const descriptor = contextDescriptorAt(memory, address)
  if (descriptor === undefined) return
  for (const edge of descriptor.tools) {
    if (contextDescriptorAt(memory, edge) !== undefined) { visit(edge, seen); continue }
    const block = memory.get(edge)
    if (block === undefined) continue
    try { const definition = toolDefinition(decodeJson(block.data()), "tool definition"); definitions.set(definition.name, definition) } catch { /* not a definition */ }
  }
}
visit(contextInvocation(memory, registers(memory, line(memory, head))).target)
// A record from before the tool list was the descriptor's edges holds the definitions too, appended by the ToolSet
// that bound them: every invocation's tool address names one.
for (const { event } of line(memory, head)) {
  if (event.kind !== "output") continue
  for (const item of event.items) {
    if (!("tool" in item) || definitions.size > 64) continue
    const block = memory.get(item.tool)
    if (block === undefined || block.edges.length > 0) continue
    try { const definition = toolDefinition(decodeJson(block.data()), "tool definition"); definitions.set(definition.name, definition) } catch { /* a descriptor or data */ }
  }
}
const stubs: Tool[] = [...definitions.values()].filter((definition) => !PROCESSOR_TOOL_NAMES.has(definition.name)).map((definition) => ({
  definition,
  execute: () => Promise.reject(new Error(`${definition.name} is replayed, never run`)),
  ...(definition.name === "read_file" ? { window: (args: Json | undefined) => readFileWindow(args) } : {}),
}))
const processor = new Processor(memory, { resultBytes: Number(process.env["BERRY_RESULT_BYTES"] ?? 16 * 1024), tools: stubs })

const value = (address: Address): string => {
  const bytes = memory.get(address)!.data()
  try { return JSON.stringify(decodeJson(bytes)) } catch { return decodeUtf8(bytes, false) }
}
const partText = (part: MessagePart): string => part.kind === "text" ? part.text
  : /^(?:text\/|application\/json)/.test(part.mediaType) ? `[data ${part.mediaType}] ${decodeUtf8(part.data, false)}` : `[data ${part.mediaType} ${part.data.length} bytes]`

const show = (context: Context): void => {
  console.log(`=== REQUEST ${context.request}`)
  if (flags.has("--tools")) {
    console.log(JSON.stringify(context.tools, null, 1))
    return
  }
  console.log(`--- SYSTEM\n${contextInstructions(context)}`)
  context.messages.forEach((message, index) => {
    const calls = message.role === "assistant" && message.calls !== undefined ? ` CALLS ${JSON.stringify(message.calls)}` : ""
    console.log(`--- MESSAGE ${index} ${message.role}${calls}`)
    for (const part of contextContent(message, context.addresses)) console.log(partText(part))
  })
}

for (const block of closure(memory, head)) {
  let event: ReturnType<typeof readEvent>
  try { event = readEvent(memory, block.address) } catch { continue }
  if (event.kind !== "return" && !(event.kind === "output" && flags.has("--outputs"))) continue
  const text = event.kind === "return" ? decodeContent(memory.get(event.value)!).flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") : ""
  let argument: string
  try { argument = value(contextInvocation(memory, registers(memory, line(memory, block.address))).argument) } catch (error) { argument = `unreadable: ${errorMessage(error)}` }
  if (match !== undefined && !text.includes(match) && !argument.includes(match) && !block.address.toString().startsWith(match)) continue
  let status: string
  try { status = processor.status(block.address) } catch { status = "unresolved" }
  console.log(`##### ${block.address.toString()} ${event.kind} status=${status} argument=${argument}`)
  if (event.kind === "return") console.log(`FINAL: ${text}`)
  else for (const item of event.items) console.log(item.kind === "invoke" ? `CALL ${item.tool.toString()} ${value(item.argument)}` : item.kind === "text" ? `TEXT ${item.text}` : `DATA ${item.mediaType}`)
  if (flags.has("--brief")) continue
  const history = line(memory, block.address, undefined, "computation")
  let admission: Address | undefined
  for (let index = history.length - 1; index >= 0 && admission === undefined; index -= 1) if (history[index]!.event.kind === "observation") admission = history[index]!.address
  if (admission === undefined) continue
  try { show(processor.compile(admission)) } catch (error) { console.log(`window unavailable: ${errorMessage(error)}`) }
}
