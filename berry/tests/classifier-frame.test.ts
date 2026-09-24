import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { compileSeed } from "../composition/seed.ts"
import { importBundle } from "../memory/bundle.ts"
import { classifierFrame, type Classified, type Classifier, type ClassifierQuestions } from "../model.ts"
import { contextDescriptorData, readContextDescriptor, routinesOf } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { evalValue } from "../scripts/eval-value.ts"
import { jsonText } from "../utils/json.ts"

const triage = `---
model:
  class: classifier
name: triage
description: Decide how a support message is handled.
parameters:
  type: object
  additionalProperties: false
  properties:
    message: {type: string}
  required: [message]
questions:
  urgent:
    type: noul
    instructions: The customer needs a reply within the hour.
  team:
    type: choice
    instructions: Which team handles this?
    criteria: {billing: null, technical: product defects}
  mood:
    type: score
    instructions: How upset is the customer?
    criteria: [calm, annoyed, furious]
---
Support messages arrive from paying customers; a duplicate charge is a billing matter.
`

const answers: Classified["answers"] = {
  urgent: { type: "noul", noul: 0.93 },
  team: { type: "choice", choice: "billing", probabilities: { billing: 0.97, technical: 0.03 }, confidence: 0.95 },
  mood: { type: "score", score: 1.4, probabilities: { "0": 0.1, "1": 0.4, "2": 0.5 }, confidence: 0.4 },
}

test("a classifier routine declares its questions and can run independently; the classifier protocol has no tool calls", () => {
  const [source] = parseSourceBlock(triage, "triage.md")
  assert.deepEqual(Object.keys(source!.questions!), ["urgent", "team", "mood"])
  assert.equal(source!.questions!["team"]!.type, "choice")
  assert.deepEqual(source!.tools, [])
  assert.throws(() => parseSourceBlock(triage.replace("questions:", "tools: [load]\nquestions:"), "triage.md"), /the classifier class and tools exclude each other/)
  assert.equal(parseSourceBlock(triage.replace("questions:", "session: true\nquestions:"), "triage.md")[0]!.session, true)
  assert.throws(() => parseSourceBlock(triage.replace("type: noul", "type: guess"), "triage.md"), /noul, choice or score/)
  assert.throws(() => parseSourceBlock(triage.replace("  class: classifier\n", "  class: generation\n"), "triage.md"), /say model: classifier/, "the class is declared, never inferred from the questions")
  assert.throws(() => parseSourceBlock(triage.replace("  class: classifier\n", "  class: generation\n"), "triage.md"), /is of the classifier class/)
  assert.throws(() => parseSourceBlock(triage.replace("  class: classifier\n", "  class: classifier\n  effort: low\n"), "triage.md"), /effort: a parameter of generation/)
  // A routine names the modalities its row must read as a catalog row spells its own, and only a generation row reads media.
  assert.throws(() => parseSourceBlock(triage.replace("  class: classifier\n", "  class: classifier\n  modalities: {input: [text, image], output: [text]}\n"), "triage.md"), /modalities: a parameter of generation/)
  const look = "---\nmodel:\n  class: generation\n  modalities: {input: [image, text], output: [text]}\nname: look\ndescription: Look.\n---\nLook.\n"
  assert.deepEqual(parseSourceBlock(look, "look.md")[0]!.model, { class: "generation", role: "generation", modalities: { input: ["text", "image"], output: ["text"] } })
  assert.throws(() => parseSourceBlock(look.replace("[image, text]", "[image, smell]"), "look.md"), /model\.modalities: invalid input modalities, as a catalog row spells them/)
  assert.throws(() => parseSourceBlock(triage.replace("  class: classifier\n", "  class: classifier\n  role: bad role\n"), "triage.md"), /model\.role/)
  const bound = parseSourceBlock(triage.replace("  class: classifier\n", "  class: classifier\n  role: triage\n"), "triage.md")[0]!
  assert.deepEqual(bound.model, { class: "classifier", role: "triage" })
  assert.deepEqual(source!.model, { class: "classifier", role: "classifier" }, "the role is the class unless said otherwise")
  const memory = volatileMemory()
  const system = memory.append(new TextEncoder().encode(source!.body), [])
  const address = memory.append(contextDescriptorData(source!, 0), [system])
  const held = readContextDescriptor(memory, address)
  assert.deepEqual(held.questions, source!.questions, "the questions ride the descriptor Block and read back as the contract's data")
})

test("a decision frame's model asks the program's questions over the frame's argument with the program's words as context, and the answers are its one generation", async () => {
  const asked: Array<{ state: unknown; questions: ClassifierQuestions }> = []
  const decision: Classifier = { classify: async (state, questions) => { asked.push({ state, questions }); return { answers, usage: { input: 412, output: 85, model: "typesafe/jev-1.13" } } } }
  const [source] = parseSourceBlock(triage, "triage.md")
  const model = classifierFrame(decision, source!.questions!)
  const generation = await model.generate({ request: "r", system: source!.body, argument: { address: "a", text: JSON.stringify({ message: "Charged twice for order A-104." }), notice: "argument" }, messages: [], tools: [], addresses: [] })
  assert.deepEqual(asked[0], { state: { context: source!.body.trim(), input: { message: "Charged twice for order A-104." } }, questions: source!.questions })
  assert.deepEqual(generation, { items: [{ kind: "text", text: jsonText(answers) }], finishReason: "stop", usage: { input: 412, output: 85, model: "typesafe/jev-1.13" } }, "the answers as canonical JSON, the record's one spelling")
  const bare = await classifierFrame(decision, source!.questions!).generate({ request: "r", system: "  ", argument: { address: "a", text: "not json", notice: "argument" }, messages: [], tools: [], addresses: [] })
  assert.deepEqual(asked[1]!.state, "not json", "words that are not JSON are the state as they stand; no words, no context wrapper")
  assert.equal(bare.finishReason, "stop")
  const address = "abcd1234".repeat(8)
  await model.generate({ request: "r", system: "", argument: { address: "a", text: JSON.stringify({ evidence: `sha256:${address}` }), notice: "argument" }, messages: [], tools: [], addresses: [address] })
  assert.deepEqual(asked[2]!.state, { evidence: `sha256:${address.slice(0, 12)}` }, "classification uses the same unambiguous reference spelling as generation")
})

test("a caller invokes the program as any routine, the child frame decides in one generation and returns the answers as its result", async () => {
  const main = `---
model:
  class: generation
name: main
description: The root.
tools: [triage]
---
Route support messages by calling triage.
`
  const source = new Map([...parseSourceBlock(main, "main.md"), ...parseSourceBlock(triage, "triage.md")].map(definition => [definition.name, definition]))
  const memory = volatileMemory()
  const root = importBundle(memory, compileSeed(source, "main", new Map()))
  const shell = readContextDescriptor(memory, root)
  const routine = routinesOf(memory, shell).find(address => readContextDescriptor(memory, address).name === "triage")!
  const program = readContextDescriptor(memory, routine)
  assert.deepEqual(Object.keys(program.questions!).sort(), ["mood", "team", "urgent"], "the questions ride the record canonically")
  const decision: Classifier = { classify: async () => ({ answers, usage: { input: 412, output: 85, model: "typesafe/jev-1.13" } }) }
  const processor = new Processor(memory, { resultBytes: 8192 })
  let caller = processor.origin(root, appendValue(memory, {}))
  caller = processor.step(processor.state(caller), ScriptedModel.call("triage", { message: "Charged twice for order A-104." }))
  const child = processor.state(caller).children[0]!.head
  const compiled = processor.compile(child)
  assert.match(compiled.argument!.text, /Charged twice/)
  const generation = await classifierFrame(decision, program.questions!).generate(compiled)
  const returned = processor.step(processor.state(child), generation)
  const event = readEvent(memory, returned)
  assert.equal(event.kind, "return", "one generation, the answers, and the frame returns")
  assert.ok(event.kind === "return")
  assert.deepEqual(evalValue(memory, event.value), answers)
  assert.deepEqual(event.usage, { input: 412, output: 85, model: "typesafe/jev-1.13" }, "the decision's usage rides the record as a generation's does")
})
