import { test } from "node:test"
import assert from "node:assert/strict"
import { CARD_STATEMENT, cardOf, foldAnswers, readCards, readCardsLive } from "../../clients/glass/src/card-spec.ts"

/** §12.1 THE CARD LANE: the fence reading, the charitable spec
 * readers and the state fold — pure, witnessed without a browser. The
 * machine holds no vocabulary; this is the surface's own catalog. */

test("§12.1 a ```card fence lifts into a card AT ITS PLACE — words and cards keep their written order", () => {
  const text = 'Ready to go.\n\n```card\n{"card": "choice", "ask": "Proceed?", "options": ["yes", "no"]}\n```\n\nSay the word.'
  const segments = readCards(text)
  assert.deepEqual(segments, [
    { kind: "words", text: "Ready to go." },
    {
      kind: "card",
      spec: {
        card: "choice",
        ask: "Proceed?",
        options: [
          { label: "yes", value: "yes" },
          { label: "no", value: "no" },
        ],
      },
    },
    { kind: "words", text: "Say the word." },
  ])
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
  assert.deepEqual(broken, [{ kind: "words", text: "Look:\n```card\n{broken\n```" }]) // the fence stands untouched
  const unknown = readCards('```card\n{"card": "gauge", "value": 3}\n```')
  assert.equal(unknown.length, 1)
  assert.equal(unknown[0]?.kind, "words")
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

test("§12.1 the streaming reading never shows a half-streamed spec — an open fence stays unseen, a closed one lifts at once", () => {
  // mid-fence: the spec is still arriving — only the words before it stand
  const open = readCardsLive('Pick one.\n\n```card\n{"card": "choice", "opt')
  assert.deepEqual(open, [{ kind: "words", text: "Pick one." }])
  // the fence closed mid-stream: the card lifts and the words keep streaming after
  const closed = readCardsLive('Pick one.\n\n```card\n{"card": "choice", "options": ["a"]}\n```\nand then')
  assert.equal(closed.length, 3)
  assert.equal(closed[1]?.kind, "card")
  assert.deepEqual(closed[2], { kind: "words", text: "and then" })
})

test("§12.1 the streaming reading hides a fence still typing its opener, and keeps the settled honest degrade", () => {
  // a tail line that is a prefix of the opener never flashes as words
  assert.deepEqual(readCardsLive("Here:\n```car"), [{ kind: "words", text: "Here:" }])
  assert.deepEqual(readCardsLive("Here:\n```card"), [{ kind: "words", text: "Here:" }])
  // an ordinary tail streams as the words it is
  assert.deepEqual(readCardsLive("Here: plain words"), [{ kind: "words", text: "Here: plain words" }])
  // a fence that closed unreadable shows as the code it is — no special live degrade
  assert.deepEqual(readCardsLive("Look:\n```card\n{broken\n```"), [{ kind: "words", text: "Look:\n```card\n{broken\n```" }])
})

test("§10.8 the statement promises what the readers read — the announced vocabulary cannot drift", () => {
  assert.ok(CARD_STATEMENT.includes("```card"))
  // every announced component reads: the statement's own examples are
  // the minimal specs the charitable readers accept
  assert.ok(cardOf({ card: "choice", options: ["one"] }) !== undefined)
  assert.ok(cardOf({ card: "form", fields: ["name"] }) !== undefined)
  assert.ok(CARD_STATEMENT.includes('"choice"'))
  assert.ok(CARD_STATEMENT.includes('"form"'))
  assert.ok(CARD_STATEMENT.includes("{page, event}"))
})
