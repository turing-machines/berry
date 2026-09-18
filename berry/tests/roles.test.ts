import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Composition } from "../composition/runtime.ts"
import type { Decision } from "../model.ts"

const catalog = (rows: string, roles = "") => ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}
${rows}${roles}`)
const decisionRow = `  jev: {provider: router, wire: typesafe/jev-1.13, class: decision, context: 32000, modalities: {input: [text], output: []}, price: {input: 0.042, output: 0}}\n`

const boot = async (held: ModelCatalog, environment: Record<string, string> = {}, decide?: () => Decision) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-roles-"))
  const composition = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_COMPUTER_UNSAFE: "1", BERRY_MODEL: "chat", OPENROUTER_API_KEY: "fixture", SERPER_API_KEY: "", LOG: "off", ...environment },
    catalog: held, models: { create: () => new ScriptedModel([]), ...(decide === undefined ? {} : { decide }) } })
  await composition.ready
  return { composition, close: async () => { await composition.shutdown(); rmSync(directory, { recursive: true, force: true }) } }
}

test("a program's role binds at boot: the class's own row by default, and a program whose class has no row is withheld from the surface, not refused", async () => {
  const withoutDecisions = await boot(catalog(""))
  try {
    const tools = withoutDecisions.composition.world.compile().tools.map(tool => tool.name)
    assert.ok(tools.includes("compact"), "the summary stands")
    assert.ok(!tools.includes("fold"), "the fold program decides, and no decision row is bound: withheld")
  } finally { await withoutDecisions.close() }
  const asked: string[] = []
  const decide = (): Decision => ({ decide: async () => { asked.push("asked"); return { answers: {} } } })
  const withDecisions = await boot(catalog(decisionRow), {}, decide)
  try {
    const tools = withDecisions.composition.world.compile().tools.map(tool => tool.name)
    assert.ok(tools.includes("fold"), "one decision row is its class's own default, and the fold program stands")
  } finally { await withDecisions.close() }
  const composedWithoutDecide = await boot(catalog(decisionRow))
  try {
    assert.ok(!composedWithoutDecide.composition.world.compile().tools.map(tool => tool.name).includes("fold"), "a row without a port that decides binds nothing")
  } finally { await composedWithoutDecide.close() }
})

test("the roles name rows explicitly and the environment overrides them for a run; a row of another class is a fault at boot", async () => {
  const two = `${decisionRow}  jev2: {provider: router, wire: typesafe/jev-1.12, class: decision, context: 32000, modalities: {input: [text], output: []}}\n`
  const decide = (): Decision => ({ decide: async () => ({ answers: {} }) })
  const unnamed = await boot(catalog(two), {}, decide)
  try { assert.ok(!unnamed.composition.world.compile().tools.map(tool => tool.name).includes("fold"), "two decision rows and no name: no default, the fold is withheld") } finally { await unnamed.close() }
  const named = await boot(catalog(two, "roles:\n  decision: jev2\n"), {}, decide)
  try { assert.ok(named.composition.world.compile().tools.map(tool => tool.name).includes("fold")) } finally { await named.close() }
  const overridden = await boot(catalog(two), { BERRY_MODEL_DECISION: "jev" }, decide)
  try { assert.ok(overridden.composition.world.compile().tools.map(tool => tool.name).includes("fold"), "BERRY_MODEL_<ROLE> binds for the run") } finally { await overridden.close() }
  await assert.rejects(boot(catalog(two), { BERRY_MODEL_DECISION: "chat" }, decide), /binds chat, a generation row, to a program of the decision class/)
})
