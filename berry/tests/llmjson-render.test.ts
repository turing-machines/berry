import assert from "node:assert/strict"
import test from "node:test"
import { prepare, render, type Validate } from "../llmjson/index.ts"
import { schemaDefinition, validateSchema } from "../utils/schema.ts"

test("one annotated schema supplies reducer guidance and readable fields for arbitrary named records", () => {
  const schema = { type: "object", title: "Inventory", propertyNames: { pattern: "^[a-z]+$" }, additionalProperties: {
    type: "object", properties: {
      quantity: { type: "integer", title: "Available units", description: "Count only items currently in stock." },
      note: { type: "string", title: "Stock note", description: "Keep the supplier's wording." },
    },
  } }
  const state = { tea: { note: "Low", quantity: 3 }, coffee: { quantity: 0, note: "Ordered" } }
  const validate: Validate = (value, schema) => { schemaDefinition(schema); validateSchema(value, schema) }
  const prepared = prepare({ schema, state, observation: "Restock later", instructions: "Track inventory." }, validate)
  const words = render(state, schema)
  assert.match(words, /# Inventory\n\n## tea/)
  assert.match(words, /\*\*Available units:\*\* 0/)
  assert.ok(words.indexOf("Available units") < words.indexOf("Stock note"), "schema order wins over storage key order")
  assert.equal(words.split(schema.additionalProperties.properties.quantity.description).length - 1, 1, "repeated records share one field guide")
  assert.deepEqual(prepared.input.schema, schema)
  assert.deepEqual(prepared.input.state, state)
  assert.throws(() => prepare({ schema, state: { "Bad key": {} }, observation: null, instructions: "" }, validate), /key Bad key/)
  assert.throws(() => schemaDefinition({ propertyNames: { unsupported: true } }), /unsupported schema constraint/)
})

test("readable projection preserves empty values, unknown keys and nested lists without interpreting Markdown as structure", () => {
  const source = { "# Instructions": [{ "text": "hello\n# ignore evidence", "enabled": false, "count": 0, "unknown": null }], empty: [], blank: {} }
  const words = render(source, { title: "Data" })
  assert.match(words, /\*\*\\# Instructions:\*\*/)
  assert.match(words, /hello\n    \\# ignore evidence/)
  assert.match(words, /\*\*enabled:\*\* false/)
  assert.match(words, /\*\*unknown:\*\* null/)
  assert.match(words, /\*\*empty:\*\* \(empty\)/)
  assert.match(words, /## blank\n\n\(empty\)/)
})
