import { test } from "node:test"
import assert from "node:assert/strict"
import {
  actAt,
  actionOf,
  foldData,
  pathOf,
  readPatch,
  readSpec,
  sends,
  specHasSender,
  writesNothing,
} from "../../app/src/spec.ts"
import type { Spec } from "../../app/src/spec.ts"
import { interpolate, measure, resolve, unresolved } from "../../app/src/spec-binding.ts"
import { readMessage, type MessageView, type Segment } from "../../app/src/message-view.ts"
import {
  buildFeed,
  newestScreenOf,
  faceOf,
  llmAssistantTexts,
  settledOf,
  short,
  type Screen,
} from "../../app/src/feed.ts"
import { reportedOnRecord, undrawnOf } from "../../app/src/undrawn.ts"
import { splitWrittenScreens } from "../../aci/written-screen.ts"
import { readPageEvent } from "../../app/src/page-event.ts"

/**
 * The spec lane's laws. The renderer lives in the app; these are the pure
 * readings and folds under it, pinned here because each one names a class
 * the predecessor paid for on a live tape.
 */

/** The laws below speak of a message as what it is: an ordered list of
 * segments. These read one out without repeating the walk in every test. */
const shapeOf = (view: MessageView): readonly string[] => view.segments.map((segment) => segment.kind)
const cardOf = (view: MessageView): Spec | undefined =>
  view.segments.flatMap((segment) => (segment.kind === "card" ? [segment.spec] : []))[0]
const proseOf = (view: MessageView): readonly string[] =>
  view.segments.flatMap((segment) => (segment.kind === "text" ? [segment.text] : []))
const pinOf = (view: MessageView): string | undefined =>
  view.segments.flatMap((segment) => (segment.kind === "pin" ? [segment.block] : []))[0]
const beforeOf = (view: MessageView): string => {
  const at = view.segments.findIndex((segment) => segment.kind !== "text")
  return proseOf({ segments: view.segments.slice(0, at === -1 ? view.segments.length : at), building: false }).join("\n")
}
const afterOf = (view: MessageView): string => {
  const at = view.segments.findIndex((segment) => segment.kind !== "text")
  return at === -1 ? "" : proseOf({ segments: view.segments.slice(at + 1), building: false }).join("\n")
}

const QUESTION = {
  screen: {
    root: "main",
    components: [
      { id: "main", type: "column", children: ["ask", "opts"] },
      { id: "ask", type: "text", text: "Deploy now?" },
      {
        id: "opts",
        type: "choice",
        options: [
          { value: "yes", label: "Yes" },
          { value: "later", label: "Later" },
        ],
        action: { name: "deploy" },
      },
    ],
  },
}

test("a spec reads through the shapes a model actually emits, or not at all", () => {
  const spec = readSpec(QUESTION as never)
  assert.equal(spec?.root, "main")
  assert.equal(spec?.components.length, 3)

  // The same shape under the name the industry publishes it as.
  assert.equal(readSpec({ surface: QUESTION.screen } as never)?.root, "main")

  // Components as an id-keyed map, the other spelling models produce.
  const mapped = readSpec({
    screen: { root: "a", components: { a: { id: "a", type: "text", text: "hi" } } },
  } as never)
  assert.equal(mapped?.components[0]?.id, "a")

  // Nested children hoist into the flat list; ids stay the canonical form.
  const nested = readSpec({
    screen: {
      components: [{ id: "main", type: "column", children: [{ id: "t", type: "text", text: "hi" }] }],
    },
  } as never)
  assert.deepEqual(nested?.components.map((c) => c.id).sort(), ["main", "t"])
  assert.deepEqual(nested?.components.find((c) => c.id === "main")?.["children"], ["t"])
  // A root naming nothing falls back to the first component: an interface
  // never renders as silence.
  assert.equal(nested?.root, "main")

  // The root WRITTEN OUT instead of named — a live tape put its whole
  // layout there, and rooting at the first leaf showed one line of a full
  // card. It hoists like any nested child and keeps its children.
  const written = readSpec({
    screen: {
      root: { type: "column", gap: "12px", children: ["a", "b"] },
      components: [
        { id: "a", type: "text", text: "one" },
        { id: "b", type: "button", label: "go" },
      ],
    },
  } as never)!
  // The LAW is that the written-out node roots the card and keeps its
  // children — its minted name is the reader's own business.
  const rooted = written.components.find((c) => c.id === written.root)!
  assert.equal(rooted.type, "column")
  assert.deepEqual(rooted["children"], ["a", "b"])
  assert.equal(written.components.length, 3)

  // Prose stays prose: no envelope, no components, no interface.
  assert.equal(readSpec({ text: "just words" } as never), undefined)
  assert.equal(readSpec({ screen: { components: [] } } as never), undefined)
})

test("a measurement reads through its unit: 12 and \"12px\" are one gap", () => {
  assert.equal(measure(12), 12)
  assert.equal(measure("12px"), 12)
  assert.equal(measure("1.5rem"), 1.5)
  assert.equal(measure("wide"), undefined)
  assert.equal(measure(undefined), undefined)
})

test("a card's state is a fold over the record: the second read of an answered question shows the answer", () => {
  // The class: an answer held in glass state looks unanswered after a
  // reload, and the same question gets answered twice.
  const spec = readSpec(QUESTION as never)!
  const answered = foldData(spec, [{ opts: "yes" }])
  assert.equal(answered["opts"], "yes")
  // Acts fold in tape order: the later act stands.
  assert.equal(foldData(spec, [{ opts: "yes" }, { opts: "later" }])["opts"], "later")
  // Deep merges keep siblings; an explicit null clears.
  const deep = foldData({ ...spec, data: { form: { a: 1, b: 2 } } }, [{ form: { b: 3 } }, { form: { a: null } }])
  assert.deepEqual(deep["form"], { b: 3 })
  // No acts: the spec's own data stands untouched.
  assert.deepEqual(foldData({ ...spec, data: { opts: "yes" } }, []), { opts: "yes" })
})

test("a property is a literal or a binding into the data, never a guess", () => {
  const data = { user: { name: "Ada" }, opts: "yes" }
  assert.equal(resolve({ path: "/user/name" } as never, data), "Ada")
  assert.equal(resolve({ path: "opts" } as never, data), "yes")
  assert.equal(resolve({ path: "user.name" } as never, data), "Ada")
  assert.equal(resolve("plain text" as never, data), "plain text")
  // A missing path resolves to absence, never to the object itself.
  assert.equal(resolve({ path: "/nope/deep" } as never, data), undefined)
  // An object that is not a lone { path } is a literal value.
  assert.deepEqual(resolve({ path: "/user/name", size: 2 } as never, data), { path: "/user/name", size: 2 })
})

test("a string carries its bindings inside it: ${…} resolves, and never prints itself", () => {
  // The live-tape class: the model wrote "Hi, ${data.name}!" — the
  // template literal it writes code with, and the interpolation the
  // published generative-UI shape uses — then TOLD the user it substitutes
  // while the card printed the expression verbatim.
  const data = { name: "friend", last: "ok", "btn-ok": true, user: { city: "Riga" } }
  assert.equal(interpolate("Hello, ${data.name}!", data), "Hello, friend!")
  // Every spelling of a path, including the dashed key a control writes at.
  assert.equal(interpolate("${/last} ok=${data.btn-ok} in ${user.city}", data), "ok ok=true in Riga")
  // An unresolvable expression renders as nothing, never as its own source.
  assert.equal(interpolate("[${data.nope}]", data), "[]")
  // The whole state, and the one wrapper models write around a binding —
  // read, never evaluated. A live tape wrote ${JSON.stringify(data)} and
  // then told the user it expands; it rendered empty.
  assert.equal(interpolate("${data}", { a: 1 }), '{"a":1}')
  assert.equal(interpolate("${JSON.stringify(data)}", { a: 1 }), '{"a":1}')
  assert.equal(interpolate("${json(user)}", data), '{"city":"Riga"}')
  assert.equal(interpolate("${String(data.name)}", data), "friend")
  // A binding may carry its own fallback — the spelling every model writes.
  // A live tape wrote a name binding with a fallback and, reading the
  // whole expression as one key, greeted nobody.
  assert.equal(interpolate("Hi, ${data.name ?? 'friend'}!", {}), "Hi, friend!")
  assert.equal(interpolate("Hi, ${data.name ?? 'friend'}!", { name: "Ada" }), "Hi, Ada!")
  assert.equal(interpolate('${missing || "none"}', {}), "none")
  assert.equal(interpolate("${count ?? 0}", {}), "0")
  // An empty string counts as absent: a field never submitted reads as gone.
  assert.equal(interpolate("${name ?? 'nobody'}", { name: "" }), "nobody")
  // A path is a path: no expression ever runs.
  assert.equal(interpolate("${data.count + 1}", { count: 1 }), "")

  // NESTED bindings: the live-tape class. The model wrote a conditional
  // greeting with ${…} inside ${…}; a reader that stopped at the first `}`
  // cut it in half and printed the REST OF ITS SOURCE into the card —
  // "friend!' : data.lang === 'fr' ? 'Salut, ami !' : …" stood in the chat
  // as an interface. An expression renders as nothing, whole.
  const conditional =
    "${data.lang ?? 'en' === 'en' ? 'Hello, ${data.name ?? 'friend'}!' : data.lang === 'de' ? 'Hallo, ${data.name ?? 'Freund'}!' : 'Hi, ${data.name ?? 'you'}!'}"
  assert.equal(interpolate(conditional, { lang: "de", name: "Ada" }), "")
  assert.equal(interpolate(`before ${conditional} after`, {}), "before  after")
  // Braces and quotes inside a binding belong to it: the scan reads
  // structure, and a fallback carrying one is still one binding.
  assert.equal(interpolate("${data.name ?? '}'}", {}), "}")
  assert.equal(interpolate('a${data.x ?? "{}"}b', {}), "a{}b")
  // An opening that never closes is not a binding: the words stand.
  assert.equal(interpolate("cost: ${data.total", {}), "cost: ${data.total")
  // Strings without bindings pass through untouched, through resolve too.
  assert.equal(resolve("plain ${" as never, data), "plain ${")
  assert.equal(resolve("Hi ${name}" as never, data), "Hi friend")
})

test("a spec written in the model's own words is the lane's road, caption kept", () => {
  // The class this kills: the reader looked only at JSON parts, which an
  // assistant block CANNOT carry — the decoder folds a pass into text and
  // media alone. A live tape emitted a perfect spec in a fenced block and
  // the chat showed raw JSON: a lane with no road to it.
  const written = readMessage(
    'Here is a test card.\n\n```json\n{"screen":{"root":"r","components":[{"id":"r","type":"text","text":"hi"}]}}\n```\n\nPick one.',
  )
  assert.deepEqual(shapeOf(written), ["text", "card", "text"])
  assert.equal(cardOf(written)?.root, "r")
  // The words keep their side: joining them would put "Pick one." above the
  // interface it is telling the user to use.
  assert.equal(beforeOf(written), "Here is a test card.")
  assert.equal(afterOf(written), "Pick one.")

  // The whole message as the bare object reads too, with no words to keep.
  const bare = readMessage('{"screen":{"components":[{"id":"a","type":"text","text":"x"}]}}')
  assert.equal(cardOf(bare)?.root, "a")
  assert.deepEqual(shapeOf(bare), ["card"])

  // A MANGLED fence: providers wreck their own markup, and a live tape
  // carried the word `json` where the opening ``` should have been, with
  // the closing ``` still there. The wrapper is machinery either way — its
  // rubble must not stand in the chat around the card.
  const mangled = readMessage('json\n{"screen": {"components": [{"id": "a", "type": "text", "text": "hi"}]}}\n```')
  assert.equal(cardOf(mangled)?.root, "a")
  assert.deepEqual(shapeOf(mangled), ["card"], "the fence rubble is machinery, never chat text")
  // The same, with real prose around it: the words stay, the rubble goes.
  const withProse = readMessage(
    'Here:\n\n```json\n{"screen": {"components": [{"id": "a", "type": "text"}]}}\n```\n\nDone.',
  )
  assert.deepEqual(shapeOf(withProse), ["text", "card", "text"])
  assert.equal(beforeOf(withProse), "Here:")
  assert.equal(afterOf(withProse), "Done.")

  // A bare envelope spanning MANY lines after prose — the shape a live tape
  // wrote for a whole card, printed into the chat as raw JSON by a reader
  // that demanded one line, right after the stream had announced it.
  const multiline = readMessage(
    'Here is the card:\n\n{"screen": {\n  "root": "r",\n  "components": [\n    {"id": "r", "type": "text", "text": "hi"}\n  ]\n}}\n\nPress it.',
  )
  assert.equal(cardOf(multiline)?.root, "r")
  assert.equal(beforeOf(multiline), "Here is the card:")
  assert.equal(afterOf(multiline), "Press it.")

  // An object that never closes is not an interface yet.
  assert.equal(cardOf(readMessage('Here:\n\n{"screen": {"components": [{"id": "a"')), undefined)

  // The first interface wins and the reading stops there. Answering the
  // second one differently is drift by construction: the card would stand
  // while the second was half-written and move when it closed.
  const one = '```json\n{"screen":{"components":[{"id":"a","type":"text"}]}}\n```'
  const two = '```json\n{"screen":{"components":[{"id":"b","type":"text"}]}}\n```'
  const both = readMessage(`${one}\n${two}`)
  assert.equal(cardOf(both)?.components[0]?.id, "a")
  assert.match(afterOf(both), /"id":"b"/, "the second one is the model showing source, and stays words")

  // A fence is ONE unit: an envelope written inside a fence that is not
  // itself an interface is source the model showed, not a card to draw.
  const inside =
    '```json\n{"note": "the shape"}\n{"screen":{"components":[{"id":"a","type":"text","text":"hi"}]}}\n```'
  assert.deepEqual(shapeOf(readMessage(inside)), ["text"])
  // The same unit whatever words the info line carries: providers and
  // models write ```json title=…, and a fence is not two fences because
  // its opening says more than a language.
  assert.deepEqual(shapeOf(readMessage(inside.replace("```json", "```json pretty"))), ["text"])

  // A fence that is not a spec is ordinary code the model showed.
  assert.deepEqual(shapeOf(readMessage("look:\n```js\nconst a = 1\n```")), ["text"])
  assert.deepEqual(shapeOf(readMessage("plain words")), ["text"])
})

test("a streaming interface is announced, never streamed as source", () => {
  // The live-session class: the spec's JSON scrolled past character by
  // character and then snapped away when the block settled and the card
  // took its place. The words before it keep streaming; the interface is
  // announced instead of read.
  const opening = 'Here is how it works:\n\n```json\n{"screen": {\n  "root": "card",\n  "data": {'
  assert.deepEqual(readMessage(opening), { segments: [{ kind: "text", text: "Here is how it works:" }], building: true })

  // The bare-object road too, with nothing to show yet — and the same
  // envelope written bare AFTER a sentence, which a live session watched
  // scroll past before it snapped into a card.
  assert.deepEqual(readMessage('{"screen": {"root": "a"'), { segments: [], building: true })
  assert.deepEqual(readMessage('Here it is:\n\n{"screen": {"root": "card", "compo'), {
    segments: [{ kind: "text", text: "Here it is:" }],
    building: true,
  })

  // The interface is finished the moment it closes: the words after it
  // stream as words again. A live session watched the spinner claim to be
  // building through a whole page of explanation written after the card.
  const done = `Here it is:\n\n{"screen": {"block": "sha256:${"b".repeat(64)}"}}\n\nAnd here is how it works: first`
  assert.deepEqual(shapeOf(readMessage(done)), ["text", "pin", "text"])
  assert.deepEqual(proseOf(readMessage(done)), ["Here it is:", "And here is how it works: first"])
  assert.equal(readMessage(done).building, false)
  const fenced =
    'Look:\n\n```json\n{"screen": {"components": [{"id": "a", "type": "text", "text": "hi"}]}}\n```\n\nExplanation follows'
  assert.deepEqual(proseOf(readMessage(fenced)), ["Look:", "Explanation follows"])

  // A finished interface is handed back so it can be SHOWN while the words
  // after it are still streaming: a live session watched a page of
  // explanation scroll past a card written a minute earlier.
  const ready = readMessage(
    'Here:\n\n{"screen": {"components": [{"id": "a", "type": "text", "text": "hi"}]}}\n\nand now the explanation',
  )
  assert.equal(ready.building, false)
  assert.equal(cardOf(ready)?.components[0]?.id, "a")
  assert.equal(afterOf(ready), "and now the explanation")
  // Still being written: nothing to show yet.
  assert.deepEqual(shapeOf(readMessage('Here:\n\n{"screen": {"comp')), ["text"])

  // Only the FIRST interface counts: a later look-alike is the model
  // documenting the shape, and treating it as a second one un-hid the real
  // envelope and left the spinner claiming to build for a whole page.
  const pinned = `sha256:${"a".repeat(64)}`
  const documented =
    `Here it is:\n\n{"screen": {"block": "${pinned}"}}\n\nThe event looks like:\n\n\`\`\`json\n{"screen": {"block"`
  const view = readMessage(documented)
  assert.equal(view.building, false, "the finished interface is not un-done by a later look-alike")
  assert.doesNotMatch(proseOf(view).join("\n"), new RegExp(pinned))
  assert.match(afterOf(view), /The event looks like/)

  // A PAGE being written is announced the same way: the document must not
  // scroll through the chat as source and then vanish into a chip when the
  // fence closes — the act the machine performs on it is invisible here.
  const writing = 'Here it is:\n\n```html screen\n<!doctype html>\n<h1>Rec'
  assert.deepEqual(readMessage(writing), { segments: [{ kind: "text", text: "Here it is:" }], building: true })
  const closed = `${writing}eipt</h1>\n\`\`\``
  assert.deepEqual(shapeOf(readMessage(closed)), ["text", "page"])
  assert.equal(readMessage(closed).building, false)

  // Ordinary text and ordinary code keep streaming as themselves.
  assert.deepEqual(readMessage("plain words so far"), { segments: [{ kind: "text", text: "plain words so far" }], building: false })
  const code = "look:\n```js\nconst a = 1\n"
  assert.deepEqual(readMessage(code), { segments: [{ kind: "text", text: code.trim() }], building: false })
  // An OPEN json fence waits, marker and all: it is either an envelope
  // still being written or a short example, and a rule that streamed it as
  // words would take them back the moment it closed as an interface. It
  // lands whole either way — the closed fence reads as the code it is.
  const json = '```json\n{"tool": "bash", "input": {}}\n'
  assert.deepEqual(readMessage(json), { segments: [], building: false })
  assert.deepEqual(readMessage(`${json}\`\`\``), {
    segments: [{ kind: "text", text: `${json}\`\`\``.trim() }],
    building: false,
  })
})

test("the same envelope pointing at a block is a pin, not prose", () => {
  // The live-tape class: the model wrote {"screen": {"root": {"block":
  // "sha256:…"}}} to SHOW a screen it had already made — the act our own
  // vocabulary invites, since a text/html blob IS a screen. The reader knew
  // only the composed form, so the envelope printed into the chat as raw
  // JSON while the screen itself already stood in the pane.
  const id = `sha256:${"c".repeat(64)}`
  const pinned = readMessage(
    `Opening the screen.\n\n{"screen": {"root": {"block": "${id}"}, "title": "Demo", "surface": "web"}}\n\nPress a button.`,
  )
  assert.equal(pinOf(pinned), id)
  assert.deepEqual(shapeOf(pinned), ["text", "pin", "text"])
  assert.equal(beforeOf(pinned), "Opening the screen.")
  assert.equal(afterOf(pinned), "Press a button.")

  // Every spelling of the pointer, fenced or bare.
  assert.equal(pinOf(readMessage(`\`\`\`json\n{"screen": {"block": "${id}"}}\n\`\`\``)), id)
  assert.equal(pinOf(readMessage(`{"screen": "${id}"}`)), id)

  // Components always win: a composed interface is never read as a pointer.
  const composed = readMessage(
    `{"screen": {"components": [{"id": "a", "type": "text", "text": "${id}"}]}}`,
  )
  assert.deepEqual(shapeOf(composed), ["card"])

  // An envelope naming nothing is not an interface; words stay words.
  assert.deepEqual(shapeOf(readMessage('{"screen": {"title": "nothing here"}}')), ["text"])
})

test("an act that writes what the data already held says so, and is never swallowed", () => {
  // The live-tape question: two identical "green" cards in a row. The
  // record proved two separate presses (the first was already dequeued
  // when the second arrived), and the second changed nothing — yet the
  // model answered it with a duplicate card. The surface states the fact;
  // swallowing the act would eat a button that means "again".
  assert.equal(writesNothing({ color: "green" }, { color: "green" }), true)
  assert.equal(writesNothing({ color: "green" }, { color: "blue" }), false)
  assert.equal(writesNothing({}, { pressed: true }), false)
  assert.equal(writesNothing({ form: { a: 1, b: 2 } }, { form: { a: 1 } }), true)
  assert.equal(writesNothing({ form: { a: 1 } }, { form: { a: 2 } }), false)
})

test("a control writes where it says it writes — including a path declared inside its action", () => {
  // The live tape's shape: {"action": {"path": "/topic"}} — the destination
  // written where the intent is written. Reading only component.path would
  // have landed the answer at the component id and left the model's own
  // data model empty forever.
  const spec = readSpec({
    screen: {
      components: [{ id: "actions", type: "choice", action: { path: "/topic" }, options: [] }],
    },
  } as never)!
  const control = spec.components[0]!
  assert.equal(pathOf(control), "/topic")
  // One grammar for writing and reading: the value lands where ${/topic}
  // and {"path": "/topic"} look for it, never under a raw "/topic" key.
  assert.deepEqual(actionOf(control, "card", "choose"), {
    name: "choose",
    component: "actions",
    data: { topic: "card" },
  })
  const nested = readSpec({
    screen: { components: [{ id: "f", type: "choice", path: "/form/city", options: [] }] },
  } as never)!.components[0]!
  assert.deepEqual(actionOf(nested, "Riga", "choose")?.data, { form: { city: "Riga" } })
})

test("a component nobody points at still renders: an interface never loses a part in silence", () => {
  // The live-tape class: the model left its name field out of the root's
  // children. The field vanished, and the model spent two turns telling the
  // user to type into something that was not on screen.
  const spec = readSpec({
    screen: {
      root: "main",
      components: [
        { id: "main", type: "column", children: ["title"] },
        { id: "title", type: "text", text: "hi" },
        { id: "name", type: "field", label: "your name" },
      ],
    },
  } as never)!
  const claimed = new Set<string>([spec.root])
  for (const component of spec.components) {
    const children = component["children"]
    if (Array.isArray(children)) for (const child of children) claimed.add(String(child))
  }
  const orphans = spec.components.filter((component) => !claimed.has(component.id))
  assert.deepEqual(orphans.map((component) => component.id), ["name"])
})

test("a control writes into the card; only a sending one travels", () => {
  // The class: a card with several inputs woke the model on the FIRST
  // checkbox, and the reply superseded the card while the user was still
  // filling it. The consensus answer, adopted: inputs bind to the data
  // model, and only an explicit act notifies the agent.
  const form = readSpec({
    screen: {
      components: [
        { id: "main", type: "column", children: ["name", "mood", "go"] },
        { id: "name", type: "field", label: "your name" },
        { id: "mood", type: "choice", options: [{ value: "ok", label: "ok" }] },
        { id: "go", type: "button", label: "send", action: { name: "submit" } },
      ],
    },
  } as never)!
  const by = (id: string) => form.components.find((component) => component.id === id)!
  assert.equal(sends(by("mood")), false, "a plain choice only writes")
  assert.equal(sends(by("go")), true, "a button always sends")
  assert.equal(sends(by("name")), true, "a field sends when submitted")
  assert.equal(specHasSender(form), true)

  // A named action makes any control a sender: the quick-reply shape.
  const quick = readSpec({
    screen: {
      components: [{ id: "opts", type: "choice", action: { name: "pick" }, options: [] }],
    },
  } as never)!
  assert.equal(sends(quick.components[0]!), true)
  // A destination is not an intent.
  const destination = readSpec({
    screen: { components: [{ id: "opts", type: "choice", action: { path: "/topic" }, options: [] }] },
  } as never)!
  assert.equal(sends(destination.components[0]!), false)
  // …but a card where nothing can send would be a dead end.
  assert.equal(specHasSender(destination), false)
})

test("a button writes the value its action declares, and true when it declares none", () => {
  const spec = readSpec({
    screen: {
      components: [
        { id: "go", type: "button", label: "go", action: { path: "/submitted", value: "sent" } },
        { id: "plain", type: "button", label: "ok" },
      ],
    },
  } as never)!
  const declared = spec.components[0]!
  const action = declared["action"] as { [k: string]: unknown }
  assert.deepEqual(actionOf(declared, action["value"] as never, "press")?.data, { submitted: "sent" })
  assert.deepEqual(actionOf(spec.components[1]!, true, "press")?.data, { plain: true })
})

test("a revision stands at its own place, shares its card's identity, and history takes no acts", () => {
  // The law the canon and the record agree on: a chat reads as a log, so
  // an interface that rewrites itself higher up hides what the user chose
  // two steps ago. `at` carries IDENTITY, never position — every revision
  // draws where it was written, the live one takes acts, and a replaced
  // one keeps showing what stood there.
  const first = `sha256:${"1".repeat(64)}`
  const second = `sha256:${"2".repeat(64)}`
  const act = `sha256:${"3".repeat(64)}`
  const spec = (at?: string): string =>
    JSON.stringify({
      screen: {
        ...(at === undefined ? {} : { at }),
        components: [{ id: "opts", type: "choice", options: [{ value: "yes", label: "Yes" }] }],
      },
    })
  const message = (id: string, text: string) => ({
    id,
    type: "message",
    provenance: { kind: "llm", data: {} },
    payload: { role: "assistant", parts: [{ kind: "text", text }] },
  })
  const page = {
    head: { name: "main", tip: second, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      message(first, spec()),
      {
        id: act,
        type: "message",
        provenance: { kind: "adapter", data: { adapter: "screen" } },
        payload: {
          role: "user",
          parts: [{ kind: "json", value: { screen: { block: first }, event: { name: "choose", data: { opts: "yes" } } } }],
        },
      },
      message(second, `Starting over.\n\n${spec(first)}`),
    ],
    linked: {},
  }
  const screens = buildFeed(page as never, "chat").filter((item) => item.kind === "screen")
  assert.equal(screens.length, 2, "each revision stands where it was written")
  const [older, newer] = screens as [Screen, Screen]
  assert.equal(older.block, first)
  assert.equal(newer.block, first, "a revision shares the identity of the card it replaces")
  assert.equal(older.superseded, true, "the replaced revision is history")
  assert.equal(newer.superseded, undefined, "the newest revision is the live one")
  // Each revision holds the acts it received while it was live: the older
  // one keeps the choice, the fresh one starts clean instead of being
  // overwritten by yesterday.
  assert.deepEqual(older.view.kind === "spec" ? older.view.data : {}, { opts: "yes" })
  assert.deepEqual(newer.view.kind === "spec" ? newer.view.data : {}, {})
})

test("every feed row is anchored: a derived row carries the block it came from", () => {
  // The class, paid for twice: the chronology is claimed per BLOCK, so a
  // row whose id is not a block id must name its source or it claims a
  // fresh place and drifts to the tail on the next full read. It hit the
  // screen chip first, then the words standing after an inline card — the
  // model's closing line jumped past three later messages.
  const id = `sha256:${"a".repeat(64)}`
  const page = {
    head: { name: "main", tip: id, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id,
        type: "message",
        provenance: { kind: "llm", data: {} },
        payload: {
          role: "assistant",
          parts: [
            {
              kind: "text",
              text:
                'Before it.\n\n```json\n{"screen":{"components":[{"id":"r","type":"text","text":"hi"}]}}\n```\n\nAfter it.',
            },
          ],
        },
      },
    ],
    linked: {},
  }
  const feed = buildFeed(page as never, "chat")
  assert.deepEqual(
    feed.map((item) => item.kind),
    ["bubble", "screen", "bubble"],
  )
  const blocks = new Set(page.trajectory.map((b) => b.id))
  for (const item of feed) {
    const anchored = blocks.has(item.id) || ("source" in item && typeof item.source === "string" && blocks.has(item.source))
    assert.ok(anchored, `feed row ${item.kind} ${item.id} has no anchor in the trajectory`)
  }
})

test("a page's act arrives whole: the name beside everything the page sent with it", () => {
  // The live-tape class: the page posted {event: "increment", count: 3,
  // flag: false} and the reader delivered the bare string "increment" —
  // truthful-looking, payload gone. The model then spent turns debugging a
  // page that was correct.
  assert.deepEqual(readPageEvent({ event: "increment", count: 3, flag: false }), {
    name: "increment",
    count: 3,
    flag: false,
  })
  // The other natural shape: the event IS the object.
  assert.deepEqual(readPageEvent({ event: { name: "choose", value: "yes" } }), { name: "choose", value: "yes" })
  // Siblings of an object event are payload too — nothing is dropped.
  assert.deepEqual(readPageEvent({ event: { name: "tick" }, at: 7 }), { name: "tick", at: 7 })
  // The gate holds: a page's other chatter never wakes the machine.
  assert.equal(readPageEvent({ hello: "world" }), undefined)
  assert.equal(readPageEvent("increment"), undefined)
  assert.equal(readPageEvent(undefined), undefined)
})

test("an act names its action, its control and the value it wrote", () => {
  const spec = readSpec(QUESTION as never)!
  const choice = spec.components.find((c) => c.id === "opts")!
  assert.deepEqual(actionOf(choice, "yes", "act"), { name: "deploy", component: "opts", data: { opts: "yes" } })
  // A control with no action of its own still speaks with the lane's name.
  const bare = spec.components.find((c) => c.id === "ask")!
  assert.deepEqual(actionOf(bare, 1, "act"), { name: "act", component: "ask", data: { ask: 1 } })
})

test("the layout never moves: what has settled stays settled, character by character", () => {
  // The live class this kills: a message streamed with its whole answer in
  // one bubble and the card dead beneath it, and the moment generation
  // finished the words after the card jumped to the card's other side.
  // Two readers meant two layouts; one reader must also mean ONE layout at
  // every prefix, so the only motion a viewer ever sees is text arriving.
  // The message carries every lane at once: a card, the page road, and a
  // late second envelope — the sharpest test, because every rule that
  // answers the second one (the last wins, two make a discussion) moves a
  // card the viewer is already reading.
  const message =
    'Here is your order.\n\n{"screen": {"root": "r", "components": [{"id": "r", "type": "text", "text": "hi"}]}}\n\nAnd the receipt:\n\n```html screen\n<!doctype html>\n<h1>Receipt</h1>\n```\n\nPress confirm. The shape, for reference:\n\n```json\n{"screen": {"root": "x", "components": [{"id": "x", "type": "text", "text": "…"}]}}\n```'
  const settled = readMessage(message)
  assert.deepEqual(shapeOf(settled), ["text", "card", "text", "page", "text"])

  /** Growth, the only motion allowed: everything already drawn stands
   * unchanged, and the last words may gain characters. */
  const grew = (was: readonly Segment[], now: readonly Segment[]): string | undefined => {
    if (now.length < was.length) return `a segment disappeared (${String(was.length)} -> ${String(now.length)})`
    for (let at = 0; at < was.length; at += 1) {
      const older = was[at]!
      const newer = now[at]!
      const tail = at === was.length - 1
      if (tail && older.kind === "text" && newer.kind === "text") {
        if (!newer.text.startsWith(older.text)) return `the last words were rewritten at segment ${String(at)}`
        continue
      }
      if (JSON.stringify(older) !== JSON.stringify(newer)) return `segment ${String(at)} changed under the viewer`
    }
    return undefined
  }

  let was: readonly Segment[] = []
  for (let cut = 1; cut <= message.length; cut += 1) {
    const now = readMessage(message.slice(0, cut)).segments
    const complaint = grew(was, now)
    assert.equal(complaint, undefined, `${complaint ?? ""} at ${String(cut)}: ${JSON.stringify(message.slice(0, cut))}`)
    was = now
  }
  assert.deepEqual(was, settled.segments)
  assert.deepEqual(proseOf(settled)[0], "Here is your order.")
})

test("a page written between two paragraphs stands between them", () => {
  // The settled shape of the road the marked fence opens: the machine
  // lands the document as a blob part at the place it was written, and the
  // feed must draw the parts IN ORDER. A projection that flattens parts
  // first can only put every screen above the words it was written under.
  const blob = `sha256:${"d".repeat(64)}`
  const message = `sha256:${"e".repeat(64)}`
  const page = {
    head: { name: "main", tip: message, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: message,
        type: "message",
        provenance: { kind: "llm" },
        payload: {
          role: "assistant",
          parts: [
            { kind: "text", text: "Here is the receipt:" },
            { kind: "block", block: blob },
            { kind: "text", text: "Tell me if anything is off." },
          ],
        },
      },
    ],
    linked: { [blob]: { id: blob, type: "blob", payload: { mediaType: "text/html", size: 120 }, provenance: {} } },
  }
  const feed = buildFeed(page as never, "chat")
  assert.deepEqual(
    feed.map((row) => (row.kind === "bubble" ? `words:${row.text}` : `${row.kind}:${(row as Screen).view.kind}`)),
    ["words:Here is the receipt:", "screen:page", "words:Tell me if anything is off."],
  )
  // Every row still names the block it came from: the chronology is
  // claimed per block, and an unanchored row drifts to the feed's tail.
  assert.deepEqual(new Set(feed.map((row) => (row as { source?: string }).source)), new Set([message]))
})

test("a fence marker never flashes: the mark decides before anything is drawn", () => {
  // The live class: ```html arrives one token ahead of ` screen`, shows as
  // words, and vanishes when the mark lands. Nothing about a fence may be
  // drawn until its marker LINE is complete, because the line is what says
  // whether it is a page or source.
  const shapes = [
    "Words.\n\n```html screen\n<!doctype html>\n<h1>x</h1>\n```\n\nAfter.",
    "Words.\n\n```json screen\n{\"components\": [{\"id\": \"a\", \"type\": \"text\", \"text\": \"hi\"}]}\n```\n\nAfter.",
    "Words.\n\n```json\n{\"screen\": {\"components\": [{\"id\": \"a\", \"type\": \"text\", \"text\": \"hi\"}]}}\n```\n\nAfter.",
  ]
  for (const text of shapes) {
    for (let cut = 1; cut <= text.length; cut += 1) {
      const drawn = readMessage(text.slice(0, cut))
        .segments.flatMap((segment) => (segment.kind === "text" ? [segment.text] : []))
        .join("\n")
      assert.doesNotMatch(drawn, /```/, `a fence marker stood in the chat at ${String(cut)}`)
    }
  }
  // Source the model is SHOWING keeps its marker: the mark is the whole
  // difference, and hiding an ordinary fence would hide what it is showing.
  const source = "Words.\n\n```html\n<!doctype html>\n```\n\nAfter."
  assert.match(readMessage(source).segments.map((s) => (s.kind === "text" ? s.text : "")).join(), /```html/)
})

test("a transient retires against what the RECORD keeps, not what the model streamed", () => {
  // The class this kills: the machine lifts a written page out of the text
  // as bytes, so the settled block no longer holds the string the surface
  // streamed. Comparing raw text left the finished message standing twice
  // — once as a stale transient, once as its own settled copy.
  const streamed = 'Here it is:\n\n```html screen\n<!doctype html>\n<h1>x</h1>\n```\n\nDone.'
  assert.equal(settledOf(streamed), "Here it is:\n\n\nDone.")
  // What the machine stores IS this projection: the same splitter, the
  // same runs, joined the way the feed joins text parts.
  const stored = splitWrittenScreens(streamed)
    .flatMap((run) => (run.kind === "text" ? [run.text] : []))
    .join("\n")
  assert.equal(settledOf(streamed), stored)
  // A message with no page settles as itself: the old equality still holds.
  assert.equal(settledOf("just words"), "just words")
})

test("a sending control reports the form as the card STANDS, not only what was touched", () => {
  // The live-tape class: the user typed a name into one field and pressed
  // Enter; the act carried {name} alone, while the surface's own promise
  // says a sending control carries the whole form. The model believed the
  // promise and told the user the untouched controls had come along —
  // a falsehood the record disproves. What the card shows, the act reports.
  const spec = readSpec({
    screen: {
      root: "col",
      data: { name: "", service: "chat", feedback: "" },
      components: [
        { id: "col", type: "column", children: ["name_field", "send"] },
        { id: "name_field", type: "field", label: "Your name?", path: "/name" },
        { id: "send", type: "button", label: "Send", action: { name: "submit" } },
      ],
    },
  } as never)!
  const field = spec.components.find((component) => component.id === "name_field")!
  // The card stands with its own data; the user typed into one field.
  const shown = { ...spec.data, name: "Costa Al" }
  assert.deepEqual(actAt(field, "Costa Al", "submit", shown), {
    name: "submit",
    component: "name_field",
    data: { name: "Costa Al", service: "chat", feedback: "" },
  })
  // The control's own write WINS over the standing value: the act reports
  // what the press did, not what the card held a moment earlier.
  assert.deepEqual(actAt(field, "Ada", "submit", shown)?.data, { name: "Ada", service: "chat", feedback: "" })
})

test("an expression that names nothing renders as nothing, never as the whole state", () => {
  // The live-tape class: explaining its own syntax, the model wrote
  // "bindings and ${...} are read from the data object" — and the card
  // printed the ENTIRE data model into the middle of that sentence,
  // because dots-only reduced to the same empty path as ${data}.
  const data = { name: "", service: "chat", options: ["chat", "voice"] }
  assert.equal(interpolate("bindings and ${...} are read from data", data), "bindings and  are read from data")
  assert.equal(interpolate("${}", data), "")
  assert.equal(interpolate("a ${.} b", data), "a  b")
  // The whole state keeps its TWO spellings, and only those.
  assert.equal(interpolate("${data}", data), JSON.stringify(data))
  assert.equal(interpolate("${$}", data), JSON.stringify(data))
  assert.equal(interpolate("${data.service}", data), "chat")
})

test("a data-only envelope writes into the card it names and draws nothing itself", () => {
  // The published shape keeps the data model as its own thing so an update
  // need not re-send the tree; this is the author's half of the fold the
  // user's acts already drive. It is machinery, never chat text.
  const card = `sha256:${"1".repeat(64)}`
  const patch = readPatch({ screen: { at: card, data: { total: 42 } } } as never)
  assert.deepEqual(patch, { at: card, data: { total: 42 } })
  // Components always win: an envelope that composes is a card, not a
  // write into one.
  assert.equal(
    readPatch({ screen: { at: card, data: { a: 1 }, components: [{ id: "a", type: "text" }] } } as never),
    undefined,
  )
  // A write with nobody to write to is not a patch; a pin is not one either.
  assert.equal(readPatch({ screen: { data: { a: 1 } } } as never), undefined)
  assert.equal(readPatch({ screen: { block: card } } as never), undefined)

  // In a message it stands as its own segment and draws no words.
  const view = readMessage(`Updating the total.\n\n{"screen": {"at": "${card}", "data": {"total": 42}}}\n\nDone.`)
  assert.deepEqual(shapeOf(view), ["text", "patch", "text"])
  assert.deepEqual(proseOf(view), ["Updating the total.", "Done."])
})

test("a card written into shows the write, and later revisions keep their own state", () => {
  // The loop this closes: a screen updates itself without spending a turn.
  // The write folds through the SAME span the user's acts fold through —
  // one state, one path — so a replaced revision keeps what stood there.
  const first = `sha256:${"2".repeat(64)}`
  const spec = {
    screen: {
      root: "r",
      data: { total: 0 },
      components: [{ id: "r", type: "text", text: "total: ${data.total}" }],
    },
  }
  const page = {
    head: { name: "main", tip: `sha256:${"4".repeat(64)}`, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: first,
        type: "message",
        provenance: { kind: "llm" },
        payload: { role: "assistant", parts: [{ kind: "text", text: JSON.stringify(spec) }] },
      },
      {
        id: `sha256:${"3".repeat(64)}`,
        type: "message",
        provenance: { kind: "machine" },
        payload: {
          role: "tool_result",
          call: `sha256:${"9".repeat(64)}`,
          status: "ok",
          parts: [{ kind: "json", value: { screen: { at: first, data: { total: 42 } } } }],
        },
      },
    ],
    linked: {},
  }
  const feed = buildFeed(page as never, "chat")
  const rows = feed.filter((row): row is Screen => row.kind === "screen")
  assert.equal(rows.length, 1, "a write draws no row of its own")
  assert.deepEqual(rows[0]!.view.kind === "spec" ? rows[0]!.view.data : undefined, { total: 42 })
})

test("a Head wears the screen its ref pins, and its newest one when nothing is pinned", () => {
  // Late binding, applied to display: re-pointing `screen/<head>` IS the
  // update, so an old screen can be brought back and a fresh one shown
  // without either becoming a new record. The default stays derived — a
  // Head with no pin wears the newest screen it holds.
  const older = `sha256:${"5".repeat(64)}`
  const newer = `sha256:${"6".repeat(64)}`
  const message = `sha256:${"7".repeat(64)}`
  const blob = (size: number) => ({ type: "blob", payload: { mediaType: "text/html", size }, provenance: {} })
  const page = {
    head: { name: "main", tip: message, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: message,
        type: "message",
        provenance: { kind: "llm" },
        payload: {
          role: "assistant",
          parts: [
            { kind: "block", block: older },
            { kind: "block", block: newer },
          ],
        },
      },
    ],
    linked: { [older]: { id: older, ...blob(10) }, [newer]: { id: newer, ...blob(20) } },
  }
  assert.equal(faceOf(page as never)?.block, newer, "with no pin, the newest screen is the face")
  assert.equal(faceOf({ ...page, face: older } as never)?.block, older, "the pin decides")
  // A pin at something that is not a screen is not a face: the surface
  // falls back to what it can actually render instead of showing nothing.
  assert.equal(faceOf({ ...page, face: message } as never)?.block, newer)
})

test("a control may ask for a tool by name, and the ask travels with the act", () => {
  // The dispatch road from the card lane: the act names the tool, the
  // machine runs it with no pass, and the card is written into by the
  // tool's own answer. A control with no `call` is the ordinary act that
  // wakes the model, exactly as before.
  const spec = readSpec({
    screen: {
      components: [
        { id: "bump", type: "button", label: "+1", action: { name: "bump", call: "counter", args: { by: 1 } } },
        { id: "ask", type: "button", label: "Ask", action: { name: "ask" } },
      ],
    },
  } as never)!
  const dispatching = spec.components.find((component) => component.id === "bump")!
  assert.deepEqual(actAt(dispatching, true, "act", { total: 1 }), {
    name: "bump",
    component: "bump",
    data: { total: 1, bump: true },
    call: "counter",
    args: { by: 1 },
  })
  // No call named: the act stays the model's to answer.
  const plain = spec.components.find((component) => component.id === "ask")!
  assert.equal(actAt(plain, true, "act", {})?.call, undefined)
  assert.equal(actAt(plain, true, "act", {})?.args, undefined)
})

test("a fence whose info carries words is still the fence it is", () => {
  // The same live-tape class, from the surface's side: the model wrote
  // ```json screen around its card. The mark belongs to the machine's byte
  // road; the surface must still read the interface it wraps, and none of
  // the fence's own rubble may stand in the chat around it.
  const spec = '{"screen": {"components": [{"id": "a", "type": "text", "text": "hi"}]}}'
  const view = readMessage(`Here:\n\n\`\`\`json screen\n${spec}\n\`\`\`\n\nDone.`)
  assert.deepEqual(shapeOf(view), ["text", "card", "text"])
  assert.deepEqual(proseOf(view), ["Here:", "Done."])
  // A data-only envelope in the same wrapper reads the same way.
  const card = `sha256:${"8".repeat(64)}`
  const written = readMessage(`\`\`\`json screen\n{"screen": {"at": "${card}", "data": {"n": 1}}}\n\`\`\``)
  assert.deepEqual(shapeOf(written), ["patch"])
})

test("a fence that DECLARED itself an interface needs no envelope inside it", () => {
  // The live-tape class, the deepest cut of it: the words said "a card,
  // right here in the chat" and a page of raw JSON opened in the pane.
  // The model had marked its fence — the declaration — and then written
  // the spec's BODY, because the fence had already said what it was. A
  // reader that demands the envelope key on top of the declaration is
  // asking for the same fact twice, and a model will say it once.
  const bare = `\`\`\`json screen
{"root": {"id": "root", "type": "column", "children": [
  {"id": "title", "type": "text", "text": "Demo"},
  {"id": "send", "type": "button", "label": "Send", "action": {"name": "submit"}}
]}, "data": {"lang": "ru"}}
\`\`\``
  const view = readMessage(`Here it is.\n\n${bare}\n\nPress it.`)
  assert.deepEqual(shapeOf(view), ["text", "card", "text"])
  const card = cardOf(view)!
  // The whole tree stood under `root` with no list beside it: hoisting
  // flattens it exactly as it flattens nested children anywhere else.
  assert.equal(card.root, "root")
  assert.deepEqual(card.components.map((component) => component.id).sort(), ["root", "send", "title"])
  assert.deepEqual(card.data, { lang: "ru" })

  // The same body WITHOUT the declaration is JSON the model is showing.
  assert.deepEqual(shapeOf(readMessage(bare.replace("```json screen", "```json"))), ["text"])
  // And the envelope still reads inside a declared fence: one road, both
  // spellings, because the declaration adds to the reading, never replaces it.
  const wrapped = '```screen\n{"screen": {"components": [{"id": "a", "type": "text", "text": "hi"}]}}\n```'
  assert.deepEqual(shapeOf(readMessage(wrapped)), ["card"])
  // A declared fence holding something that is no interface at all stays
  // words: a declaration cannot make a card out of what has no components.
  assert.deepEqual(shapeOf(readMessage('```json screen\n{"title": "nothing here"}\n```')), ["text"])
})

test("a declared interface that is not valid JSON shows a gap, never its own source", () => {
  // The live-tape class: one stray `}` in a card, and the whole envelope
  // printed into the chat as words under a sentence that promised an
  // interface. The fence declared what it was; a body that cannot parse is
  // a broken promise, and the source of it is machinery either way.
  const broken =
    '```json screen\n{"screen":{"components":[{"id":"a","type":"text","text":"hi"}},{"id":"b","type":"button"}]}}\n```'
  const view = readMessage(`Here is the card.\n\n${broken}\n\nPress it.`)
  assert.deepEqual(shapeOf(view), ["text", "unreadable", "text"])
  assert.deepEqual(proseOf(view), ["Here is the card.", "Press it."])
  assert.doesNotMatch(proseOf(view).join("\n"), /components/, "no machinery stands in the chat")

  // An UNDECLARED fence promised nothing: broken JSON there is source the
  // model was showing, and it stays exactly as written.
  const source = "look:\n```json\n{oops\n```"
  assert.deepEqual(shapeOf(readMessage(source)), ["text"])
  // A declared fence whose body PARSES but composes nothing is not this
  // class: the machine judges syntax, and what it cannot report the
  // surface does not claim.
  assert.deepEqual(shapeOf(readMessage('```json screen\n{"title": "nothing here"}\n```')), ["text"])
})

test("a short block id names the block, not the scheme every block shares", () => {
  // The live-tape class: a screen chip read "sha256:6" — eight characters
  // of which seven are the same for every block that ever existed.
  assert.equal(short(`sha256:${"6349770123456789".padEnd(64, "0")}`), "63497701")
  // No scheme, no harm: an id that carries none is shortened as it stands.
  assert.equal(short("0123456789abcdef"), "01234567")
})

test("the surface reports what it could not draw, in facts, once per block", () => {
  // The half the machine cannot judge: JSON that parses perfectly and
  // still leaves a hole on screen. A live tape spent a turn on a line that
  // rendered empty and never learned why; another wrote a component type
  // this display has never drawn. The author is the only one who can mend
  // an interface and the only one who cannot see it.
  const message = `sha256:${"a".repeat(64)}`
  const spec = {
    screen: {
      root: "col",
      data: { name: "Ada" },
      components: [
        { id: "col", type: "column", children: ["hi", "gauge", "ghost"] },
        { id: "hi", type: "text", text: "Hello, ${data.nobody}!" },
        { id: "gauge", type: "gauge", value: 3 },
      ],
    },
  }
  const page = {
    head: { name: "main", tip: message, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: message,
        type: "message",
        provenance: { kind: "llm" },
        payload: { role: "assistant", parts: [{ kind: "text", text: JSON.stringify(spec) }] },
      },
    ],
    linked: {},
  }
  const [undrawn] = undrawnOf(page as never, { draws: ["column", "text", "button"], presses: ["button"], nests: ["column"] })
  assert.equal(undrawn?.block, message, "the report names the block whose author must mend it")
  const facts = (undrawn?.facts ?? []).join("\n")
  // Facts in the words of the thing that failed — no advice, no scolding.
  assert.match(facts, /"gauge" has type "gauge", which this surface does not draw/)
  assert.match(facts, /"col" points at "ghost", which is not in this interface/)
  assert.match(facts, /in "hi", \$\{data\.nobody\} rendered nothing/, "the exact binding is named back")
  // And WHERE it stopped, in the words of what was standing there: a fact
  // that names only the symptom invites a wrong diagnosis. A live tape
  // reported an empty ${JSON.stringify(data.entries.length)} and its
  // author concluded the surface cannot expand JSON.stringify — when the
  // truth was that "length" is not a key in a list.
  assert.match(facts, /"nobody" is not there; the data holds "name"/)

  // An interface this surface draws whole is nobody's business to report.
  const clean = {
    screen: { components: [{ id: "a", type: "text", text: "Hello, ${data.name}!" }], data: { name: "Ada" } },
  }
  const quiet = {
    ...page,
    trajectory: [
      {
        ...page.trajectory[0]!,
        payload: { role: "assistant", parts: [{ kind: "text", text: JSON.stringify(clean) }] },
      },
    ],
  }
  assert.deepEqual(undrawnOf(quiet as never, { draws: ["text"], presses: ["button"], nests: ["column"] }), [])

  // HISTORY is not reported: a revision its author already replaced takes
  // no presses and needs no mending — waking the model about it would be
  // noise about a card nobody can touch.
  const revised = {
    ...page,
    trajectory: [
      ...page.trajectory,
      {
        id: `sha256:${"c".repeat(64)}`,
        type: "message",
        provenance: { kind: "llm" },
        payload: {
          role: "assistant",
          parts: [
            {
              kind: "text",
              text: JSON.stringify({
                screen: { at: message, components: [{ id: "a", type: "text", text: "fixed" }] },
              }),
            },
          ],
        },
      },
    ],
  }
  assert.deepEqual(undrawnOf(revised as never, { draws: ["column", "text", "button"], presses: ["button"], nests: ["column"] }), [])

  // Said once: the record itself remembers, so a reload never repeats it.
  const answered = {
    ...page,
    trajectory: [
      ...page.trajectory,
      {
        id: `sha256:${"b".repeat(64)}`,
        type: "message",
        provenance: { kind: "adapter", data: { adapter: "screen" } },
        payload: {
          role: "user",
          parts: [{ kind: "json", value: { screen: { block: message }, fault: { code: "interface_undrawn" } } }],
        },
      },
    ],
  }
  assert.ok(reportedOnRecord(answered as never).screens.has(message))
  assert.ok(!reportedOnRecord(page as never).screens.has(message))
})

test("a dead end is drawn and still not what its author meant, and the surface says so", () => {
  // Lawful, rendered, useless: an action on something this display never
  // makes pressable, children under something that draws none, a choice
  // with nothing to choose. Each is a silence the author cannot see —
  // the interface looks fine and does nothing.
  const message = `sha256:${"d".repeat(64)}`
  const spec = {
    screen: {
      root: "col",
      components: [
        { id: "col", type: "column", children: ["clickme", "empty", "nested"] },
        { id: "clickme", type: "text", text: "Press here", action: { name: "go" } },
        { id: "empty", type: "choice", options: [] },
        { id: "nested", type: "text", text: "parent?", children: ["clickme"] },
      ],
    },
  }
  const page = {
    head: { name: "main", tip: message, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: message,
        type: "message",
        provenance: { kind: "llm" },
        payload: { role: "assistant", parts: [{ kind: "text", text: JSON.stringify(spec) }] },
      },
    ],
    linked: {},
  }
  const display = { draws: ["column", "text", "choice"], presses: ["button", "choice", "field"], nests: ["column", "row"] }
  const facts = (undrawnOf(page as never, display)[0]?.facts ?? []).join("\n")
  assert.match(facts, /"clickme" of type "text" carries an action, and this surface wires no press on it/)
  assert.match(facts, /"empty" is a choice with no options/)
  assert.match(facts, /"nested" of type "text" carries children, which this surface draws none of/)

  // A type this display does not draw at all is ONE fact, not three: the
  // first says everything, and piling "it also carries an action" on top
  // is noise about a component that never appeared.
  const unknown = {
    screen: { components: [{ id: "g", type: "gauge", action: { name: "go" }, children: ["x"] }] },
  }
  const strange = {
    ...page,
    trajectory: [
      {
        ...page.trajectory[0]!,
        payload: { role: "assistant", parts: [{ kind: "text", text: JSON.stringify(unknown) }] },
      },
    ],
  }
  const only = undrawnOf(strange as never, display)[0]!.facts.filter((fact: string) => fact.includes('"g"'))
  assert.deepEqual(only, ['component "g" has type "gauge", which this surface does not draw'])

  // What the display DOES wire is nobody's business to report: a button
  // with an action and a column with children are exactly right.
  const fine = {
    screen: {
      root: "col",
      components: [
        { id: "col", type: "column", children: ["go"] },
        { id: "go", type: "button", label: "Go", action: { name: "go" } },
      ],
    },
  }
  const quiet = {
    ...page,
    trajectory: [
      {
        ...page.trajectory[0]!,
        payload: { role: "assistant", parts: [{ kind: "text", text: JSON.stringify(fine) }] },
      },
    ],
  }
  assert.deepEqual(undrawnOf(quiet as never, { ...display, draws: ["column", "button"] }), [])
})

test("an empty binding names where the path stopped, not merely that it did", () => {
  const data = { entries: [{ word: "hi" }], name: "", user: { city: "Riga" } }
  const reasonOf = (text: string): string => unresolved(text, data as never)[0]?.reason ?? ""
  // The live-tape case, exactly: a list has no "length" key here.
  assert.match(reasonOf("${JSON.stringify(data.entries.length)}"), /"entries" is a list, and "length" is not a key in it/)
  // A key that is simply absent says what IS there, so the author can see
  // the spelling it meant.
  assert.match(reasonOf("${data.total}"), /"total" is not there; the data holds "entries", "name", "user"/)
  assert.match(reasonOf("${user.zip}"), /"user.zip" is not there; "user" holds "city"/)
  // A key that is there and empty is not a missing key.
  assert.equal(reasonOf("${data.name}"), "it is empty")
  // And an expression that is no path at all says so plainly.
  assert.equal(reasonOf("${...}"), "it names no path at all")
})

test("a message whose words were ENTIRELY a screen still retires its preview", () => {
  // The live class: the model's whole message was one written screen, so
  // the settled block carries a blob part and NO text. The preview
  // compares itself against the words the record kept — and there were
  // none — so the pending chip stood beside its own landed one for good.
  const streamed = '```html screen\n<!doctype html>\n<h1>hi</h1>\n```'
  assert.equal(settledOf(streamed), "", "a message that was only a screen settles with no words")
  // The settled copy of such a message holds no text either: the two
  // agree, and a projection that drops empty texts can never pair them.
  const message = `sha256:${"e".repeat(64)}`
  const blob = `sha256:${"f".repeat(64)}`
  const page = {
    head: { name: "main", tip: message, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: message,
        type: "message",
        provenance: { kind: "llm" },
        payload: { role: "assistant", parts: [{ kind: "block", block: blob }] },
      },
    ],
    linked: { [blob]: { id: blob, type: "blob", payload: { mediaType: "text/html", size: 30 }, provenance: {} } },
  }
  assert.deepEqual(llmAssistantTexts(page as never), [], "there is nothing to pair the preview with")
  // So the machine's own word decides: a preview belongs to a RUNNING
  // pass, and this page says none is running.
  assert.equal(page.activity.busy, false)
})

test("the machine CARRIES the user's words onto the trajectory, and chat shows them", () => {
  // A user's message is enqueued as its own block and reaches the
  // trajectory inside a LANDING the machine writes — a record holding
  // nothing but a reference to it. Reading "machine-authored" as
  // "machinery" took the user's own greeting out of their chat: the law is
  // about whose WORDS a record carries, never who wrote it down.
  const said = `sha256:${"1".repeat(64)}`
  const landing = `sha256:${"2".repeat(64)}`
  const page = {
    head: { name: "main", tip: landing, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: landing,
        type: "message",
        provenance: { kind: "machine", data: { op: "land" } },
        payload: { role: "user", parts: [{ kind: "block", block: said }] },
      },
    ],
    linked: {
      [said]: {
        id: said,
        type: "message",
        provenance: { kind: "adapter", data: { adapter: "http" } },
        payload: { role: "user", parts: [{ kind: "text", text: "hello" }] },
      },
    },
  }
  const texts = buildFeed(page as never, "chat").flatMap((item) => (item.kind === "bubble" ? [item.text] : []))
  assert.deepEqual(texts, ["hello"], "the greeting the user typed stands in their own chat")
})

test("chat is what the user and the model said: a machine's report is trace", () => {
  // THE CLASS, off a live tape: the user pressed stop, and their transcript
  // grew a bubble holding the machine's own account of the interrupted pass
  // — a raw JSON object, in the user's own voice, in the middle of their
  // conversation. The machine reports INTO a line all the time: a fault a
  // page could not draw, the landing of an adapter's message, the account
  // of a pass that died. None of it is anybody speaking.
  const said = `sha256:${"1".repeat(64)}`
  const report = `sha256:${"2".repeat(64)}`
  const answer = `sha256:${"3".repeat(64)}`
  const page = {
    head: { name: "main", tip: answer, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: said,
        type: "message",
        provenance: { kind: "adapter", data: { adapter: "http" } },
        payload: { role: "user", parts: [{ kind: "text", text: "make a 3d game" }] },
      },
      {
        id: report,
        type: "message",
        provenance: { kind: "machine", data: { by: "retry" } },
        payload: {
          role: "user",
          parts: [{ kind: "json", value: { fault: { code: "llm_empty_output" }, mend: "take a SMALLER first step" } }],
        },
      },
      {
        id: answer,
        type: "message",
        provenance: { kind: "llm", data: {} },
        payload: { role: "assistant", parts: [{ kind: "text", text: "starting small" }] },
      },
    ],
    linked: {},
  }
  const chat = buildFeed(page as never, "chat")
  const texts = chat.flatMap((item) => (item.kind === "bubble" ? [item.text] : []))
  assert.deepEqual(texts, ["make a 3d game", "starting small"], "only what was actually said")
  assert.ok(!JSON.stringify(chat).includes("llm_empty_output"), "the machine's account never wears the user's voice")
  // Trace keeps every record: the account exists, and it is readable where
  // records are what is being read.
  assert.ok(JSON.stringify(buildFeed(page as never, "trace")).includes("llm_empty_output"))
})

test("a machine report wrapped in a landing is still the machine speaking", () => {
  // THE SAME CLASS, ONE WRAPPER DEEPER — and it came back on a live tape
  // hours after the first fix. Every enqueued record reaches the trajectory
  // inside a LANDING, so the machine's own report arrives carrying nothing
  // but a reference to itself. Judging the landing alone reads "carries
  // someone else's words" and prints the report anyway. The test follows
  // the carriage: a record stands for the words it ULTIMATELY holds.
  const said = `sha256:${"1".repeat(64)}`
  const report = `sha256:${"2".repeat(64)}`
  const landed = `sha256:${"3".repeat(64)}`
  const page = {
    head: { name: "main", tip: landed, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: said,
        type: "message",
        provenance: { kind: "machine", data: { op: "land" } },
        payload: { role: "user", parts: [{ kind: "block", block: `sha256:${"4".repeat(64)}` }] },
      },
      {
        id: landed,
        type: "message",
        provenance: { kind: "machine", data: { op: "land" } },
        payload: { role: "user", parts: [{ kind: "block", block: report }] },
      },
    ],
    linked: {
      [`sha256:${"4".repeat(64)}`]: {
        id: `sha256:${"4".repeat(64)}`,
        type: "message",
        provenance: { kind: "adapter", data: { adapter: "http" } },
        payload: { role: "user", parts: [{ kind: "text", text: "what the user typed" }] },
      },
      [report]: {
        id: report,
        type: "message",
        provenance: { kind: "machine", data: { op: "retry" } },
        payload: {
          role: "user",
          parts: [{ kind: "json", value: { fault: { code: "llm_empty_output" }, mend: "take a SMALLER first step" } }],
        },
      },
    },
  }
  const chat = JSON.stringify(buildFeed(page as never, "chat"))
  assert.ok(!chat.includes("llm_empty_output"), "the machine's account stays out, however deeply it is wrapped")
  assert.ok(!chat.includes("take a SMALLER first step"))
  // And the landing that carries the USER's words is untouched by the same
  // test: one law, both directions.
  assert.ok(chat.includes("what the user typed"), "a landing that carries the user still stands for them")
})

test("a page some name left is history: the ref fold supersedes its chip", () => {
  // THE LIVE TAPE: the model revised its game twice, re-pointing
  // screen/maze-full from the broken block to the fixed one — the record
  // held the identity all along — while the feed kept three equally live
  // chips, two of them versions the author had already replaced.
  const first = `sha256:${"1".repeat(64)}`
  const second = `sha256:${"2".repeat(64)}`
  const other = `sha256:${"3".repeat(64)}`
  const said = (id: string, at: string): object => ({
    id,
    type: "message",
    provenance: { kind: "llm", data: {} },
    payload: { role: "assistant", parts: [{ kind: "block", block: at }] },
  })
  const pointed = (id: string, name: string, at: string): object => ({
    id,
    type: "message",
    provenance: { kind: "machine", data: {} },
    payload: { role: "tool_result", call: `sha256:${"9".repeat(64)}`, status: "ok", ref: { name, block: at } },
  })
  const blob = (id: string): object => ({
    id,
    type: "blob",
    provenance: { kind: "machine", data: {} },
    payload: { mediaType: "text/html", size: 10 },
  })
  const page = {
    head: { name: "main", tip: other, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      said(`sha256:${"a".repeat(64)}`, first),
      pointed(`sha256:${"b".repeat(64)}`, "screen/game", first),
      said(`sha256:${"c".repeat(64)}`, second),
      pointed(`sha256:${"d".repeat(64)}`, "screen/game", second),
      said(`sha256:${"e".repeat(64)}`, other),
      pointed(`sha256:${"f".repeat(64)}`, "screen/other", other),
      // The SAME block one name left, another name still holds: history
      // under screen/game, current under screen/kept — it stays live.
      pointed(`sha256:${"0".repeat(63)}1`, "screen/kept", first),
    ],
    linked: { [first]: blob(first), [second]: blob(second), [other]: blob(other) },
  }
  const chips = buildFeed(page as never, "chat").filter((item) => item.kind === "screen") as Screen[]
  assert.deepEqual(
    chips.map((chip) => [chip.block, chip.superseded === true]),
    [
      [first, false],
      [second, false],
      [other, false],
    ],
    "a block current under ANY name stays live, whatever another name left behind",
  )
  // And with no second name holding it, the left block is history.
  const alone = { ...page, trajectory: page.trajectory.slice(0, 6) }
  const dimmed = buildFeed(alone as never, "chat").filter((item) => item.kind === "screen") as Screen[]
  assert.deepEqual(
    dimmed.map((chip) => [chip.block, chip.superseded === true]),
    [
      [first, true],
      [second, false],
      [other, false],
    ],
  )
})

test("the machine's own descriptor line, echoed, reads as the pin it plainly is", () => {
  // THE LIVE SESSION, twice: the model ended its answer with the very line
  // its window shows it for a blob — meaning "here is the screen" — and
  // the chat printed machinery as prose. Models copy what they see; a
  // projection of the system's own output is read as the act it means.
  const digest = `sha256:${"a".repeat(64)}`
  // The exact live shape: the closing bracket never arrived.
  const echoed = readMessage(`Fixed — the button works now.\n\n[blob block ${digest}: text/html, 12382 bytes — address this block id`)
  assert.deepEqual(echoed.segments, [
    { kind: "text", text: "Fixed — the button works now." },
    // The pin keeps its SOURCE words, so a claim the page cannot resolve
    // falls back to them instead of vanishing from the chat.
    { kind: "pin", block: digest, source: `[blob block ${digest}: text/html, 12382 bytes — address this block id` },
  ])
  // Closed, with words after it: the words keep their side.
  const closed = readMessage(`Done:\n[blob block ${digest}: text/html, 100 bytes — address this block id]\nEnjoy!`)
  assert.deepEqual(closed.segments, [
    { kind: "text", text: "Done:" },
    { kind: "pin", block: digest, source: `[blob block ${digest}: text/html, 100 bytes — address this block id]` },
    { kind: "text", text: "Enjoy!" },
  ])
  // A descriptor of anything but a page stays words: only the type the
  // line itself declares makes it a screen.
  const binary = readMessage(`Here: [blob block ${digest}: application/zip, 999 bytes]`)
  assert.ok(binary.segments.every((segment) => segment.kind === "text"))
  // After a claimed interface the echo is documentation, as every later
  // look-alike is.
  const documented = readMessage(
    `{"screen": {"components": [{"id": "a", "type": "text", "text": "hi"}]}}\n[blob block ${digest}: text/html, 5 bytes]`,
  )
  assert.deepEqual(
    documented.segments.map((segment) => segment.kind),
    ["card", "text"],
  )
})

test("an unnamed node is named, never dropped — and never takes its subtree with it", () => {
  // THE LIVE CARD, exactly: an HTML-shaped tree — sections and labels
  // without ids, controls with them. The reader dropped every unnamed node
  // WITH ITS WHOLE SUBTREE: the user saw two inputs where four sections
  // stood, the model was told nothing, and the spec had read
  // "successfully" smaller — the silent kind of loss.
  const spec = readSpec({
    screen: {
      root: {
        type: "column",
        children: [
          { type: "text", text: "🎮 Which game?", size: "title" },
          {
            type: "column",
            children: [
              { type: "text", text: "Genre" },
              { id: "genre", type: "choice", options: [{ value: "sandbox", label: "🏝️ Sandbox" }] },
            ],
          },
          {
            type: "column",
            children: [
              { type: "text", text: "Style" },
              { id: "style", type: "choice", options: [{ value: "lowpoly", label: "🔷 Low-poly" }] },
            ],
          },
          { id: "go", type: "button", label: "Go!", action: { name: "submit" } },
        ],
      },
      data: { genre: "", style: "" },
    },
  } as never)!
  // Every node survives: 1 root + 1 title + 2 sections + 2 labels + 2
  // choices + 1 button.
  assert.equal(spec.components.length, 9)
  // The named controls keep their own ids; the unnamed nodes are named.
  assert.ok(spec.components.some((c) => c.id === "genre"))
  assert.ok(spec.components.some((c) => c.id === "style"))
  const rooted = spec.components.find((c) => c.id === spec.root)!
  assert.equal(rooted["children"] !== undefined && (rooted["children"] as string[]).length, 4)
  // Minted names never collide with authored ones.
  const ids = spec.components.map((c) => c.id)
  assert.equal(new Set(ids).size, ids.length)
  // And the tree is fully wired: every child reference resolves.
  const known = new Set(ids)
  for (const component of spec.components) {
    for (const child of (component["children"] as string[] | undefined) ?? []) {
      assert.ok(known.has(child), `dangling child ${child}`)
    }
  }
})

test("a manifest is the screen: the face never opens a tree's entry naked", () => {
  // THE LIVE CASCADE: the model shipped a CORRECT two-file tree, and
  // the face resolver walked through the manifest to its entry blob and
  // opened /blobs/<html> — no directory, ./game.js dead — and the model
  // rebuilt a working tree three times fighting the glass.
  const html = `sha256:${"1".repeat(64)}`
  const js = `sha256:${"2".repeat(64)}`
  const manifest = `sha256:${"3".repeat(64)}`
  const page = {
    head: { name: "main", tip: `sha256:${"9".repeat(64)}`, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: `sha256:${"9".repeat(64)}`,
        type: "message",
        provenance: { kind: "llm", data: {} },
        payload: { role: "assistant", parts: [{ kind: "text", text: "here" }, { kind: "block", block: manifest }] },
      },
    ],
    linked: {
      [manifest]: {
        id: manifest,
        type: "message",
        provenance: { kind: "machine", data: { op: "tree" } },
        payload: {
          role: "assistant",
          parts: [
            { kind: "json", value: { tree: { "index.html": 0, "game.js": 1 } } },
            { kind: "block", block: html },
            { kind: "block", block: js },
          ],
        },
      },
      [html]: { id: html, type: "blob", provenance: { kind: "machine", data: {} }, payload: { mediaType: "text/html", size: 2514 } },
      [js]: { id: js, type: "blob", provenance: { kind: "machine", data: {} }, payload: { mediaType: "text/javascript", size: 21955 } },
    },
  }
  const face = newestScreenOf(page as never)!
  assert.equal(face.block, manifest, "the manifest is the screen")
  assert.equal(face.tree, true)
  assert.equal(face.label, "index.html")
})

test("a dispatched action's args resolve in the card's one binding language", () => {
  // THE LIVE CALL, verbatim: the button carried args {"genre":
  // "${data.genre}"} — the exact prior every other card property teaches —
  // and the surface shipped the literal dollar-strings to the tool.
  const act = actAt(
    {
      id: "go",
      type: "button",
      label: "Create",
      action: { name: "create", call: "make_game", args: { genre: "${data.genre}", nested: { style: "${data.style}" }, mode: "voxel" } },
    } as never,
    true,
    "go",
    { genre: "sandbox", style: "lowpoly" },
  )!
  assert.equal(act.call, "make_game")
  assert.deepEqual(act.args, { genre: "sandbox", nested: { style: "lowpoly" }, mode: "voxel" })
})

test("an echoed package projection reads as the pin of its manifest", () => {
  const manifest = `sha256:${"4".repeat(64)}`
  const echoed = readMessage(`Launching the updated game:\n\n[screen tree ${manifest} — entry index.html: index.html at=sha256:aa]`)
  assert.deepEqual(echoed.segments, [
    { kind: "text", text: "Launching the updated game:" },
    { kind: "pin", block: manifest, source: `[screen tree ${manifest} — entry index.html: index.html at=sha256:aa]` },
  ])
})
