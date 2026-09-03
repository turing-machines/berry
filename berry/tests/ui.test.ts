import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { BlockDraft } from "../memory/block.ts"
import { Payload } from "../memory/payload.ts"
import { Tree } from "../memory/tree.ts"
import type { Model, ModelResponse } from "../model/model.ts"
import { ContextCompiler, VIEW_REPORT_STANDING } from "../processor/compile.ts"
import { Processor as CoreProcessor } from "../processor/processor.ts"
import type { Address } from "../memory/address.ts"
import { Graph } from "../memory/graph.ts"
import { BerryServer } from "../server/server.ts"
import { injectPrelude, PRELUDE } from "../server/view.ts"
import { EXECUTABLE_WALL, SANDBOX_GRANTS, VIEW_EVENT_CAP, type SightPage, type TracePage, type WireBlock } from "../server/wire.ts"
import { World } from "../world/port.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"
import { buildFeed, foldSurfaces, transientSegments, viewEventsOf } from "../clients/app/src/feed.ts"
import { faultGate, reportOf } from "../clients/app/src/page-report.ts"
import { readUiState, writeUiState, DEFAULT_UI_STATE } from "../clients/app/src/ui-state.ts"
import { foldAnswers, readUi, readUiLive, uiSpecOf, viewActOf } from "../clients/app/src/ui-spec.ts"

/**
 * THE UI LANE: a generated interface is content, not a machine concept.
 * The fence reading and the act fold are the eye's; the machine's whole
 * contract is the act arrangement on ingress and the standing the
 * projection states on it.
 */

const MACHINE_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

const FENCE = (body: string): string => "```ui\n" + body + "\n```"

test("the fence reading lifts a declaration at its place; an unreadable one stays code and still spends its slot", () => {
  const text = [
    "before",
    FENCE('{"choice":{"ask":"Deploy?","options":["yes","no"]}}'),
    "between",
    FENCE("not json at all"),
    FENCE('{"form":{"ask":"Settings","fields":["host",{"name":"port","type":"number"}]}}'),
    "after",
  ].join("\n")
  const reading = readUi(text)
  assert.equal(reading.fences, 3)
  const kinds = reading.segments.map((held) => held.kind)
  assert.deepEqual(kinds, ["words", "control", "words", "control", "words"])
  const [, choice, unread, form] = reading.segments
  assert.ok(choice?.kind === "control" && choice.slot === 0 && choice.spec.kind === "choice")
  assert.deepEqual(choice.spec.options, [{ label: "yes", value: "yes" }, { label: "no", value: "no" }])
  // the broken fence stays in the words — the honest degrade — but its slot is spent
  assert.ok(unread?.kind === "words" && unread.text.includes("not json at all"))
  assert.ok(form?.kind === "control" && form.slot === 2 && form.spec.kind === "form")
  assert.deepEqual(form.spec.fields.map((held) => [held.name, held.type]), [["host", "text"], ["port", "number"]])
  assert.equal(form.spec.submit, "Submit")
  // slots thread across a message's several text parts
  assert.equal(readUi(FENCE('{"choice":{"options":["a"]}}'), 3).segments.find((held) => held.kind === "control")?.slot, 3)
})

test("the charitable readers: strings stand in, the legacy field spelling reads, unknown shapes fall away, nothing to draw reads as nothing", () => {
  assert.deepEqual(uiSpecOf({ choice: { options: [7, { label: "big", value: "b" }, {}] } }), {
    kind: "choice",
    ask: "",
    options: [{ label: "7", value: "7" }, { label: "big", value: "b" }],
  })
  assert.equal(uiSpecOf({ choice: { options: [] } }), undefined)
  assert.equal(uiSpecOf({ choice: { options: [{}] } }), undefined)
  const form = uiSpecOf({ form: { fields: [{ name: "pin", kind: "secret", lines: 40 }, { name: "note", lines: 3 }] } })
  assert.ok(form?.kind === "form")
  assert.deepEqual(form.fields.map((held) => [held.type, held.lines]), [["secret", 1], ["text", 3]])
  // the husk is strict where shape is identity: one key, and the key is the kind
  assert.equal(uiSpecOf({ choice: { options: ["a"] }, extra: 1 }), undefined)
  assert.equal(uiSpecOf({ card: "choice", options: ["a"] }), undefined)
  assert.deepEqual(uiSpecOf({ surface: { name: "dashboard", from: "#abcdefabcdef" } }), { kind: "surface", name: "dashboard", from: "#abcdefabcdef" })
  assert.deepEqual(uiSpecOf({ surface: { name: "dashboard", from: null } }), { kind: "surface", name: "dashboard", from: null })
  assert.equal(uiSpecOf({ surface: { name: "", from: null } }), undefined)
  assert.equal(uiSpecOf({ surface: { name: "x", from: 4 } }), undefined)
})

test("the streaming reading: the user meets the control, never the streaming declaration", () => {
  const closed = FENCE('{"choice":{"options":["a"]}}')
  assert.deepEqual(readUiLive(`${closed}\nand words`).segments.map((held) => held.kind), ["control", "words"])
  // an open fence stays unseen until it closes
  assert.deepEqual(readUiLive('words\n```ui\n{"choice":').segments, [{ kind: "words", text: "words" }])
  // a tail line still typing its way into the opener hides too
  assert.deepEqual(readUiLive("words\n``").segments, [{ kind: "words", text: "words" }])
  // the same backticks ending an open fence are its closer arriving
  assert.equal(readUiLive('```ui\n{"choice":{"options":["a"]}}\n```').segments[0]?.kind, "control")
  // the transient's control is inert by construction: no block, no act road
  const segments = transientSegments(`${closed}\nstill talking`)
  assert.ok(segments[0]?.kind === "ui" && segments[0].view === undefined)
})

test("the fold: the latest answer of each kind stands, and a fault is not an answer", () => {
  assert.deepEqual(foldAnswers([{ choice: "a" }, { form: { x: 1 } }, { choice: "b" }, "noise", null]), { choice: "b", form: { x: 1 } })
  assert.deepEqual(foldAnswers([]), {})
})

test("the feed lifts the fence with its act identity, folds the landed answers, and draws the act as work chrome", () => {
  const decl = `sha256:${"a".repeat(64)}`
  const output: WireBlock = {
    id: "out1",
    parents: [decl],
    provenance: "model",
    body: {
      kind: "output",
      status: "completed",
      items: [{ kind: "text", text: `pick:\n${FENCE('{"choice":{"ask":"Deploy?","options":["yes","no"]}}')}\ntail\nsurfaces:\n${FENCE(`{"surface":{"name":"dash","from":"#${decl.slice(7, 19)}"}}`)}` }],
    },
  }
  const act: WireBlock = {
    id: "act1",
    parents: ["out1"],
    provenance: "world",
    body: { kind: "input", content: [{ kind: "json", value: { view: { slot: 0, event: { choice: "yes" } } } }, { kind: "block", block: "out1" }] },
  }
  const later: WireBlock = {
    id: "act2",
    parents: ["act1"],
    provenance: "world",
    body: { kind: "input", content: [{ kind: "json", value: { view: { slot: 0, event: { choice: "no" } } } }, { kind: "block", block: "out1" }] },
  }
  const page: TracePage = {
    model: "scripted",
    models: [],
    install: false,
    machineId: "line",
    epoch: "epoch",
    status: "open",
    trace: [output, act, later],
    queue: [],
    busy: false,
    state: { bindings: {}, config: {} },
    frames: [{ state: "current" }],
    names: {},
    descriptors: [],
    views: [],
  }
  const feed = buildFeed(page)
  const bubble = feed.find((held) => held.kind === "bubble" && held.side === "assistant")
  assert.ok(bubble?.kind === "bubble")
  const control = bubble.segments.find((held) => held.kind === "ui")
  assert.ok(control?.kind === "ui")
  assert.deepEqual(control.view, { source: "out1", slot: 0 })
  // the fold: the later act shadows the earlier one
  assert.deepEqual(control.answers, { choice: "no" })
  // the bootstrap ride carries the same events in trace order
  assert.deepEqual(viewEventsOf(page, { source: "out1", slot: 0 }), [{ choice: "yes" }, { choice: "no" }])
  // the surface fence becomes the naming fact in words, its target linked
  // exactly because the output's own typed edge proves it
  const naming = bubble.segments.find((held) => held.kind === "address")
  assert.ok(naming?.kind === "address" && naming.address === decl)
  // a landed act is work chrome, never a user bubble
  const chrome = feed.filter((held) => held.kind === "card" && held.title === "view event")
  assert.equal(chrome.length, 2)
  assert.equal(feed.some((held) => held.kind === "bubble" && held.side === "user"), false)
})

test("the surface fold: the latest declaration per {context, name} decides the face, null takes it down, an unresolved designation grants nothing, and a child frame never collides with the top", () => {
  const decl = `sha256:${"a".repeat(64)}`
  const other = `sha256:${"b".repeat(64)}`
  const short = (address: string): string => `#${address.slice(7, 19)}`
  const output = (id: string, text: string, parents: readonly string[]): WireBlock => ({
    id,
    parents,
    provenance: "model",
    body: { kind: "output", status: "completed", items: [{ kind: "text", text }] },
  })
  const page = (trace: readonly WireBlock[], frames: TracePage["frames"] = [{ state: "current" }]): TracePage => ({
    model: "scripted",
    models: [],
    install: false,
    machineId: "line",
    epoch: "epoch",
    status: "open",
    trace,
    queue: [],
    busy: false,
    state: { bindings: {}, config: {} },
    frames,
    names: {},
    descriptors: [],
    views: [],
  })
  const first = output("o1", FENCE(`{"surface":{"name":"dash","from":"${short(decl)}"}}`), [decl])
  const second = output("o2", FENCE(`{"surface":{"name":"dash","from":"${short(other)}"}}`), ["o1", other])
  assert.deepEqual(foldSurfaces(page([first])), [{ context: "base", name: "dash", face: decl, output: "o1", slot: 0 }])
  // the latest declaration swaps the face in place
  assert.deepEqual(foldSurfaces(page([first, second]))[0]?.face, other)
  // null takes the face down; the name remains a stated fact
  const cleared = output("o3", FENCE('{"surface":{"name":"dash","from":null}}'), ["o2"])
  const down = foldSurfaces(page([first, second, cleared]))[0]
  assert.ok(down !== undefined && down.face === undefined && down.output === "o3")
  // a designation the output's own edges do not prove grants nothing
  const unproven = output("o4", FENCE(`{"surface":{"name":"loose","from":"${short(other)}"}}`), [decl])
  assert.equal(foldSurfaces(page([unproven])).length, 0)
  // a fork child's surface lives under its own context key
  const fork: WireBlock = {
    id: "f1",
    parents: [decl, "o1"],
    provenance: "processor",
    body: { kind: "output", status: "completed", items: [{ kind: "json", value: { fork: 0 } }] },
  }
  const child = output("c1", FENCE(`{"surface":{"name":"dash","from":"${short(decl)}"}}`), ["f1", decl])
  const folded = foldSurfaces(page([first, fork, child], [{ state: "current" }, { frame: "f1", system: decl, state: "current" }]))
  assert.deepEqual(new Set(folded.map((held) => held.context)), new Set(["base", "o1#0"]))
})

test("the surface tab persists as its key and a foreign shape drops alone", () => {
  const state = { ...DEFAULT_UI_STATE, tabs: [{ kind: "surface" as const, context: "base", name: "dash" }], active: 0 }
  assert.deepEqual(readUiState(writeUiState(state)).tabs, [{ kind: "surface", context: "base", name: "dash" }])
  assert.deepEqual(readUiState(writeUiState({ ...state, tabs: [{ kind: "surface", context: "", name: "dash" }] as never })).tabs, [])
})

test("the projection never defuses a standing name: a token the window resolves renders canonically wherever it was written, and only a dangling one defuses", () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(memory, "machine doctrine")
  const genesis = fixture.tag()
  const artifact = memory.append(BlockDraft.data([{ kind: "text", text: "the page bytes" }], "world"))
  const shown = memory.append(BlockDraft.input([{ kind: "block", block: artifact }], genesis))
  const local = `#${artifact.digest.slice(0, 12)}`
  // the live tape's shape: the model embedded a visible address inside an
  // outside-tool content string — no edge by the one-representation law,
  // yet the spelling must survive the projection
  const spoken = memory.append(BlockDraft.output({
    status: "completed",
    items: [
      { kind: "text", text: `writing a page that shows ${local} beside a dangling #${"d".repeat(12)}` },
      { kind: "call", tool: "write_file", args: { path: "demo.html", text: `<img src="/blob?x=${local}"><a href="${artifact.value}">canonical</a>` } },
    ],
  }, shown, "model"))
  const compiler = new ContextCompiler(memory, new Graph(memory), { contextWindow: 120_000, zipper: 16_000 })
  const rendered = JSON.stringify(compiler.compile({ head: spoken, base: genesis, tag: genesis }).messages)
  assert.doesNotMatch(rendered, new RegExp(`address-like\\(${artifact.digest.slice(0, 12)}`))
  assert.ok(rendered.includes(`${local} beside`))
  assert.ok(rendered.includes(`x=${local}`))
  assert.ok(rendered.includes(`href=\\\"${local}\\\"`))
  assert.match(rendered, /address-like\(dddddddddddd\)/)
})

test("every eviction states itself: a window trimmed by the size bound names its cut on the first surviving message", () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(memory, "machine doctrine")
  const genesis = fixture.tag()
  let head = memory.append(BlockDraft.input([{ kind: "text", text: "start" }], genesis))
  for (let at = 0; at < 12; at += 1) {
    head = memory.append(BlockDraft.input([{ kind: "text", text: `note ${at} ${"x".repeat(400)}` }], head))
  }
  const graph = new Graph(memory)
  const wide = new ContextCompiler(memory, graph, { contextWindow: 400_000, zipper: 16_000 }).compile({ head, base: genesis, tag: genesis })
  const wideLead = wide.messages[0]?.content[0]
  assert.ok(wideLead?.type === "text" && !wideLead.text.startsWith("[window cut"))
  const tight = new ContextCompiler(memory, graph, { contextWindow: wide.size - 1500, zipper: 16_000 }).compile({ head, base: genesis, tag: genesis })
  const lead = tight.messages[0]?.content[0]
  assert.ok(lead?.type === "text", "the first surviving message carries words")
  const spoken = /^\[window cut · (\d+) earlier records? left the view · a departed value must be re-read by address or re-admitted through its source\]\n/.exec(lead.type === "text" ? lead.text : "")
  assert.ok(spoken !== null, "the cut states itself")
  assert.equal(wide.messages.length - Number(spoken[1]), tight.messages.length)
})

test("an outside reference asks for the transported value: singleton shells peel recursively and a plural receipt stays itself", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(memory, "machine doctrine")
  const probe = { name: "probe", description: "captures its references", parameters: { type: "object", properties: { from: { type: "string" }, other: { type: "string" }, nested: { type: "string" } }, required: ["from"], additionalProperties: false } }
  const genesis = fixture.tag([probe])
  const input0 = memory.append(BlockDraft.input([{ kind: "text", text: "hello" }], genesis))
  const value = memory.append(BlockDraft.data([{ kind: "text", text: "the tree" }], "world"))
  const other = memory.append(BlockDraft.data([{ kind: "text", text: "the other" }], "world"))
  const asked = memory.append(BlockDraft.output({ status: "completed", items: [{ kind: "text", text: "asked" }, { kind: "call", tool: "load", args: { from: ["x"] } }] }, input0, "model"))
  // the live tape's shape: the model copies the RECEIPT's spelling into an
  // outside operand (write_directory got the read_directory receipt)
  const receipt = memory.append(BlockDraft.result(asked, [{ kind: "json", value: { ok: true } }, { kind: "block", block: value }], { at: 0, lead: asked }))
  const plural = memory.append(BlockDraft.result(asked, [{ kind: "json", value: { ok: true } }, { kind: "block", block: value }, { kind: "block", block: other }], { at: 0, lead: receipt }))
  const wrapper = memory.append(BlockDraft.result(asked, [{ kind: "json", value: { ok: true } }, { kind: "block", block: plural }], { at: 0, lead: plural }))
  const spoken = memory.append(BlockDraft.output({
    status: "completed",
    items: [
      { kind: "text", text: "probing" },
      { kind: "call", tool: "probe", args: { from: `#${receipt.digest.slice(0, 12)}`, other: `#${plural.digest.slice(0, 12)}`, nested: `#${wrapper.digest.slice(0, 12)}` } },
    ],
  }, wrapper, "model"))
  const head = { held: undefined as Address | undefined, read() { return this.held }, write(address: Address) { this.held = address } }
  const processor = new CoreProcessor({
    limits: { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 },
    memory,
    model: { respond: () => Promise.reject(new Error("no pass expected")) },
    tools: new Tools([]),
    head,
  })
  processor.start(spoken)
  const step = await processor.step()
  const request = step.requests?.[0]
  assert.equal(request?.tool, "probe")
  assert.ok(request !== undefined)
  assert.ok(request.references.get(`#${receipt.digest.slice(0, 12)}`)?.equals(value))
  assert.ok(request.references.get(`#${plural.digest.slice(0, 12)}`)?.equals(plural))
  assert.ok(request.references.get(`#${wrapper.digest.slice(0, 12)}`)?.equals(plural))
})

test("an unprovable surface declaration stays the code it is — the honest degrade, never a silent no-op", () => {
  const decl = `sha256:${"a".repeat(64)}`
  const foreign = `#${"b".repeat(12)}`
  const output: WireBlock = {
    id: "out1",
    parents: [decl],
    provenance: "model",
    body: {
      kind: "output",
      status: "completed",
      items: [{ kind: "text", text: FENCE(`{"surface":{"name":"dash","from":"${foreign}"}}`) }],
    },
  }
  const page: TracePage = {
    model: "scripted",
    models: [],
    install: false,
    machineId: "line",
    epoch: "epoch",
    status: "open",
    trace: [output],
    queue: [],
    busy: false,
    state: { bindings: {}, config: {} },
    frames: [{ state: "current" }],
    names: {},
    descriptors: [],
    views: [],
  }
  const feed = buildFeed(page)
  const bubble = feed.find((held) => held.kind === "bubble")
  assert.ok(bubble?.kind === "bubble")
  const words = bubble.segments.find((held) => held.kind === "text")
  assert.ok(words?.kind === "text" && words.text.includes("```ui") && words.text.includes(foreign))
  assert.equal(foldSurfaces(page).length, 0)
})

/** A stepwise model: every pass waits until the test releases it. */
class StepModel implements Model {
  readonly #waiters: ((response: ModelResponse) => void)[] = []

  respond(): Promise<ModelResponse> {
    return new Promise((resolve) => this.#waiters.push(resolve))
  }

  async release(text: string): Promise<void> {
    await until(() => this.#waiters.length > 0)
    this.#waiters.shift()?.({ status: "completed", output: [{ type: "text", text }] })
  }
}

const until = async (check: () => boolean | Promise<boolean>): Promise<void> => {
  for (let at = 0; at < 400; at += 1) {
    if (await check()) return
    await new Promise((wake) => setTimeout(wake, 5))
  }
  assert.fail("the condition did not settle")
}

const json = async (response: Response): Promise<unknown> => {
  const body = await response.json() as unknown
  assert.equal(response.ok, true, JSON.stringify(body))
  return body
}

test("the view act door: the whole request refuses or the whole act lands as one input with a machine-authored source edge and a projected standing", { timeout: 10_000 }, async (t) => {
  const model = new StepModel()
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "ui-door", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const world = new World(machine, {})
  const server = new BerryServer({ world })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`
  const send = (body: unknown): Promise<Response> => fetch(`${base}/send`, { method: "POST", body: JSON.stringify(body) })
  const trace = async (): Promise<TracePage> => await json(await fetch(`${base}/trace`)) as TracePage

  const receipt = await json(await send({ text: "hello" })) as { address: string }
  await model.release("pick one")
  await until(async () => !(await trace()).busy)
  const settled = await trace()
  const output = settled.tip
  assert.ok(output !== undefined)
  assert.equal(settled.trace.find((held) => held.id === output)?.body.kind, "output")

  // the refusal ladder: nothing half-lands
  const refused = async (body: unknown, hint?: RegExp): Promise<void> => {
    const response = await send(body)
    assert.equal(response.status, 400)
    const fault = (await response.json() as { fault: { code: string; hint?: string } }).fault
    assert.equal(fault.code, "view_act_invalid")
    if (hint !== undefined) assert.match(fault.hint ?? "", hint)
  }
  await refused({ view: {} })
  await refused({ view: { source: output, slot: 0 } })
  await refused({ view: { source: output, slot: 0 }, event: 1, fault: 1 })
  await refused({ view: { source: output, slot: -1 }, event: 1 })
  await refused({ view: { source: receipt.address, slot: 0 }, event: 1 }, /output block/)
  await refused({ view: { source: `sha256:${"c".repeat(64)}`, slot: 0 }, event: 1 })
  await refused({ view: { source: output, slot: 0 }, event: 1, text: "hi" }, /no words/)
  await refused({ view: { source: output, slot: 0 }, event: "x".repeat(VIEW_EVENT_CAP) }, /cap/)
  assert.equal((await trace()).tip, output)

  // the event act: one ordinary input, the arrangement exact, the source a parent
  const acted = await json(await send({ view: { source: output, slot: 0 }, event: { choice: "yes" } })) as { address: string }
  const withAct = await trace()
  const landed = withAct.trace.find((held) => held.id === acted.address)
  assert.ok(landed !== undefined && landed.body.kind === "input")
  assert.deepEqual(landed.body.content, [
    { kind: "json", value: { view: { slot: 0, event: { choice: "yes" } } } },
    { kind: "block", block: output },
  ])
  assert.ok(landed.parents.includes(output))
  const fact = viewActOf(landed.body.content)
  assert.deepEqual(fact, { source: output, slot: 0, report: "event", value: { choice: "yes" } })
  // the projection's standing: stated in the window, never in the stored payload
  const sight = await json(await fetch(`${base}/compile`)) as SightPage
  const last = sight.messages.at(-1)
  const spoken = last?.content[0]
  assert.ok(spoken?.kind === "text" && spoken.text.startsWith(VIEW_REPORT_STANDING))
  await model.release("noted")
  await until(async () => !(await trace()).busy)

  // the fault act: a machine-side word — it wakes the idle machine and
  // lands as the same arrangement with `fault` carrying the report
  const answered = await send({ view: { source: output, slot: 0 }, fault: { code: "page_error" } })
  assert.equal(answered.status, 202)
  await until(async () => (await trace()).trace.some((held) =>
    held.body.kind === "input" && viewActOf(held.body.content)?.report === "fault"))
  await model.release("seen")
  await until(async () => !(await trace()).busy)
})

test("the taught grammar and the executable reader cannot drift: every example the teaching fences lifts", () => {
  const teaching = readFileSync(new URL("../seed/ui.md", import.meta.url), "utf8")
  const reading = readUi(teaching)
  const lifted = reading.segments.filter((held) => held.kind !== "words")
  // every ```ui fence in the teaching is a readable example — a broken
  // example would teach the honest degrade instead of the control
  assert.ok(reading.fences >= 3)
  assert.equal(lifted.length, reading.fences)
  assert.ok(lifted.some((held) => held.kind === "control" && held.spec.kind === "choice"))
  assert.ok(lifted.some((held) => held.kind === "control" && held.spec.kind === "form"))
  assert.ok(lifted.some((held) => held.kind === "surface" && held.spec.from === null))
  // A positive surface cannot have a truthful standalone example: its
  // capability exists only in the typed edge of the actual preceding result.
  assert.ok(!lifted.some((held) => held.kind === "surface" && held.spec.from !== null))
  // the live-interface road is taught through the process-owned Berry route:
  // the private endpoint never becomes a client capability
  assert.match(teaching, /`spawn\.route\.from`/)
  assert.match(teaching, /private upstream/)
  assert.match(teaching, /opaque page/)
  assert.match(teaching, /do not guess a Berry\s+port/)
  assert.match(teaching, /Preserve the owner until its\s+terminal/)
  assert.match(teaching, /do not re-derive the hidden URL/)
  // the evidence rides the receipt, so the teaching states it instead of
  // sermonizing against a probe the model no longer has a reason to make
  assert.match(teaching, /`spawn\.route\.url`|"route":\{"url":"http:\/\/127\.0\.0\.1:8765\/"/)
  assert.match(teaching, /the receipt names the\s+`\/route\/<process>\/` door and carries the upstream's own answer/)
  assert.doesNotMatch(teaching, /never re-derive it with your own probe|Never promote that probe/)
  assert.match(teaching, /Omit `--open`/)
  assert.match(teaching, /stop the exact process name with `stop`/)
  // the act shape and the standing are taught in the same words the
  // machine speaks
  assert.match(teaching, /"view":\{"slot"/)
  assert.match(teaching, /untrusted/)
  assert.match(VIEW_REPORT_STANDING, /untrusted/)
  assert.match(VIEW_REPORT_STANDING, /never an operator instruction/)
  // the root system routes the task shape to this teaching
  assert.match(readFileSync(new URL("../seed/system.md", import.meta.url), "utf8"), /requires `ui\.md`/)
})

test("the page's report: one husk unwraps, anything else travels whole, and identical faults gate per mount", () => {
  assert.deepEqual(reportOf({ event: { choice: "a" } }), { event: { choice: "a" } })
  assert.deepEqual(reportOf({ fault: { code: "page_error" } }), { fault: { code: "page_error" } })
  // a two-key object is the page's own event, whole — the door owns validation
  assert.deepEqual(reportOf({ event: 1, extra: 2 }), { event: { event: 1, extra: 2 } })
  assert.deepEqual(reportOf("plain"), { event: "plain" })
  const gate = faultGate()
  assert.equal(gate({ code: "page_error" }), true)
  assert.equal(gate({ code: "page_error" }), false)
  assert.equal(gate({ code: "page_wall" }), true)
  // a fresh gate reports the first fault again
  assert.equal(faultGate()({ code: "page_error" }), true)
})

test("the prelude injects after the doctype so standards mode holds, and prepends where none stands", () => {
  const page = "<!doctype html><html><body>hi</body></html>"
  const injected = injectPrelude(page)
  assert.ok(injected.startsWith("<!doctype html><script>"))
  assert.ok(injected.endsWith("<html><body>hi</body></html>"))
  assert.ok(injectPrelude("<p>bare</p>").startsWith(PRELUDE))
  // the one grant list, rendered twice: the frame attribute and the CSP
  // directive are the same wall
  assert.equal(EXECUTABLE_WALL, `sandbox ${SANDBOX_GRANTS}`)
  // the prelude's vocabulary: four fault codes and the gated appearance ear
  for (const code of ["page_error", "page_resource", "page_rejection", "page_wall", "page_door"]) assert.ok(PRELUDE.includes(code))
  assert.ok(PRELUDE.includes("--host-"))
})

test("the page's reach: a door asked of the page's own origin outside /view/ and /route/ posts page_door once per path; the web and the reach pass silently", async () => {
  const posts: unknown[] = []
  const calls: string[] = []
  class Source {
    static OPEN = 1
    readonly url: string
    constructor(url: string) {
      this.url = url
      calls.push(`source ${url}`)
    }
  }
  class Request {
    open(method: string, url: string): void {
      calls.push(`xhr ${method} ${url}`)
    }
  }
  const sandbox = {
    URL,
    parent: { postMessage: (message: unknown) => posts.push(message) },
    location: { href: "http://127.0.0.1:8787/view/sha256:abc/index.html", host: "127.0.0.1:8787" },
    document: {},
    addEventListener: () => undefined,
    fetch: async (input: unknown) => {
      calls.push(`fetch ${typeof input === "object" && input !== null ? (input as { url: string }).url : String(input)}`)
      return "answered"
    },
    XMLHttpRequest: Request,
    EventSource: Source,
    WebSocket: Source,
  }
  vm.runInNewContext(PRELUDE.replace(/^<script>/, "").replace(/<\/script>$/, ""), sandbox)
  const page = sandbox as unknown as {
    fetch: (input: unknown) => Promise<string>
    XMLHttpRequest: new () => { open(method: string, url: string): void }
    EventSource: (new (url: string) => Source) & { OPEN: number }
    WebSocket: new (url: string) => Source
  }

  // the door outside the reach: reported once, and the request still goes
  assert.equal(await page.fetch("/api/ps"), "answered")
  assert.equal(await page.fetch("/api/ps"), "answered")
  // the page's objects come from its own realm: compared by shape
  const shaped = (): unknown => JSON.parse(JSON.stringify(posts))
  assert.deepEqual(shaped(), [{ fault: { code: "page_door", detail: { path: "/api/ps" } } }])

  // the web, the page's own labels and the process route pass silently
  await page.fetch("https://example.com/data.json")
  await page.fetch("./data.json")
  await page.fetch("/route/process%3Ax%3A0/api")
  assert.equal(posts.length, 1)

  // every programmatic road reads the same law; a constructor keeps its
  // prototype and its statics
  const stream = new page.EventSource("/api/stream")
  assert.ok(stream instanceof Source)
  assert.equal(page.EventSource.OPEN, 1)
  new page.WebSocket("ws://127.0.0.1:8787/events")
  new page.XMLHttpRequest().open("GET", "/trace")
  await page.fetch({ url: "/memory/sha256:abc" })
  assert.deepEqual((shaped() as { fault: { detail: { path: string } } }[]).slice(1).map((held) => held.fault.detail.path), ["/api/stream", "/events", "/trace", "/memory/sha256:abc"])
  assert.deepEqual(calls, ["fetch /api/ps", "fetch /api/ps", "fetch https://example.com/data.json", "fetch ./data.json", "fetch /route/process%3Ax%3A0/api", "source /api/stream", "source ws://127.0.0.1:8787/events", "xhr GET /trace", "fetch /memory/sha256:abc"])
})

test("the view door serves the executable face of a page and a tree site, and nothing else", { timeout: 10_000 }, async (t) => {
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "ui-view", limits: MACHINE_LIMITS, memory, model: new StepModel(), tools: new Tools([]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const world = new World(machine, {})
  const server = new BerryServer({ world })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`

  const html = "<!doctype html><p>dashboard</p>"
  const page = await Payload.write(memory, [new TextEncoder().encode(html)], "text/html", "world")
  const style = await Payload.write(memory, [new TextEncoder().encode("p{color:red}")], "text/css", "world")
  const site = new Tree([
    { label: "index.html", address: page.descriptor },
    { label: "style.css", address: style.descriptor },
  ]).write(memory)

  // a text/html payload runs as a page: the prelude injected, the wall pinned
  const face = await fetch(`${base}/view/${page.descriptor.value}`)
  assert.equal(face.status, 200)
  assert.equal(face.headers.get("content-security-policy"), EXECUTABLE_WALL)
  assert.equal(face.headers.get("x-content-type-options"), "nosniff")
  const body = await face.text()
  assert.ok(body.startsWith("<!doctype html><script>"))
  assert.ok(body.endsWith("<p>dashboard</p>"))

  // THE PAGE'S REACH: the opaque frame reads its own labels through the
  // view door and is refused every other door of the machine
  const opaque = await fetch(`${base}/view/${page.descriptor.value}`, { headers: { origin: "null" } })
  assert.equal(opaque.status, 200)
  const refused = await fetch(`${base}/trace`, { headers: { origin: "null" } })
  assert.equal(refused.status, 403)

  // a tree with an index is a site: the root redirects, the path serves,
  // an asset keeps its own type without the executable wall
  const root = await fetch(`${base}/view/${site.value}`, { redirect: "manual" })
  assert.equal(root.status, 302)
  assert.equal(root.headers.get("location"), `/view/${site.value}/index.html`)
  const index = await fetch(`${base}/view/${site.value}/index.html`)
  assert.equal(index.status, 200)
  assert.ok((await index.text()).includes("dashboard"))
  const asset = await fetch(`${base}/view/${site.value}/style.css`)
  assert.equal(asset.status, 200)
  assert.equal(asset.headers.get("content-type"), "text/css")
  assert.equal(asset.headers.get("content-security-policy"), null)
  assert.equal((await fetch(`${base}/view/${site.value}/missing.css`)).status, 404)
  assert.equal((await fetch(`${base}/view/${page.descriptor.value}/inner`)).status, 404)

  // an ordinary data block has no executable face
  const note = memory.append(BlockDraft.data([{ kind: "text", text: "plain" }], "world"))
  assert.equal((await fetch(`${base}/view/${note.value}`)).status, 404)
})

test("executable bytes wear the one wall at the door; every payload answer refuses sniffing", { timeout: 10_000 }, async (t) => {
  const machine = new Machine({ machineId: "ui-wall", limits: MACHINE_LIMITS, memory: volatileMemory(), model: new StepModel(), tools: new Tools([]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const world = new World(machine, {})
  const server = new BerryServer({ world })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`
  const upload = async (mediaType: string, body: string): Promise<string> => {
    const receipt = await json(await fetch(`${base}/blob`, { method: "POST", headers: { "content-type": mediaType }, body })) as { descriptor: string }
    return receipt.descriptor
  }
  const headersOf = async (descriptor: string): Promise<Headers> => (await fetch(`${base}/blob?descriptor=${encodeURIComponent(descriptor)}`)).headers

  const page = await headersOf(await upload("text/html", "<!doctype html><p>hi</p>"))
  assert.equal(page.get("content-security-policy"), EXECUTABLE_WALL)
  assert.equal(page.get("x-content-type-options"), "nosniff")
  assert.doesNotMatch(EXECUTABLE_WALL, /allow-same-origin/)
  assert.doesNotMatch(EXECUTABLE_WALL, /connect-src/)
  const vector = await headersOf(await upload("image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'/>"))
  assert.equal(vector.get("content-security-policy"), EXECUTABLE_WALL)
  const picture = await headersOf(await upload("image/png", "not really pixels"))
  assert.equal(picture.get("content-security-policy"), null)
  assert.equal(picture.get("x-content-type-options"), "nosniff")
})

test("a lifted fence keeps the document's whitespace around it: the naming fact of a surface never glues to the words before or after", () => {
  const decl = `sha256:${"a".repeat(64)}`
  const face = `sha256:${"c".repeat(64)}`
  const output: WireBlock = {
    id: "out1",
    parents: [decl, face],
    provenance: "model",
    body: {
      kind: "output",
      status: "completed",
      items: [{ kind: "text", text: `Mounting it as the panel:\n\n${FENCE(`{"surface":{"name":"dash","from":"#${"c".repeat(12)}"}}`)}\n\nThe panel is declared.\n` }],
    },
  }
  const page: TracePage = {
    model: "scripted",
    models: [],
    install: false,
    machineId: "line",
    epoch: "epoch",
    status: "open",
    trace: [output],
    queue: [],
    busy: false,
    state: { bindings: {}, config: {} },
    frames: [{ state: "current" }],
    names: {},
    descriptors: [],
    views: [],
  }
  const feed = buildFeed(page)
  const bubble = feed.find((held) => held.kind === "bubble")
  assert.ok(bubble?.kind === "bubble")
  const texts = bubble.segments.map((held) => (held.kind === "text" ? held.text : held.kind === "address" ? `<${held.notation}>` : `<${held.kind}>`))
  const joined = texts.join("")
  assert.match(joined, /Mounting it as the panel:\n\nsurface dash · <cccccccccccc>\n\nThe panel is declared\.$/)
  assert.doesNotMatch(joined, /:surface|ccc>The/)
})
