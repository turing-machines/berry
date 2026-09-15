/** One benchmark attempt: startup argument, one optional continuation, then a public projection.
 * The runner supplies time and task policy; artifact observations belong to the Computer tools.
 * Harbor judges the delivered workspace, including attempts whose machine faults. */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Composition } from "../composition/runtime.ts"

const at = process.argv.indexOf("--file")
const file = at === -1 ? undefined : process.argv[at + 1]
if (file === undefined) throw new Error("usage: node scripts/task.ts --file <instruction.md>")
const text = readFileSync(resolve(file), "utf8")
const SECOND_LOOK_FLOOR_MS = 90_000
const composition = new Composition({ environment: process.env, argument: text })
const started = Date.now()
const startedMonotonic = performance.now()
const elapsed = () => Math.round(performance.now() - startedMonotonic)
const deadlineMs = Number(process.env["BERRY_DEADLINE_S"] ?? 0) * 1000
const summary: Record<string, unknown> = { model: composition.modelName }
try {
  // The origin is committed asynchronously; the head stands only once ready resolves.
  await composition.ready
  summary.origin = composition.world.head.toString()
  const result = await composition.world.resume()
  summary.steps = result.steps
  summary.firstReturn = { head: composition.world.head.toString(), status: composition.world.status, steps: result.steps, elapsedMs: elapsed() }
  const remaining = deadlineMs > 0 ? deadlineMs - elapsed() : 0
  if (composition.world.status === "terminal" && remaining > SECOND_LOOK_FLOOR_MS) {
    const phase: Record<string, unknown> = { remainingMs: remaining, startedMs: elapsed() }
    summary.secondLook = phase
    try {
      const look = await composition.world.input([{ kind: "text", text: `${Math.round(remaining / 1000)} seconds remain. No external verdict is available. Apply the terminal-work completion check to the original request and current deliverable. Seek a counterexample to the least supported condition; reuse valid observations. Fix any demonstrated failure, then return a concise account of verified and unresolved conditions.` }])
      summary.steps = result.steps + look.steps
      phase.steps = look.steps
    } finally {
      phase.elapsedMs = elapsed() - Number(phase.startedMs)
      phase.head = composition.world.head.toString()
      phase.status = composition.world.status
    }
  }
} catch (error) {
  summary.outcome = "fault"
  summary.fault = error instanceof Error ? error.message : String(error)
} finally {
  summary.elapsedMs = Date.now() - started
  summary.monotonicMs = elapsed()
  try {
    summary.head = composition.world.head.toString()
    summary.status = composition.world.status
    if (summary.outcome !== "fault") summary.outcome = composition.world.status === "terminal" ? "returned" : "exhausted"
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
