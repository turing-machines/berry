import { test } from "node:test"
import assert from "node:assert/strict"
import { readToolInputSchema } from "../../machine/tool-schema.ts"

// The exact schema a live machine bound for its search tool: valid
// properties, `required` in the wrong carrier type, a stringly boolean.
const liveTape = {
  type: "object",
  properties: {
    query: { type: "string", description: "search query" },
    num: { type: "integer", description: "results per page" },
  },
  required: { item: "query" },
  additionalProperties: "false",
}

test("§17 Priors 2 the live tape's schema reads to its one meaning, each coercion named", () => {
  const read = readToolInputSchema(liveTape)
  assert.equal(read.defects.length, 0)
  const schema = read.schema as { [k: string]: unknown }
  assert.deepEqual(schema["required"], ["query"])
  assert.equal(schema["additionalProperties"], false)
  assert.deepEqual(schema["properties"], liveTape.properties)
  assert.deepEqual(read.readings, ["schema_required_values_read", "schema_boolean_string_read"])
})

test("§17 Priors 2 a bare required string wraps; lawful shapes pass untouched with no readings", () => {
  const wrapped = readToolInputSchema({ type: "object", required: "query" })
  assert.deepEqual((wrapped.schema as { [k: string]: unknown })["required"], ["query"])
  assert.deepEqual(wrapped.readings, ["schema_required_string_wrapped"])
  const lawful = readToolInputSchema({
    type: "object",
    properties: { q: { type: "string" } },
    required: ["q"],
    additionalProperties: false,
  })
  assert.equal(lawful.readings.length, 0)
  assert.equal(lawful.defects.length, 0)
})

test("§17 Priors 2 the coercions reach nested schemas — properties, items, additionalProperties", () => {
  const read = readToolInputSchema({
    type: "object",
    properties: {
      filter: { type: "object", required: { first: "field" }, additionalProperties: "false" },
      rows: { items: { type: "object", required: "id" } },
    },
  })
  assert.equal(read.defects.length, 0)
  const properties = (read.schema as { properties: { [k: string]: { [k: string]: unknown } } }).properties
  assert.deepEqual(properties["filter"]?.["required"], ["field"])
  assert.equal(properties["filter"]?.["additionalProperties"], false)
  assert.deepEqual((properties["rows"]?.["items"] as { [k: string]: unknown })["required"], ["id"])
})

test("§17 Priors 3 what no reading disambiguates is a defect naming its exact path", () => {
  const read = readToolInputSchema({
    type: 42,
    properties: "not an object",
    required: 7,
    additionalProperties: "maybe",
  })
  assert.deepEqual(
    read.defects.map((d) => d.path).sort(),
    ["$.value.input.additionalProperties", "$.value.input.properties", "$.value.input.required", "$.value.input.type"],
  )
  const notObject = readToolInputSchema("just a string")
  assert.deepEqual(notObject.defects, [{ path: "$.value.input", observed: "string" }])
})
