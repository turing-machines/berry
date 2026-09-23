import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Composition } from "../composition/runtime.ts"
import { Notices } from "../server/notices.ts"
import { Address } from "../memory/address.ts"
import type { Classifier } from "../model.ts"
import { routineOf } from "../composition/execution.ts"

const catalog = ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}
  jev: {provider: router, wire: typesafe/jev-1.13, class: classifier, context: 32000, modalities: {input: [text], output: []}, price: {input: 0.042, output: 0}}
`)

test("attention is the machine's own classification, once per reply the person has not seen: launched off the main line, its ending data and never words, its answers the notice's loudness", async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-attention-"))
  const asked: Array<Record<string, unknown>> = []
  const decision: Classifier = { classify: async (state, questions) => {
    if ("review" in questions) return { answers: { review: { type: "noul", noul: 0.1 } } }
    asked.push(state as Record<string, unknown>)
    // The fake judges the reply's own words, as the glimpse of the recent exchange mentions the backup too.
    const words = String((state as { input?: { reply?: unknown } }).input?.reply ?? "")
    return { answers: { urgency: { type: "score", score: words.includes("backup") ? 2.8 : 0.3, probabilities: words.includes("backup") ? { "2": 0.2, "3": 0.8 } : { "0": 0.7, "1": 0.3 }, confidence: 0.9 }, interrupt: { type: "noul", noul: words.includes("backup") ? 0.9 : 0.1 } }, usage: { input: 300, output: 40, model: "typesafe/jev-1.13" } }
  } }
  const scripted = new ScriptedModel([ScriptedModel.say("The nightly backup has been failing since Monday."), ScriptedModel.say("Noted, metric units from now on.")])
  const composition = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_COMPUTER_UNSAFE: "1", BERRY_MODEL: "chat", OPENROUTER_API_KEY: "fixture", SERPER_API_KEY: "", LOG: "off" },
    catalog, models: { create: () => scripted, classify: () => decision } })
  await composition.ready
  try {
    assert.ok(composition.attention.offered, "the seed links attention from main and the catalog binds a classifier row")
    assert.ok(!composition.world.compile().tools.some(tool => tool.name === "attention"), "never on the model's surface")
    const seen = composition.world.head
    await composition.world.input([{ kind: "text", text: "Check that the backups are healthy." }])
    const notices = new Notices(composition.world)
    const attended = await notices.page(composition.world.head, seen, true, composition.attention)
    assert.equal(attended.notices.length, 1)
    assert.equal(attended.notices[0]!.interrupt, undefined, "a person who is looking is not classified for")
    assert.equal(asked.length, 0)
    const away = await notices.page(composition.world.head, seen, false, composition.attention)
    assert.equal(away.notices.length, 1)
    assert.equal(away.notices[0]!.urgency, 2.8)
    assert.equal(away.notices[0]!.interrupt, 0.9, "the reply about the failing backup interrupts")
    assert.equal(asked.length, 1, "asked once")
    const state = asked[0]! as { context: string; input: { id: string; reply: string; kind: string; recent: unknown[] } }
    assert.equal(state.input.id, away.notices[0]!.id)
    assert.match(state.input.reply, /backup/)
    assert.equal(state.input.kind, "reply")
    assert.match(state.context, /offered for attention/)
    const again = await notices.page(composition.world.head, seen, false, composition.attention)
    assert.equal(again.notices[0]!.interrupt, 0.9)
    assert.equal(asked.length, 1, "the record holds the classification: a second page, a second client, never asks twice")
    const sessions = composition.world.sessions({ ended: true })
    const spelled = sessions.map(session => `${session.sessid.toString().slice(0, 8)}:${session.status}`).join(", ")
    assert.equal(sessions.slice(1).filter(session => session.status === "terminal" && routineOf({ get: address => composition.world.read(address) }, session.sessid)?.name === "attention").length, 1, `one attention classification session ended: ${spelled}`)
    const window = JSON.stringify(composition.world.compile().messages)
    assert.ok(!/runtime:return/.test(window), "an internal classification does not deliver its result to the conversation")
    assert.ok(!/attention sha256/.test(window), "not a session the model addresses")
    // The classification's identity is the reply's: another reply, another classification.
    await composition.world.input([{ kind: "text", text: "Prefer metric units from now on." }])
    const later = await notices.page(composition.world.head, Address.parse(away.notices[0]!.id), false, composition.attention)
    assert.equal(later.notices.length, 1)
    assert.equal(later.notices[0]!.interrupt, 0.1, "an acknowledgement stays quiet")
    assert.equal(asked.length, 2)
  } finally { await composition.shutdown(); rmSync(directory, { recursive: true, force: true }) }
})

test("without a classifier row the attention program is withheld and a page carries no loudness", async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-attention-"))
  const bare = ModelCatalog.fromText(`providers:\n  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}\nmodels:\n  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}\n`)
  const composition = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_COMPUTER_UNSAFE: "1", BERRY_MODEL: "chat", OPENROUTER_API_KEY: "fixture", SERPER_API_KEY: "", LOG: "off" },
    catalog: bare, models: { create: () => new ScriptedModel([ScriptedModel.say("hello")]) } })
  await composition.ready
  try {
    assert.ok(!composition.attention.offered)
    const seen = composition.world.head
    await composition.world.input([{ kind: "text", text: "hi" }])
    const page = await new Notices(composition.world).page(composition.world.head, seen, false, composition.attention)
    assert.equal(page.notices.length, 1)
    assert.equal(page.notices[0]!.interrupt, undefined)
  } finally { await composition.shutdown(); rmSync(directory, { recursive: true, force: true }) }
})
