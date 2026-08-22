import { createInterface } from "node:readline"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { loadDotEnv } from "../infra/env.ts"
import { flagOf } from "../infra/cli.ts"
import type { Hash } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { callsOf, contentOfBody } from "../tape/block.ts"
import { handleOf } from "../processor/handles.ts"
import { openMachine } from "../machine.ts"

/**
 * THE CONSOLE — the operator's terminal over one machine: the same
 * composition the endpoint serves (machine.ts), with
 * stdin for the world's words and stderr for the tape — every record that
 * commits prints as one line, so what the operator watches IS the log —
 * while the model's words stream to stdout as they form.
 *
 *   tsx scripts/console.ts [--dir DIR] [--model NAME] [--budget N] [--system TEXT|@FILE]
 *
 *   BERRY_DIR, BERRY_MODEL, BERRY_BUDGET, BERRY_SYSTEM, SERPER_API_KEY — as main.ts reads them
 */

loadDotEnv(join(import.meta.dirname, "..", "..", ".env"))
const args = process.argv.slice(2)
const dir = flagOf(args, "--dir") ?? process.env["BERRY_DIR"] ?? join(import.meta.dirname, "..", ".berry")
const modelName = flagOf(args, "--model") ?? process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const budget = Number(flagOf(args, "--budget") ?? process.env["BERRY_BUDGET"] ?? 32)
const systemArg = flagOf(args, "--system") ?? process.env["BERRY_SYSTEM"]
const system = systemArg === undefined ? undefined : systemArg.startsWith("@") ? readFileSync(systemArg.slice(1), "utf8") : systemArg

const dim = (text: string): string => (process.stderr.isTTY ? `\x1b[2m${text}\x1b[0m` : text)
const note = (text: string): void => void process.stderr.write(`${dim(text)}\n`)

// the model's words stream to stdout as they form; the record follows on the tape
let spoke = false
const machine = openMachine({
  dir,
  modelName,
  budget,
  httpMs: Number(process.env["BERRY_HTTP_MS"] ?? 30_000),
  inlineLimit: Number(process.env["BERRY_INLINE_LIMIT"] ?? 65536),
  env: process.env,
  listener: (event) => {
    if (event.kind === "delta") {
      process.stdout.write(event.text)
      spoke = true
    } else if ((event.kind === "done" || event.kind === "abort") && spoke) {
      process.stdout.write("\n")
      spoke = false
    }
  },
  onFault: (error) => note(`fault: ${error instanceof Error ? error.message : String(error)}`),
  ...(system === undefined ? {} : { system }),
})
for (const held of machine.missing) note(`tool ${held.tool} not declared: ${held.hint}`)
const { tape, processor, port } = machine

/** One line per committed record — the console's view of the tape. */
const lineOf = (block: Block): string => {
  const body = block.body
  const handle = handleOf(block.id)
  if (body.kind === "output") {
    const calls = callsOf(body.completion)
    if (calls.length > 0) return `${handle} output → ${calls.map((call) => `${call.tool} ${JSON.stringify(call.args)}`).join(" | ")}`
    return `${handle} output ${body.completion.stop}`
  }
  if (body.kind === "bytes") return `${handle} bytes ${body.mediaType} ${body.size}b`
  const text = contentOfBody(body)
    .map((part) => (part.kind === "text" ? part.text : part.kind === "json" ? JSON.stringify(part.value) : handleOf(part.block)))
    .join(" ")
    .replace(/\s+/g, " ")
  return `${handle} ${body.kind}${text === "" ? "" : ` ${text.length > 160 ? `${text.slice(0, 160)}…` : text}`}`
}
tape.watch((hash: Hash) => {
  const block = tape.read(hash)
  if (block !== undefined) note(`  ${lineOf(block)}`)
})
note(`machine ${handleOf(port.registers.tag)} at ${handleOf(port.registers.head)} — ${modelName}, ${dir}`)
note(`tools: ${processor.deps.tools.map((tool) => tool.name).join(", ")}`)

const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "> " })
let closing = false // stdin ended: leave once the words in flight settle (a piped line is one whole turn)
rl.on("line", (line) => {
  const text = line.trim()
  if (text === "") return rl.prompt()
  port.deliver([{ kind: "text", text }])
  void port.whenIdle().then(() => {
    if (closing) process.exit(0)
    rl.prompt()
  })
})
rl.on("close", () => {
  closing = true
  void port.whenIdle().then(() => process.exit(0))
})
rl.prompt()
