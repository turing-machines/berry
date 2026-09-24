import assert from "node:assert/strict"
import { test } from "node:test"
import { parseRoutine } from "./parse.ts"

test("the format's research routine reads into its contract, model need, tools and text", () => {
  const routine = parseRoutine([
    "---",
    "name: research",
    "description: Research a question on the web and return findings with sources.",
    "input:",
    "  type: object",
    "  required: [question]",
    "  properties:",
    "    question: { type: string, description: The question to research }",
    "output:",
    "  type: object",
    "  required: [answer, sources]",
    "  properties:",
    "    answer:  { type: string }",
    "    sources: { type: array, items: { type: string } }",
    "model: { class: generator, select: { tier: main }, effort: high }",
    "tools: [web_search, web_fetch, summarize]",
    "---",
    "Research the question. Prefer primary sources, and cite every claim.",
    "",
  ].join("\n"), "bundles/research/routines/research.md")
  assert.equal(routine.contract.name, "research")
  assert.deepEqual(routine.contract.input, { type: "object", required: ["question"], properties: { question: { type: "string", description: "The question to research" } } })
  assert.deepEqual(routine.model, { class: "generator", select: { tier: "main" }, effort: "high" })
  assert.deepEqual(routine.tools, ["web_search", "web_fetch", "summarize"])
  assert.equal(routine.text, "Research the question. Prefer primary sources, and cite every claim.")
})

test("a routine with only a name and a description takes text and returns text", () => {
  const routine = parseRoutine("---\nname: summarize\ndescription: Summarize a text the caller gives.\n---\nSummarize the text in five sentences.\n")
  assert.equal(routine.contract.input, undefined)
  assert.equal(routine.contract.output, undefined)
  assert.deepEqual(routine.model, { class: "generator" })
  assert.deepEqual(routine.tools, [])
})

test("the format is strict: unknown, invalid or misplaced fields are refused, never ignored", () => {
  const refused: Array<[string, RegExp, string?]> = [
    ["name: x\ndescription: y", /does not begin with a frontmatter/],
    ["---\nname: x\ndescription: y\neffects: [write]\n---\n", /unknown field effects/],
    ["---\nname: x\ndescription: y\nmodel: { class: generator, provider: openai }\n---\n", /model has unknown field provider/],
    ["---\nname: x\ndescription: y\nmodel: { effort: 3 }\n---\n", /model effort is not text/],
    ["---\nname: x\ndescription: y\ntools: web_fetch\n---\n", /tools is not a list of names/],
    ["---\nname: x\ndescription: y\ntools: [a, a]\n---\n", /lists a tool twice/],
    ["---\nname: x\ndescription: y\ninput: { type: object, $ref: '#/a' }\n---\n", /input #\/\$ref is not supported/],
    ["---\nname: bad name\ndescription: y\n---\n", /letters, digits/],
    ["---\nname: x\ndescription: y\n---\n", /its file must be x\.md/, "routines/y.md"],
    ["---\nname: x\ndescription: y\nmodel: { class: classifier }\n---\n", /only generator routines run yet/],
  ]
  for (const [source, reason, file] of refused) assert.throws(() => parseRoutine(source, file), reason, source)
})
