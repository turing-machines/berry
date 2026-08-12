import { test } from "node:test"
import assert from "node:assert/strict"
import { CARD_STATEMENT, cardOf, foldAnswers, readCards } from "../../app/src/card-spec.ts"

/** §12.1 THE CARD LANE: the fence reading, the charitable spec
 * readers and the state fold — pure, witnessed without a browser. The
 * machine holds no vocabulary; this is the surface's own catalog. */

test("§12.1 a ```card fence lifts out of the words into a spec — the text keeps everything else", () => {
  const text = 'Ready to go.\n\n```card\n{"card": "choice", "ask": "Proceed?", "options": ["yes", "no"]}\n```\n\nSay the word.'
  const reading = readCards(text)
  assert.equal(reading.cards.length, 1)
  assert.deepEqual(reading.cards[0], {
    card: "choice",
    ask: "Proceed?",
    options: [
      { label: "yes", value: "yes" },
      { label: "no", value: "no" },
    ],
  })
  assert.equal(reading.text, "Ready to go.\n\nSay the word.")
})

test("§17 the readers are charitable — strings stand in for option and field objects, defaults fill what is missing", () => {
  const choice = cardOf({ card: "choice", options: ["a", 2, { label: "Bee" }, { value: "c" }, {}] })
  assert.deepEqual(choice, {
    card: "choice",
    ask: "",
    options: [
      { label: "a", value: "a" },
      { label: "2", value: "2" },
      { label: "Bee", value: "Bee" },
      { label: "c", value: "c" },
    ],
  })
  const form = cardOf({ card: "form", ask: "Settings", fields: ["host", { name: "port", kind: "number" }, { name: "note", lines: 3 }, { kind: "text" }] })
  assert.deepEqual(form, {
    card: "form",
    ask: "Settings",
    fields: [
      { name: "host", label: "host", kind: "text", value: "", lines: 1 },
      { name: "port", label: "port", kind: "number", value: "", lines: 1 },
      { name: "note", label: "note", kind: "text", value: "", lines: 3 },
    ],
    submit: "Submit",
  })
})

test("§12.1 an unreadable spec stays the code it shows — broken JSON, an unknown component, nothing to draw", () => {
  const broken = readCards("Look:\n```card\n{broken\n```")
  assert.equal(broken.cards.length, 0)
  assert.ok(broken.text.includes("{broken")) // the fence stands untouched
  const unknown = readCards('```card\n{"card": "gauge", "value": 3}\n```')
  assert.equal(unknown.cards.length, 0)
  assert.equal(cardOf({ card: "choice", options: [] }), undefined) // nothing to draw reads as nothing
  assert.equal(cardOf({ card: "form", fields: [{}] }), undefined)
})

test("§12.1 state is a fold of the acts landed for the block — later shadows earlier per kind, garbage falls away", () => {
  assert.deepEqual(foldAnswers([]), {})
  assert.deepEqual(
    foldAnswers([{ choice: "a" }, "noise", null, { choice: "b" }, { form: { host: "x" } }, { form: { host: "y" } }]),
    { choice: "b", form: { host: "y" } },
  )
})

test("§10.8 the statement promises what the readers read — the announced vocabulary cannot drift", () => {
  assert.ok(CARD_STATEMENT.includes("```card"))
  // every announced component reads: the statement's own examples are
  // the minimal specs the charitable readers accept
  assert.ok(cardOf({ card: "choice", options: ["one"] }) !== undefined)
  assert.ok(cardOf({ card: "form", fields: ["name"] }) !== undefined)
  assert.ok(CARD_STATEMENT.includes('"choice"'))
  assert.ok(CARD_STATEMENT.includes('"form"'))
  assert.ok(CARD_STATEMENT.includes("{screen, event}"))
})
