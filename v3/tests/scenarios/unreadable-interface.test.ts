import { test } from "node:test"
import assert from "node:assert/strict"
import { ScriptedLlm, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"

/**
 * The author is the only one who can mend an interface, and the only one
 * who cannot see it. A live tape paid for that silence: one stray `}` in a
 * card, and the chat showed raw JSON while the model's own words explained
 * the interface it believed it had drawn — and nothing anywhere told it.
 *
 * The fence DECLARED an interface; a declaration is a promise. So the
 * machine validates the syntax it can judge and hands the parser's own
 * words back as input. Nothing repairs the JSON: a reader that guesses at
 * broken syntax is a wall a model climbs, not a law it can read.
 */
test("a declared interface that is not valid JSON comes back to its author, with the parser's own words", async () => {
  // The exact shape from the tape: one `}` too many, closing the component
  // list with a brace where the array had to close.
  const broken =
    '```json screen\n{"screen":{"components":[{"id":"a","type":"text","text":"hi"}},{"id":"b","type":"button","label":"go"}]}}\n```'
  const llm = new ScriptedLlm([
    turn([say(`Here is the card.\n\n${broken}\n\nPress it.`)]),
    turn([say("I mis-wrote the JSON; here it is again.")], contextHas("interface_unreadable")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "show me a card")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  // The report lands like any other input: the trajectory carries the
  // machine's wrapper, and the record itself stands one reference away.
  const bodies: string[] = []
  for (const entry of path) {
    for (const part of ((entry.payload as { parts?: { kind: string; block?: string }[] }).parts ?? [])) {
      if (part.kind !== "block" || part.block === undefined) continue
      const referenced = await rig.machine.block(part.block as never)
      if (referenced !== undefined) bodies.push(JSON.stringify(referenced.payload))
    }
  }
  const body = bodies.find((text) => text.includes("interface_unreadable"))
  assert.ok(body !== undefined, "the surface's silence is broken by a record, not by a guess")
  // The parser's own message carries the POSITION: the model is told where
  // its syntax broke, not merely that something did.
  assert.match(body, /position \d+/)
  assert.match(body, /"declared":"json screen"/)
  // And the mending act stands beside the fault, at the point of failure.
  assert.match(body, /write the interface again/)
  assert.match(body, /drew nothing/)
  // The report names the message it came from, so the window pairs them.
  const written = path.find((entry) => entry.role === "assistant" && entry.text.includes("Here is the card"))!
  assert.match(body, new RegExp(written.id))
  // The repair turn actually happened: the model read its own fault.
  assert.equal(path[path.length - 1]!.text, "I mis-wrote the JSON; here it is again.")
})

test("an interface that reads is never reported, and an ordinary fence is nobody's promise", async () => {
  const good = '```json screen\n{"screen":{"components":[{"id":"a","type":"text","text":"hi"}]}}\n```'
  const source = "```json\n{oops, not json at all\n```"
  const llm = new ScriptedLlm([turn([say(`${good}\n\nand some source:\n\n${source}`)])])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "show me")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const head = (await rig.machine.head(MAIN))!
  const path = await walkPath(rig.records, head.tip)
  const seen: string[] = []
  // Both roads a report can be standing on: landed on the trajectory, or
  // still waiting in the queue for the turn that would read it.
  for (const id of head.inputQueue) {
    const queued = await rig.machine.block(id)
    if (queued !== undefined) seen.push(JSON.stringify(queued.payload))
  }
  for (const entry of path) {
    for (const part of ((entry.payload as { parts?: { kind: string; block?: string }[] }).parts ?? [])) {
      if (part.kind !== "block" || part.block === undefined) continue
      const referenced = await rig.machine.block(part.block as never)
      if (referenced !== undefined) seen.push(JSON.stringify(referenced.payload))
    }
  }
  assert.ok(
    !seen.some((text) => text.includes("interface_unreadable")),
    "a fence that promised nothing owes nothing, and a readable one is simply drawn",
  )
})

test("a page whose bytes read as an interface tells its author it was probably a slip", async () => {
  // The live class: the model declared a PAGE and wrote a card inside it.
  // The machine did as it was told — the declaration decides the lane and
  // nothing else — and the pane showed raw JSON where an interface was
  // meant to stand, beside a chip that opened onto it.
  const card =
    '{"screen": {"components": [{"id": "a", "type": "text", "text": "pick one"}], "data": {}}}'
  const llm = new ScriptedLlm([
    turn([say("Here:\n\n```html screen\n" + card + "\n```")]),
    turn([say("That was a card in a page's fence; writing it as an interface.")], contextHas("screen_is_an_interface")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "ask me something")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const head = (await rig.machine.head(MAIN))!
  const path = await walkPath(rig.records, head.tip)
  const bodies: string[] = []
  for (const id of head.inputQueue) {
    const queued = await rig.machine.block(id)
    if (queued !== undefined) bodies.push(JSON.stringify(queued.payload))
  }
  for (const entry of path) {
    for (const part of ((entry.payload as { parts?: { kind: string; block?: string }[] }).parts ?? [])) {
      if (part.kind !== "block" || part.block === undefined) continue
      const referenced = await rig.machine.block(part.block as never)
      if (referenced !== undefined) bodies.push(JSON.stringify(referenced.payload))
    }
  }
  const report = bodies.find((body) => body.includes("screen_is_an_interface"))
  assert.ok(report !== undefined, "the author is the only one who can tell a slip from an intent")
  assert.match(report, /json screen/, "the mending act names the fence that would have drawn it")

  // The bytes settled anyway: the declaration is the law, and nothing here
  // repairs what an author declared.
  const written = path.find((entry) => entry.role === "assistant")!
  const parts = (written.payload as { parts: { kind: string; block?: string }[] }).parts
  const blob = await rig.machine.block(parts.find((part) => part.kind === "block")!.block as never)
  assert.equal((blob!.payload as { mediaType?: string }).mediaType, "text/html")
})
