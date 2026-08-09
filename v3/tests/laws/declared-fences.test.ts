import { test } from "node:test"
import assert from "node:assert/strict"
import { readMessage } from "../../app/src/message-view.ts"
import { buildFeed } from "../../app/src/feed.ts"

/**
 * THE CLASS, off a live tape: a message offering a SECOND example card had
 * its first envelope win, and the second ```json screen fence printed into
 * the chat as naked JSON under words that promised a card. The mark is the
 * declaration (written-screen.ts): every DECLARED fence is an act at its
 * own place, however many one message carries — while an UNMARKED
 * look-alike after a card stays words, because that is the model
 * documenting the shape it just used. And the same envelope arriving as a
 * JSON PART — the sys_send road — takes the same face through the same one
 * reader, instead of printing as a raw-JSON extra with no card anywhere.
 */

const FIRST =
  '{"screen": {"root": "pick", "components": [' +
  '{"id": "pick", "type": "choice", "label": "Pick a demo", "options": ["counter", "form"]}]}}'

const SECOND =
  '{"screen": {"root": "demo", "components": [' +
  '{"id": "demo", "type": "column", "children": ["h", "name", "send"]},' +
  '{"id": "h", "type": "text", "text": "Mini form", "size": "title"},' +
  '{"id": "name", "type": "field", "label": "Name", "path": "/name"},' +
  '{"id": "send", "type": "button", "label": "Send", "action": {"name": "submit"}}]}}'

const TWO_CARDS = [
  "Two examples, side by side. First, a choice:",
  "```json screen",
  FIRST,
  "```",
  "And, without waiting for the choice, another one — fields and a button:",
  "```json screen",
  SECOND,
  "```",
  "Cards can hold `text`, `button`, `choice`, `field`. Pick one above.",
].join("\n")

test("every declared fence is an act: one message shows as many cards as it declares", () => {
  const view = readMessage(TWO_CARDS)
  assert.deepEqual(
    view.segments.map((segment) => segment.kind),
    ["text", "card", "text", "card", "text"],
  )
  for (const segment of view.segments) {
    if (segment.kind === "text") {
      assert.ok(!segment.text.includes('"screen"'), "no card source leaks into the words")
    }
  }
  assert.equal(view.building, false)
})

test("an unmarked look-alike after a card is the model documenting the shape, and stays words", () => {
  const text = [
    "Here is the card:",
    "```json screen",
    FIRST,
    "```",
    "The shape, for reference:",
    "```json",
    '{"screen": {"root": "x", "components": [{"id": "x", "type": "text", "text": "example"}]}}',
    "```",
  ].join("\n")
  const view = readMessage(text)
  assert.deepEqual(
    view.segments.filter((segment) => segment.kind === "card").length,
    1,
    "only the declared fence is an act",
  )
})

const sha = (fill: string): string => `sha256:${fill.repeat(64)}`

test("the settled feed draws every declared card and leaks no source", () => {
  const block = {
    id: sha("a"),
    type: "message",
    provenance: { kind: "llm", data: {} },
    payload: { role: "assistant", parts: [{ kind: "text", text: TWO_CARDS }] },
  }
  const page = {
    head: { name: "main", tip: block.id, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [block],
    linked: {},
  }
  const rows = buildFeed(page as never, "chat")
  const cards = rows.filter((row) => row.kind === "screen")
  assert.equal(cards.length, 2, "both declared cards stand at their own places")
  assert.notEqual(cards[0]!.id, cards[1]!.id, "sibling rows keep distinct ids")
  assert.notEqual(cards[0]!.block, cards[1]!.block, "sibling cards are distinct interfaces, not revisions")
  assert.ok(
    cards.every((card) => card.superseded !== true),
    "neither sibling supersedes the other",
  )
  for (const row of rows) {
    if (row.kind === "bubble") assert.ok(!row.text.includes('"screen"'), "no naked JSON in any bubble")
  }
})

test("a spec riding a landed send as a JSON part becomes its card, never a raw extra", () => {
  const callee = {
    id: sha("b"),
    type: "message",
    provenance: { kind: "llm", data: {} },
    payload: {
      role: "assistant",
      parts: [
        {
          kind: "json",
          value: { screen: { root: "r", components: [{ id: "r", type: "text", text: "From a callee" }] } },
        },
      ],
    },
  }
  const landing = {
    id: sha("c"),
    type: "message",
    provenance: { kind: "machine", data: {} },
    payload: { role: "user", parts: [{ kind: "block", block: callee.id }] },
  }
  const page = {
    head: { name: "main", tip: landing.id, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [landing],
    linked: { [callee.id]: callee },
  }
  const rows = buildFeed(page as never, "chat")
  assert.equal(rows.filter((row) => row.kind === "screen").length, 1, "the envelope takes its card face")
  assert.ok(!JSON.stringify(rows).includes('\\"components\\"'), "and its source never prints as an extra")
})

test("a queued card renders through the same construction, pending", () => {
  const queued = {
    id: sha("d"),
    type: "message",
    provenance: { kind: "adapter", data: { adapter: "http" } },
    payload: { role: "user", parts: [{ kind: "text", text: `A card for you:\n\`\`\`json screen\n${FIRST}\n\`\`\`` }] },
  }
  const page = {
    head: { name: "main", tip: sha("e"), epoch: 0, status: "open", inputQueue: [queued.id] },
    activity: { busy: true },
    trajectory: [],
    linked: { [queued.id]: queued },
  }
  const rows = buildFeed(page as never, "chat")
  const card = rows.find((row) => row.kind === "screen")
  assert.ok(card !== undefined, "the queue lane draws the card, not its source")
  assert.equal(card.pending, true)
  assert.ok(!JSON.stringify(rows.filter((row) => row.kind === "bubble")).includes('"screen"'), "no leak while pending")
})

test("a pin the page cannot resolve keeps its words in the chat, never a silent gap", () => {
  // THE LIVE TAPE: the model announced "here is the updated page" around a
  // CONFABULATED blob id. The record refused the claim loudly — but the
  // chat swallowed the line whole: the display read it as a pin, found no
  // such block, and drew nothing. The user saw a promise and then silence.
  const digest = `sha256:${"9".repeat(64)}`
  const line = `[blob block ${digest}: text/html, 4258 bytes — address this block id]`
  const block = {
    id: sha("e"),
    type: "message",
    provenance: { kind: "llm", data: {} },
    payload: { role: "assistant", parts: [{ kind: "text", text: `Here is the updated page:\n\n${line}\n\nEnjoy!` }] },
  }
  const page = {
    head: { name: "main", tip: block.id, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [block],
    linked: {},
  }
  const rows = buildFeed(page as never, "chat")
  assert.equal(rows.filter((row) => row.kind === "screen").length, 0, "nothing stands for a block that is not here")
  const texts = rows.flatMap((row) => (row.kind === "bubble" ? [row.text] : []))
  assert.ok(texts.some((text) => text.includes(digest)), "the claim's own words stay visible")
  assert.ok(texts.some((text) => text.includes("Enjoy!")), "and the words around it keep their places")
})
