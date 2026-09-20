/** The grading aid: the bench's own judge program read over one attempt's judge.json, its answer kept as
 * assessment.json. A proposal for a human reviewer, never the score of record; it runs outside the machine under test. */
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { Json } from "../../utils/json.ts"
import { runProgram } from "./program.ts"

const directory = resolve(process.argv[2]!)
const model = process.env["BENCH_JUDGE_MODEL"] ?? "minimax-m3"
const argument = JSON.parse(readFileSync(join(directory, "judge.json"), "utf8")) as Json
const run = await runProgram("judge", argument, { model, environment: process.env, timeoutMs: 360_000, maxOutput: 8192 })
writeFileSync(join(directory, "assessment.json"), JSON.stringify({ judge: { model, generations: run.generations, ms: run.ms, program: "programs/judge.md" }, ...(run.value as Record<string, Json>) }, null, 2) + "\n")
process.exit(0)
