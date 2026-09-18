import { stress } from "./sessions-scenario.ts"

// Many sessions, all different, at once: tasks from the chat, calls with tasks of their own, refinements while a
// task waits, continuations after a task ended; every ending must reach exactly the lines it belongs to, once, while
// the chat never generates unasked. Seeds replay exactly; a failure names the seed to replay.
const sizes: readonly (readonly [number, number])[] = [[4, 0], [8, 2], [16, 4], [32, 6]]
const seeds = [1, 2, 3, 4, 5]
let failed = 0
const rows: string[] = []
for (const [tasks, calls] of sizes) for (const seed of seeds) {
  const started = performance.now()
  const report = await stress(seed, tasks, calls)
  const ms = Math.round(performance.now() - started)
  rows.push(`${report.ok ? "ok  " : "FAIL"} seed=${seed} tasks=${tasks} calls=${calls} delivered=${report.delivered} continued=${report.continued} generations=${report.generations} main=${report.mainGenerations} ${ms}ms${report.ok ? "" : "  " + report.failures.join("; ")}`)
  if (!report.ok) failed++
}
console.log(rows.join("\n"))
console.log(failed === 0 ? `sessions: all ${rows.length} runs stable` : `sessions: ${failed} of ${rows.length} runs failed`)
process.exit(failed === 0 ? 0 : 1)
