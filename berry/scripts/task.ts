import { readFileSync } from "node:fs"
import { join } from "node:path"
import { loadDotEnv } from "../infra/env.ts"
import { logOf } from "../infra/log.ts"
import { addressOf } from "../processor/address.ts"
import { contentOfBody } from "../tape/block.ts"
import { bundleFileOf, openMachine, optionsOfEnv } from "../machine.ts"

const log = logOf("task")

/**
 * ONE TASK, ONE RUN — the bench harness's door: the instruction in, the
 * machine runs to idle, the final words out, the tape left standing for
 * the record (every step replayable). No endpoint, no glass: the same
 * composition main.ts makes, driven once.
 *
 *   BERRY_SHELL=1 BERRY_IMAGE=<bundle> BERRY_DIR=<dir> npx tsx scripts/task.ts "<instruction>"
 *   npx tsx scripts/task.ts --file instruction.md
 *
 * Exit code 0 when the run halted (whatever the words); 2 when the budget
 * or a fault cut it. The summary (steps, the final record) is printed
 * last as one JSON line for the adapter to read.
 */
loadDotEnv(join(import.meta.dirname, "..", "..", ".env"))

const argv = process.argv.slice(2)
const instruction = argv[0] === "--file" ? readFileSync(argv[1] as string, "utf8") : argv.join(" ")
if (instruction.trim() === "") {
  console.error('usage: scripts/task.ts "<instruction>" | --file <path>')
  process.exit(64)
}

const { imagePath, ...options } = optionsOfEnv(process.env, join(import.meta.dirname, ".."))
let faulted: string | undefined
const machine = await openMachine({
  ...options,
  ...(imagePath === undefined ? {} : { image: bundleFileOf(imagePath) }),
  onFault: (error) => {
    faulted = String(error).slice(0, 300)
    log.fault("run_failed", { hint: faulted })
  },
})
for (const held of machine.missing) log.warn("tool_not_configured", held)
const { tape, processor, port } = machine
console.error(`machine ${addressOf(port.registers.tag)} (${port.boot}) — tools ${processor.deps.tools.map((tool) => tool.name).join(", ")}`)

const started = Date.now()
port.deliver([{ kind: "text", text: instruction }])
await port.whenIdle()
const head = tape.read(port.registers.head)
const body = head?.body
const words = body?.kind === "output" ? body.completion.content.map((part) => (part.kind === "text" ? part.text : "")).join("") : body === undefined ? "" : contentOfBody(body).map((part) => (part.kind === "text" ? part.text : "")).join("")
const stop = body?.kind === "output" ? body.completion.stop : body?.kind
const steps = processor.replay(port.registers.head).length
console.log(words)
console.log(JSON.stringify({ berry: { head: port.registers.head, stop, steps, ms: Date.now() - started, dir: options.dir, ...(faulted === undefined ? {} : { fault: faulted }) } }))
process.exit(stop === "halt" && faulted === undefined ? 0 : 2)
