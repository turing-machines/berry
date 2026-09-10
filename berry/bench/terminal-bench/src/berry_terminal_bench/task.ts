/**
 * One Terminal-Bench attempt on the language machine.
 *
 * The task instruction is the machine's startup argument, so the task stands in
 * the frame's system text for the whole run and never leaves the window with a
 * compaction; the machine runs until its head is terminal or the run faults
 * (step budget, provider failure). The second look:
 * a return that arrives with wall clock to spare is answered once, as an operator
 * would answer "let me write the file:" with "go on": the runner delivers one more
 * input naming the remaining time and asking for the acceptance's own proof; the
 * next return is final. The last stdout line is a {"berry": ...} summary the
 * Harbor adapter records as trial metadata. The process always exits 0: the
 * verifier judges what stands in /app.
 *
 *   BERRY_DIR=/logs/agent/berry/.berry BERRY_WORKSPACE=/app BERRY_MODEL=minimax-m3 \
 *   BERRY_COMPUTER_UNSAFE=1 node scripts/task.ts --file instruction.md
 */
import { readFileSync, statSync, readdirSync } from "node:fs"
import { resolve, basename, dirname, join } from "node:path"
import { Composition } from "../composition/runtime.ts"

const at = process.argv.indexOf("--file")
const file = at === -1 ? undefined : process.argv[at + 1]
if (file === undefined) throw new Error("usage: node scripts/task.ts --file <instruction.md>")
const text = readFileSync(resolve(file), "utf8")

/** Below this much remaining wall clock a second look could not finish; the first return stands. */
const SECOND_LOOK_FLOOR_MS = 90_000
/** The standing proof: the look asks for the acceptance observation that already stands in the record, and for a new
 * one only when none stands; a proof is never a reset of the deliverable. */
/** The paths the task names, as they stand on the computer at the look: a fact the look states, not a question it
 * asks (the look of 2026-09-09 asked the model to grade itself: 14 of 14 answered that every condition held). */
const namedPaths = (instruction: string): string => {
  // A segment never ends in a dot or a dash: the prose's full stop after a path is the sentence's, not the name's
  // (query-optimize 2026-09-10: "/app/oewn.sqlite." stat'd as a literal, three standing files reported as not
  // standing), and a template's "/app/pmars-<version>/" names no path. A deliverable the task names without a root
  // (vm.js, image.c, input.tex, examples/cifar10/...) is resolved in the working directory and stated when it stands;
  // a bare name that does not stand says nothing, since prose holds such tokens (circuit-fibsqrt, path-tracing,
  // overfull-hbox 2026-09-10: every deliverable relative, none stated, the model stat'd them itself).
  const absolute = [...new Set(instruction.match(/(?<![\w.])\/(?:app|tmp|root|home|usr|etc|var|opt|data|logs)(?:\/[\w@+]+(?:[-.][\w@+]+)*)+(?![\w<-])/g) ?? [])]
  // A template names its prefix's siblings: for "/app/pmars-<version>/" the entries under /app that begin with
  // "pmars-" are what the task points at, and each is stated as it stands (build-pmars 2026-09-10: the one
  // directory the verifier inspects stood in front of the model as nothing).
  const templated = [...new Set((instruction.match(/(?<![\w.])\/(?:app|tmp|root|home|usr|etc|var|opt|data|logs)(?:\/[\w@+.-]+)*\/[\w@+.-]*(?=<)/g) ?? []))].flatMap((prefix) => {
    try { return readdirSync(dirname(prefix)).filter((entry) => entry.startsWith(basename(prefix))).map((entry) => join(dirname(prefix), entry)) } catch { return [] }
  })
  const relative = [...new Set(instruction.match(/(?<![\w/.@-])(?:[\w@+-]+\/)*[\w@+-]+\.[a-z][\w]{0,7}(?![\w/])/g) ?? [])].filter((name) => !absolute.some((path) => path.endsWith(`/${name}`)))
  // A relative name resolves against the computer's workspace, never the machine's own process directory
  // (build-cython-ext 2026-09-10: "README.md stands (40876 bytes), relative to /root/berry", the harness's own readme).
  const workspace = resolve(process.env["BERRY_WORKSPACE"] ?? process.cwd())
  const stat = (path: string): string | undefined => { try { const held = statSync(path); return `${path} stands (${held.isDirectory() ? "a directory" : `${held.size} bytes`})` } catch { return undefined } }
  const stood = [
    ...absolute.slice(0, 12).map((path) => stat(path) ?? `${path} does not stand`),
    ...templated.slice(0, 12).map((path) => stat(path)).filter((line): line is string => line !== undefined),
    ...relative.slice(0, 12).map((name) => { const seen = stat(join(workspace, name)); return seen === undefined ? undefined : `${seen}, ${name} relative to ${workspace}` }).filter((line): line is string => line !== undefined),
  ]
  if (stood.length === 0) return ""
  return ` The paths the task names, as they stand on the computer now: ${stood.join("; ")}.`
}
const secondLook = (seconds: number, instruction: string): string =>
  `The run has not ended: ${seconds} seconds of the wall-clock budget remain, and no one has judged the result yet.${namedPaths(instruction)} First list the conditions the task states, one line each, so the derivation stands in the record; then for every condition, point at the receipt visible in this window that already shows it holding on the destination, by its sha256 reference as it stands here; a receipt that left the window with a compaction is not visible, so for such a condition, and for a condition no receipt shows, make that one observation now. A condition that rests on nothing but your own reading of a picture or your own arithmetic is not shown: a tool that computes it shows it. Never delete, reset or rebuild the deliverable to observe it again. If a condition does not hold and a road to it stands, continue the work; if you judge it beyond reach, say so, name what stands, and end the turn. When every condition holds, end the turn: that ends the run.`

const composition = new Composition(process.env, text)
const started = Date.now()
const startedMonotonic = performance.now()
const deadlineMs = Number(process.env["BERRY_DEADLINE_S"] ?? 0) * 1000
const summary: Record<string, unknown> = { model: composition.modelName, origin: composition.world.head.toString(), contextBytes: Number(process.env["BERRY_CONTEXT_BYTES"] ?? 256 * 1024) }
try {
  const result = await composition.world.resume()
  summary.steps = result.steps
  summary.outcome = "returned"
  // One clock: the machine paces on the monotonic clock, and so does the look (round i: the wall clock ran 3 to 5 %
  // slow against it, and a look opened at "147 s remaining" with 25 s on the machine's clock).
  const remaining = deadlineMs > 0 ? deadlineMs - (performance.now() - startedMonotonic) : 0
  if (remaining > SECOND_LOOK_FLOOR_MS) {
    const look = await composition.world.input([{ kind: "text", text: secondLook(Math.round(remaining / 1000), text) }])
    summary.steps = result.steps + look.steps
    summary.secondLook = { remainingMs: remaining, steps: look.steps }
  }
} catch (error) {
  summary.outcome = "fault"
  summary.fault = error instanceof Error ? error.message : String(error)
} finally {
  summary.elapsedMs = Date.now() - started
  // Both clocks at the return, so a replay reconstructs the slew between the wall clock and the timer's clock
  // (WSL2 2026-09-09: 8 percent).
  summary.monotonicMs = Math.round(performance.now() - startedMonotonic)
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
