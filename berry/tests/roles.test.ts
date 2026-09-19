import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Composition } from "../composition/runtime.ts"
import type { Classifier } from "../model.ts"

const catalog = (rows: string, roles = "") => ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}
${rows}${roles}`)
const classifierRow = `  jev: {provider: router, wire: typesafe/jev-1.13, class: classifier, context: 32000, modalities: {input: [text], output: []}, price: {input: 0.042, output: 0}}\n`

const boot = async (held: ModelCatalog, environment: Record<string, string> = {}, classify?: () => Classifier) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-roles-"))
  const composition = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_COMPUTER_UNSAFE: "1", BERRY_MODEL: "chat", OPENROUTER_API_KEY: "fixture", SERPER_API_KEY: "", LOG: "off", ...environment },
    catalog: held, models: { create: () => new ScriptedModel([]), ...(classify === undefined ? {} : { classify }) } })
  await composition.ready
  return { composition, close: async () => { await composition.shutdown(); rmSync(directory, { recursive: true, force: true }) } }
}

test("a program's role binds at boot: the class's own row by default, and a program whose class has no row is withheld from the surface, not refused", async () => {
  const withoutClassifiers = await boot(catalog(""))
  try {
    const tools = withoutClassifiers.composition.world.compile().tools.map(tool => tool.name)
    assert.ok(tools.includes("language"), "the chat's programs stand")
    assert.ok(!tools.includes("compact-summary") && !tools.includes("compact-fold") && !tools.includes("attention") && !tools.includes("speaking"), "the compactors, attention and the speaking classifier are the machine's own, never on the model's surface")
    assert.equal(withoutClassifiers.composition.world.compile().tools.length, withoutClassifiers.composition.world.compile().tools.length)
  } finally { await withoutClassifiers.close() }
  const asked: string[] = []
  const classify = (): Classifier => ({ classify: async () => { asked.push("asked"); return { answers: {} } } })
  const withClassifiers = await boot(catalog(classifierRow), {}, classify)
  try {
    const tools = withClassifiers.composition.world.compile().tools.map(tool => tool.name)
    assert.ok(!tools.includes("compact-fold"), "bound or not, fold is never on the model's surface")
  } finally { await withClassifiers.close() }
  const composedWithoutClassify = await boot(catalog(classifierRow))
  try {
    assert.ok(!composedWithoutClassify.composition.world.compile().tools.map(tool => tool.name).includes("compact-fold"))
  } finally { await composedWithoutClassify.close() }
})

test("the roles name rows explicitly and the environment overrides them for a run; a row of another class is a fault at boot", async () => {
  const two = `${classifierRow}  jev2: {provider: router, wire: typesafe/jev-1.12, class: classifier, context: 32000, modalities: {input: [text], output: []}}\n`
  const classify = (): Classifier => ({ classify: async () => ({ answers: {} }) })
  const unnamed = await boot(catalog(two), {}, classify)
  try { assert.ok(!unnamed.composition.world.compile().tools.map(tool => tool.name).includes("compact-fold")) } finally { await unnamed.close() }
  const named = await boot(catalog(two, "roles:\n  classifier: jev2\n"), {}, classify)
  try { assert.ok(!named.composition.world.compile().tools.map(tool => tool.name).includes("compact-fold")) } finally { await named.close() }
  const overridden = await boot(catalog(two), { BERRY_MODEL_CLASSIFIER: "jev" }, classify)
  try { assert.ok(!overridden.composition.world.compile().tools.map(tool => tool.name).includes("compact-fold"), "BERRY_MODEL_<ROLE> binds for the run; the surface still shows no compactor") } finally { await overridden.close() }
  await assert.rejects(boot(catalog(two), { BERRY_MODEL_CLASSIFIER: "chat" }, classify), /binds chat, a generation row, to a program of the classifier class/)
})

test("the completion check stands where the seed has the program and a classifier row binds it, and BERRY_COMPLETION=off leaves it out of a run", async () => {
  const classify = (): Classifier => ({ classify: async () => ({ answers: {} }) })
  for (const [name, held, environment, offered] of [
    ["a classifier row", catalog(classifierRow), {}, true],
    ["switched off for a comparison run", catalog(classifierRow), { BERRY_COMPLETION: "off" }, false],
    ["no classifier row", catalog(""), {}, false],
  ] as const) {
    const booted = await boot(held, environment, classify)
    try {
      assert.equal(booted.composition.completion.offered, offered, name)
      assert.ok(!booted.composition.world.compile().tools.some(tool => tool.name === "completion"), `${name}: the check is the machine's own, never on the model's surface`)
    } finally { await booted.close() }
  }
})
