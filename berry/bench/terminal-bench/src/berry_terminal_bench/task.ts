/**
 * One Terminal-Bench attempt on the language machine.
 *
 * The task instruction is the operator's input; the machine runs until its head
 * is terminal or the run faults (step budget, provider failure). The last stdout
 * line is a {"berry": ...} summary the Harbor adapter records as trial metadata.
 * The process always exits 0: the verifier judges what stands in /app.
 *
 *   BERRY_DIR=/logs/agent/berry/.berry BERRY_WORKSPACE=/app BERRY_MODEL=minimax-m3 \
 *   BERRY_COMPUTER_UNSAFE=1 node scripts/task.ts --file instruction.md
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Composition } from "../composition/runtime.ts"

const at = process.argv.indexOf("--file")
const file = at === -1 ? undefined : process.argv[at + 1]
if (file === undefined) throw new Error("usage: node scripts/task.ts --file <instruction.md>")
const text = readFileSync(resolve(file), "utf8")

const composition = new Composition(process.env)
const started = Date.now()
const summary: Record<string, unknown> = { model: composition.modelName, origin: composition.world.head.toString() }
try {
  const result = await composition.world.input([{ kind: "text", text }])
  summary.steps = result.steps
  summary.outcome = "returned"
} catch (error) {
  summary.outcome = "fault"
  summary.fault = error instanceof Error ? error.message : String(error)
} finally {
  summary.elapsedMs = Date.now() - started
  try {
    summary.head = composition.world.head.toString()
    summary.status = composition.world.status
    const last = [...composition.world.compile().messages].reverse().find((message) => message.role === "assistant")
    const answer = last?.content.filter((part) => part.kind === "text").map((part) => part.text).join("\n") ?? ""
    summary.answer = answer.slice(0, 4000)
    process.stdout.write(`${answer}\n`)
  } catch (error) {
    summary.inspection = error instanceof Error ? error.message : String(error)
  }
  process.stdout.write(`${JSON.stringify({ berry: summary })}\n`)
  await composition.shutdown()
  process.exit(0)
}
