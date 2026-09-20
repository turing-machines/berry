import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { parseSourceBlock, type ContextDescriptorSource } from "../compiler/source-format.ts"
import { Environment } from "../utils/env.ts"
import { errorMessage } from "../utils/errors.cjs"
import { isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { validateSchema } from "../utils/schema.ts"
import { catalogFile } from "./eval-catalog.ts"
import type { ClassifierAnswers } from "../model.ts"

/** The classifiers eval: every program of the classifier class in the seed is asked its own questions over the
 * example states of its fixture (tests/fixtures/classifiers/<name>.json), on the row the catalog binds to its role,
 * and each answer is judged by the bounds the fixture states: a noul or a score within min and max, a choice named,
 * and at least as probable as its min where the machine acts on a threshold.
 * The fixtures are invented multilingual examples, never a person's own words. The seed is the prompt; this proves it.
 *
 *   npm run eval:classifiers                 every program with a fixture, one run each
 *   npm run eval:classifiers -- routing --runs 3
 *   npm run eval:classifiers -- completion --only "refinement|heard"   the cases whose name matches
 *   npm run eval:classifiers -- completion --from 16                   the cases from the sixteenth on
 */

export type Expectation = Readonly<{ min?: number; max?: number; choice?: string }>
export type Case = Readonly<{ name: string; state: Json; expect: Readonly<Record<string, Expectation>> }>
export type Fixture = Readonly<{ program: string; cases: readonly Case[] }>

export const FIXTURES = fileURLToPath(new URL("../tests/fixtures/classifiers", import.meta.url))
export const SEED = fileURLToPath(new URL("../seed", import.meta.url))

/** The classifier programs of the seed, by name, from the source files at the seed's root. */
export const classifierPrograms = (seed: string = SEED): ReadonlyMap<string, ContextDescriptorSource> => {
  const programs = new Map<string, ContextDescriptorSource>()
  for (const file of readdirSync(seed)) {
    if (!file.endsWith(".md")) continue
    for (const definition of parseSourceBlock(readFileSync(join(seed, file), "utf8"), file)) if (definition.model?.class === "classifier") programs.set(definition.name, definition)
  }
  return programs
}

export const readFixture = (name: string, directory: string = FIXTURES): Fixture => {
  const path = join(directory, `${name}.json`)
  if (!existsSync(path)) throw new Error(`no fixture for ${name}: ${path}`)
  const value: unknown = parseJson(readFileSync(path, "utf8"), { repair: false })
  if (!isJsonObject(value) || value["program"] !== name || !Array.isArray(value["cases"])) throw new Error(`${path}: a fixture names its program and lists cases`)
  return value as unknown as Fixture
}

/** A fixture is checked against its program before any model is asked: every state fits the program's parameters,
 * every expectation names a question the program asks, with bounds a noul, a score or a choice can meet. */
export const checkFixture = (program: ContextDescriptorSource, fixture: Fixture): void => {
  for (const held of fixture.cases) {
    validateSchema(held.state, program.parameters as Json, `${fixture.program}: ${held.name}: state`)
    for (const [question, expectation] of Object.entries(held.expect)) {
      const asked = program.questions?.[question]
      if (asked === undefined) throw new Error(`${fixture.program}: ${held.name}: expects ${question}, which the program does not ask`)
      if (asked.type === "choice" ? expectation.choice === undefined || !(expectation.choice in asked.criteria) : expectation.min === undefined && expectation.max === undefined) throw new Error(`${fixture.program}: ${held.name}: ${question} expects ${asked.type === "choice" ? "a choice among the options" : "a min or a max"}`)
    }
  }
}

/** Why an answer misses its expectation, or nothing. */
export const judge = (answers: ClassifierAnswers, expect: Case["expect"]): string | undefined => {
  for (const [question, expectation] of Object.entries(expect)) {
    const answer = answers[question]
    if (answer === undefined) return `${question}: no answer`
    if (answer.type === "choice") {
      if (expectation.choice !== undefined && answer.choice !== expectation.choice) return `${question}: chose ${answer.choice}, expected ${expectation.choice}`
      // A choice the machine acts on above a threshold is proved at that threshold: the right option chosen weakly
      // is the wrong effect (the routing takes a task's slot at 0.7 and starts a task of its own below it).
      const share = expectation.choice === undefined ? undefined : answer.probabilities[expectation.choice] ?? 0
      if (expectation.min !== undefined && share !== undefined && share < expectation.min) return `${question}: chose ${answer.choice} at ${share.toFixed(2)}, below ${expectation.min}`
      continue
    }
    const value = answer.type === "noul" ? answer.noul : answer.score
    if (expectation.min !== undefined && value < expectation.min) return `${question}: ${value} below ${expectation.min}`
    if (expectation.max !== undefined && value > expectation.max) return `${question}: ${value} above ${expectation.max}`
  }
  return undefined
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const environment = new Environment(process.env)
  environment.load(new URL("../../.env", import.meta.url).pathname)
  const argv = process.argv.slice(2)
  const runsAt = argv.indexOf("--runs")
  const runs = runsAt < 0 ? 1 : Number(argv.splice(runsAt, 2)[1])
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("--runs must be 1 through 10")
  // A grown fixture is asked in part while a wording is worked on: by a pattern over the cases' names, or from a case on.
  const onlyAt = argv.indexOf("--only")
  const only = onlyAt < 0 ? undefined : new RegExp(argv.splice(onlyAt, 2)[1] ?? "", "i")
  const fromAt = argv.indexOf("--from")
  const from = fromAt < 0 ? 1 : Number(argv.splice(fromAt, 2)[1])
  if (!Number.isSafeInteger(from) || from < 1) throw new Error("--from names a case by its place, from 1")
  const programs = classifierPrograms()
  const names = argv.length === 0 ? [...programs.keys()].filter(name => existsSync(join(FIXTURES, `${name}.json`))) : argv
  const catalog = ModelCatalog.fromFile(catalogFile(environment.snapshot()))
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: environment.snapshot() }), maxAttempts: 3, timeoutMs: 60_000, maxRequestBytes: 4 * 1024 * 1024, fetch: globalThis.fetch })
  let failed = 0
  for (const name of names) {
    const program = programs.get(name)
    if (program === undefined) throw new Error(`${name} is no classifier program of the seed; known: ${[...programs.keys()].join(", ")}`)
    const fixture = readFixture(name)
    checkFixture(program, fixture)
    const role = program.model?.role ?? "classifier"
    const variable = `BERRY_MODEL_${role.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`
    const row = environment.get(variable) ?? catalog.role(role) ?? catalog.classRow("classifier")
    if (row === undefined) throw new Error(`${name}: no classifier row is bound to the role ${role}`)
    const decision = factory.classify(row)
    const cases = fixture.cases.slice(from - 1).filter(held => only === undefined || only.test(held.name))
    console.log(`\n${name} on ${row}: ${cases.length}${cases.length === fixture.cases.length ? "" : ` of ${fixture.cases.length}`} cases × ${runs}`)
    for (const held of cases) for (let run = 1; run <= runs; run += 1) {
      const started = performance.now()
      let why: string | undefined
      let spelled = ""
      try {
        const classified = await decision.classify({ context: program.body.trim(), input: held.state }, program.questions!)
        why = judge(classified.answers, held.expect)
        spelled = Object.entries(classified.answers).map(([question, answer]) => `${question}=${answer.type === "noul" ? answer.noul : answer.type === "score" ? answer.score : `${answer.choice} (${(answer.probabilities[answer.choice] ?? 0).toFixed(2)})`}`).join(" ")
      } catch (error) { why = `fault: ${errorMessage(error)}` }
      if (why !== undefined) failed += 1
      console.log(`  ${why === undefined ? "ok " : "MISS"} ${held.name}${runs > 1 ? ` #${run}` : ""}: ${spelled}${why === undefined ? "" : ` — ${why}`} (${Math.round(performance.now() - started)} ms)`)
    }
  }
  if (failed > 0) { console.log(`\n${failed} miss(es)`); process.exitCode = 1 } else console.log("\nall cases within bounds")
}
