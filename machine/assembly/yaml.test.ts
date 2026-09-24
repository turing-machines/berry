import assert from "node:assert/strict"
import { test } from "node:test"
import { parseYaml } from "./yaml.ts"

const lines = (...rows: string[]): string => rows.join("\n")

test("the routine frontmatter of the format reads as its JSON", () => {
  assert.deepEqual(parseYaml(lines(
    "name: research",
    "description: Research a question on the web and return findings with sources.",
    "input_schema:",
    "  type: object",
    "  required: [question]",
    "  properties:",
    "    question: { type: string, description: The question to research }",
    "output_schema:",
    "  type: object",
    "  required: [answer, sources]",
    "  properties:",
    "    answer:  { type: string }",
    "    sources: { type: array, items: { type: string } }",
    "model: { class: generator, select: { tier: main }, effort: high }",
    "tools: [web_search, web_fetch, summarize]",
  )), {
    name: "research",
    description: "Research a question on the web and return findings with sources.",
    input_schema: { type: "object", required: ["question"], properties: { question: { type: "string", description: "The question to research" } } },
    output_schema: { type: "object", required: ["answer", "sources"], properties: { answer: { type: "string" }, sources: { type: "array", items: { type: "string" } } } },
    model: { class: "generator", select: { tier: "main" }, effort: "high" },
    tools: ["web_search", "web_fetch", "summarize"],
  })
})

test("sequences sit under their key or at its indentation, and hold mappings and sequences", () => {
  assert.deepEqual(parseYaml(lines(
    "tools:",
    "- a",
    "- b",
    "nested:",
    "  - name: first",
    "    value: 1",
    "  - - x",
    "    - y",
    "  -",
    "    deep: true",
    "empty:",
    "last: end",
  )), { tools: ["a", "b"], nested: [{ name: "first", value: 1 }, ["x", "y"], { deep: true }], empty: null, last: "end" })
})

test("scalars resolve by the YAML 1.2 core schema and quotes keep text as written", () => {
  assert.deepEqual(parseYaml(lines(
    "nothing: ~",
    "also: null",
    "yes_is_text: yes",
    "no_is_text: no",
    "on: on",
    "flag: true",
    "count: -12",
    "ratio: 0.5",
    "big: 1e3",
    "time: 12:30",
    "url: https://example.com/a#b",
    "hash: a#b # a comment",
    "double: \"tab\\tquote\\\" \\u00e9 # kept\"",
    "single: 'it''s # kept'",
    "number_text: \"42\"",
  )), {
    nothing: null, also: null, yes_is_text: "yes", no_is_text: "no", on: "on", flag: true, count: -12, ratio: 0.5, big: 1000,
    time: "12:30", url: "https://example.com/a#b", hash: "a#b", double: "tab\tquote\" é # kept", single: "it's # kept", number_text: "42",
  })
})

test("block scalars keep lines literally or fold them, with their chomping", () => {
  assert.deepEqual(parseYaml(lines(
    "literal: |",
    "  one",
    "    two",
    "",
    "  three",
    "stripped: |-",
    "  a",
    "  b",
    "",
    "kept: |+",
    "  a",
    "",
    "folded: >",
    "  one",
    "  two",
    "",
    "  three",
    "next: x",
  )), { literal: "one\n  two\n\nthree\n", stripped: "a\nb", kept: "a\n\n", folded: "one two\nthree\n", next: "x" })
})

test("flow collections may span lines and carry comments", () => {
  assert.deepEqual(parseYaml(lines(
    "tools: [",
    "  web_fetch, # reads pages",
    "  \"summarize\",",
    "]",
    "schema: { type: object,",
    "  properties: { a: { type: string } } }",
    "empty: { }",
    "none: []",
  )), { tools: ["web_fetch", "summarize"], schema: { type: "object", properties: { a: { type: "string" } } }, empty: {}, none: [] })
})

test("what the reader does not hold is refused with its line", () => {
  const refused: Array<[string, RegExp]> = [
    [lines("a: &anchor 1", "b: *anchor"), /line 1: & .*not supported/],
    ["a: !!str 1", /line 1: ! .*not supported/],
    [lines("a: 1", "a: 2"), /line 2: key a repeats/],
    ["a: { b: 1, b: 2 }", /line 1: key b repeats/],
    [lines("a:", "\tb: 1"), /line 2: a tab indents this line/],
    [lines("a: 1", "---", "b: 2"), /line 2: several documents/],
    ["? a\n: b", /line 1: complex keys are not supported/],
    [lines("base: { a: 1 }", "<<: x"), /line 2: merge keys are not supported/],
    ["a: \"open", /line 1: a quoted value is not closed/],
    ["a: [1, 2", /line 1: a flow collection is not closed/],
    [lines("a: first", "  continued"), /line 2: a value continues on this line/],
    ["a: b: c", /line 1: "b: c" holds ": "/],
    [lines("a: 1", "  b: 2"), /line 2: a value continues/],
    [lines("a:", "  b: 1", " c: 2"), /line 3: unexpected indentation/],
    ["a: 0x1F", /line 1: 0x1F is not a value this reader holds/],
    ["a: .inf", /line 1: .inf is not a value this reader holds/],
    ["a: 12345678901234567890", /too large an integer/],
    ["a: - b", /line 1: - b is not a value that can start here/],
    ["just text", /line 1: "just text" is not a key: value pair/],
  ]
  for (const [text, reason] of refused) assert.throws(() => parseYaml(text), reason, text)
})

test("a key never reaches an object's prototype, and an empty text is null", () => {
  const value = parseYaml("__proto__: { polluted: true }") as { [key: string]: unknown }
  assert.deepEqual(Object.keys(value), ["__proto__"])
  assert.equal(({} as { polluted?: boolean }).polluted, undefined)
  assert.equal(Object.getPrototypeOf(value), Object.prototype)
  assert.equal(parseYaml("# only a comment\n\n"), null)
})
