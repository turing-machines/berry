import { errorMessage } from "../utils/errors.cjs"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { FileHead, FileStorage } from "../adapters/file-storage.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { importBundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { closure } from "../memory/graph.ts"
import type { Address } from "../memory/address.ts"
import type { Context, MessagePart } from "../processor/model.ts"
import { Processor } from "../processor/processor.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { contextInvocation, line, registers } from "../processor/registers.ts"
import { decodeJson } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"

/** Folds a saved record into the exact window each generation received.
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
const processor = new Processor(memory, { resultBytes: Number(process.env["BERRY_RESULT_BYTES"] ?? 16 * 1024) })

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
  console.log(`--- SYSTEM\n${context.system}`)
  context.messages.forEach((message, index) => {
    const calls = message.role === "assistant" && message.calls !== undefined ? ` CALLS ${JSON.stringify(message.calls)}` : ""
    console.log(`--- MESSAGE ${index} ${message.role}${calls}`)
    for (const part of message.content) console.log(partText(part))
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
