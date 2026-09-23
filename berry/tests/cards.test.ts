import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import type { Generation } from "../model.ts"
import { ACTIONS, BOUNDS, CATALOG, COMPONENTS, EXPRESSIONS, catalogPrompt, drawnCards, readCard, readCards } from "../utils/cards.ts"
import { applyAction, applyReport, bindingsOf, foldState, getPath, holds, marksOf, repeated, resolve, setPath } from "../utils/card-state.ts"
import { chartSvg, compact } from "../utils/chart-svg.ts"
import type { Files } from "../world/files.ts"
import { INVALID_CARD_CAUSE, Pages } from "../world/pages.ts"

const nothing: Files = { read: () => undefined, write: () => { throw new Error("a card writes nothing") } }
const door = (): Pages => new Pages(nothing, volatileMemory(), { bytes: 1_000_000, entries: 64, depth: 8 })
const said = (text: string): Generation => ({ items: [{ kind: "text", text }], finishReason: "stop" })
const fence = (json: string): string => "```card\n" + json + "\n```"
const card = (value: unknown) => readCard(value as never)
const el = (type: string, props: object = {}, extra: object = {}) => ({ type, props, ...extra })

test("the seed's cards read by the one reading Glass draws by, and the seed carries the catalogue as the reading renders it", () => {
  const seed = readFileSync(new URL("../seed/screen-work.md", import.meta.url), "utf8")
  assert.deepEqual(drawnCards(seed).faults, [])
  const cards = readCards(seed).flatMap(segment => segment.kind === "card" ? [segment.spec] : [])
  assert.ok(cards.length >= 4, "the seed shows a choice, a form, a confirmation and a composed card")
  const types = new Set<string>()
  const walk = (element: { type: string; children: readonly { type: string; children: readonly never[] }[] }): void => { types.add(element.type); element.children.forEach(walk) }
  cards.forEach(spec => walk(spec.root as never))
  for (const type of ["stack", "text", "chips", "input", "button", "note", "tabs", "tab", "row", "chart"]) assert.ok(types.has(type), `the seed shows a ${type}`)
  assert.ok(seed.includes(catalogPrompt()), "the seed spells the catalogue exactly as the reading renders it (paste catalogPrompt() when it changes)")
  const prose = seed.replace(/\s+/g, " ")
  for (const action of ACTIONS) assert.ok(prose.includes(`${action} {`), `the seed spells ${action}`)
  for (const expression of EXPRESSIONS) assert.ok(prose.includes(`"${expression}"`), `the seed spells ${expression}`)
  assert.ok(prose.includes("/report and every report to /reports"))
})

test("every catalogue component reads with its props, and the prompt names each once", () => {
  const prompt = catalogPrompt()
  for (const type of COMPONENTS) {
    assert.match(prompt, new RegExp(`^- ${type} \\{`, "m"), `${type} has a catalogue line`)
    const required = Object.fromEntries(Object.entries(CATALOG[type]!.props).filter(([, shape]) => shape.required).map(([name, shape]) => [name,
      shape.kind === "number" ? (shape.min ?? 1) : shape.kind === "enum" ? shape.values![0] : shape.kind === "strings" ? ["a"] : shape.kind === "options" ? ["a"] : shape.kind === "columns" ? ["k"] : shape.kind === "rows" ? [{ k: "v" }] : shape.kind === "facts" ? [{ label: "a", value: "b" }] : shape.kind === "steps" ? ["a"] : "x"]))
    const extra = type === "chart" ? { values: [1] } : type === "slider" ? { min: 0, max: 10 } : {}
    const spec = card({ root: type === "tab" ? el("tabs", {}, { children: [el("tab", { value: "a", label: "A" })] }) : el(type, { ...required, ...extra }) })
    assert.ok(spec.root.type === (type === "tab" ? "tabs" : type))
  }
})

test("a card reads to one normal form: expressions kept, literals normalized, bindings sequenced", () => {
  const spec = card({ state: { view: "", flights: [{ id: "a", booked: false }] }, root: el("stack", { direction: "horizontal", gap: "sm" }, { children: [
    el("chips", { options: ["List", { label: "Grid" }, { value: "table", detail: "Rows" }], value: { $bindState: "/view" } }, { on: { change: { action: "report", params: { event: { view: { $state: "/view" } } } } } }),
    el("stack", {}, { repeat: { statePath: "/flights", key: "id" }, visible: [{ $state: "/view", eq: "List" }], children: [
      el("row", { title: { $item: "id" }, badge: { $cond: { $item: "booked" }, $then: "Booked" } }, { on: { press: [{ action: "setState", params: { statePath: { $item: "booked" }, value: true } }, { action: "report", params: { event: { book: { $item: "id" } }, set: [{ statePath: { $item: "booked" }, value: true }] }, confirm: { title: "Book?", danger: true } }] } }) ] }),
  ] }) })
  assert.deepEqual(spec.state, { view: "", flights: [{ id: "a", booked: false }] })
  assert.equal(spec.root.type, "stack")
  assert.deepEqual(spec.root.props, { direction: "horizontal", gap: "sm" })
  const chips = spec.root.children[0]!, list = spec.root.children[1]!, row = list.children[0]!
  assert.deepEqual(chips.props["options"], [{ label: "List", value: "List" }, { label: "Grid", value: "Grid" }, { label: "table", value: "table", detail: "Rows" }])
  assert.deepEqual(chips.props["value"], { $bindState: "/view" })
  assert.deepEqual(chips.on, { change: [{ action: "report", params: { event: { view: { $state: "/view" } } } }] })
  assert.deepEqual(list.repeat, { statePath: "/flights", key: "id" })
  assert.deepEqual(list.visible, [{ $state: "/view", eq: "List" }])
  assert.equal(row.on!["press"]!.length, 2)
  assert.deepEqual(row.on!["press"]![1]!.confirm, { title: "Book?", danger: true })
  assert.deepEqual(card({ root: el("chart", { labels: ["a", "b"], values: [1, 2] }) }).root.props, { labels: ["a", "b"], values: [1, 2] })
  assert.deepEqual(card({ root: el("table", { columns: ["city", { key: "price", align: "end" }], rows: [{ city: "Lisbon", price: 89 }] }) }).root.props["columns"], [{ key: "city", label: "city", align: "start" }, { key: "price", label: "price", align: "end" }])
})

test("what does not read says what to fix", () => {
  const faults: readonly (readonly [unknown, RegExp])[] = [
    [[], /one JSON object \{"state", "root"\}/],
    [{ root: el("text", { text: "a" }), items: [] }, /a card holds "state" and "root", not "items"/],
    [{ state: { report: 1 }, root: el("text", { text: "a" }) }, /may not seed \/report/],
    [{ root: el("modal") }, /root\.type is "modal": the components are stack, grid/],
    [{ root: el("text") }, /root\.props\.text is required for text/],
    [{ root: el("text", { text: "a", visible: true }) }, /root\.props\.visible is not a prop of text/],
    [{ root: { type: "text", props: { text: "a" }, actionParams: {} } }, /root holds "actionParams"/],
    [{ root: el("note", { text: "a", tone: "loud" }) }, /"tone" is "loud": the tones are info, success, warning, danger/],
    [{ root: el("text", { text: { $bindState: "/x" } }) }, /root\.props\.text takes no \$bindState/],
    [{ root: el("text", { text: { $state: "form.email" } }) }, /must be a JSON Pointer like/],
    [{ root: el("text", { text: { $magic: 1 } }) }, /unknown expression \$magic: the expressions are/],
    [{ root: el("text", { text: "a" }, { visible: { $state: "/a", eq: 1, gt: 2 } }) }, /uses eq and gt: one operator per condition/],
    [{ root: el("text", { text: "a" }, { visible: [{ $or: [true] }] }) }, /must be one condition object; use \$and or \$or to nest/],
    [{ root: el("text", { text: "a" }, { visible: { eq: 1 } }) }, /exactly one of \$state, \$item or \$index/],
    [{ root: el("button", { label: "a" }, { on: { press: { action: "navigate" } } }) }, /action is "navigate": the actions are setState, pushState, removeState, report/],
    [{ root: el("button", { label: "a" }, { on: { press: { action: "report", params: {} } } }) }, /needs "event", the answer the machine records/],
    [{ root: el("button", { label: "a" }, { on: { press: { action: "report", params: { event: {}, then: 1 } } } }) }, /unknown key "then": report takes event and set/],
    [{ root: el("button", { label: "a" }, { on: { change: { action: "report", params: { event: {} } } } }) }, /root\.on\.change: button emits press/],
    [{ root: el("text", { text: "a" }, { children: [el("text", { text: "b" })] }) }, /text holds no children/],
    [{ root: el("tabs", {}, { children: [el("text", { text: "b" })] }) }, /the children of tabs are tab elements/],
    [{ root: el("stack", {}, { repeat: { statePath: "/x" } }) }, /repeats but holds no children/],
    [{ root: el("slider", { min: 5, max: 1 }) }, /max must be above min/],
    [{ root: el("chart", { labels: ["a"] }) }, /needs "values" or "series"/],
    [{ root: el("input", { checks: [{ type: "min" }] }) }, /a min check needs args\.value, a number/],
    [{ root: el("input", { checks: [{ type: "pattern", args: { value: "(" } }] }) }, /is not a regular expression/],
    [{ root: el("icon", { name: "sparkles" }) }, /"name" is "sparkles": the names are star/],
  ]
  for (const [value, reason] of faults) assert.throws(() => card(value), reason, JSON.stringify(value))
  const deep = (depth: number): object => depth === 0 ? el("text", { text: "a" }) : el("stack", {}, { children: [deep(depth - 1)] })
  assert.throws(() => card({ root: deep(BOUNDS.depth + 1) }), /nests deeper than 8/)
  assert.throws(() => card({ root: el("stack", {}, { children: Array.from({ length: BOUNDS.elements }, () => el("text", { text: "a" })) }) }), /more than 64 elements/)
})

test("the algebra: pointers, expressions, conditions, repeats, marks and the fold of the record", () => {
  const state = { view: "Grid", form: { topic: "Tides", pages: 5 }, flights: [{ id: "TP1", price: 89, booked: false }, { id: "RY7", price: 104, booked: true }], count: 0 }
  assert.equal(getPath(state, "/form/topic"), "Tides")
  assert.equal(getPath(state, "/flights/1/id"), "RY7")
  assert.equal(getPath(state, "/nope/x"), undefined)
  assert.deepEqual(setPath({}, "/a/0/b", 1), { a: [{ b: 1 }] })
  assert.deepEqual(setPath(state, "/flights/0/booked", true).flights, [{ id: "TP1", price: 89, booked: true }, { id: "RY7", price: 104, booked: true }])
  const scope = { item: state.flights[0]!, index: 0, basePath: "/flights/0" }
  assert.deepEqual(resolve({ a: { $state: "/form/pages" }, b: { $item: "id" }, c: { $index: true }, d: { $bindItem: "price" }, e: { $cond: { $item: "booked" }, $then: "yes", $else: "no" }, f: { $template: "${id} at ${price} of ${/count}" }, g: [{ $state: "/view" }] }, state, scope),
    { a: 5, b: "TP1", c: 0, d: 89, e: "no", f: "TP1 at 89 of 0", g: ["Grid"] })
  assert.equal(resolve({ $state: "/nope" }, state, undefined), null)
  assert.equal(holds({ $state: "/view", eq: "Grid" }, state, undefined), true)
  assert.equal(holds({ $state: "/view", eq: "Grid", not: true }, state, undefined), false)
  assert.equal(holds({ $state: "/form/pages", gt: 4 }, state, undefined), true)
  assert.equal(holds({ $state: "/view", gt: 4 }, state, undefined), false, "numeric operators hold only over numbers")
  assert.equal(holds([{ $state: "/view" }, { $state: "/count", not: true }], state, undefined), true)
  assert.equal(holds({ $or: [{ $state: "/count" }, { $item: "booked", not: true }] }, state, scope), true)
  assert.equal(holds({ $index: true, eq: 0 }, state, scope), true)
  assert.deepEqual(repeated("/flights", state, undefined), { path: "/flights", items: state.flights })
  assert.deepEqual(repeated({ $item: "legs" }, { trips: [{}, {}, {}, { legs: [1, 2] }] }, { item: { legs: [1, 2] }, index: 3, basePath: "/trips/3" }), { path: "/trips/3/legs", items: [1, 2] })
  assert.deepEqual(bindingsOf({ value: { $bindState: "/view" }, checked: { $bindItem: "booked" }, text: "x" }, scope), { value: "/view", checked: "/flights/0/booked" })
  const report = { action: "report" as const, params: { event: { book: { $item: "id" } }, set: [{ statePath: { $item: "booked" }, value: true }, { statePath: "/sent", value: { $state: "/view" } }] } }
  assert.deepEqual(marksOf(report, state, scope), [{ statePath: "/flights/0/booked", value: true }, { statePath: "/sent", value: "Grid" }])
  const folded = foldState({ view: "" }, [{ event: { view: "List" } }, { event: { book: "TP1" }, set: [{ statePath: "/flights/0/booked", value: true }] }])
  assert.deepEqual(folded, { view: "", flights: [{ booked: true }], report: { book: "TP1" }, reports: [{ view: "List" }, { book: "TP1" }] })
  assert.deepEqual(applyReport({}, { event: 1 }), { reports: [1], report: 1 })
  assert.deepEqual(applyAction({ n: 1 }, { action: "setState", params: { statePath: "/n", value: { $state: "/n" } } }, undefined), { n: 1 })
  assert.deepEqual(applyAction({ todos: ["a"], draft: "b" }, { action: "pushState", params: { statePath: "/todos", value: { $state: "/draft" }, clearStatePath: "/draft" } }, undefined), { todos: ["a", "b"], draft: "" })
  assert.deepEqual(applyAction({ todos: ["a", "b"] }, { action: "removeState", params: { statePath: "/todos", index: { $index: true } } }, { item: "b", index: 1, basePath: "/todos/1" }), { todos: ["a"] })
})

test("fences read in their order, a fence that does not read stays words, and the door refuses it naming the card", async () => {
  const good = fence('{"root":{"type":"chips","props":{"options":["One","Two"]}}}')
  const text = `Before\n${good}\nBetween\n${fence('{"root":{"type":"chips","props":{}}}')}\nAfter`
  assert.deepEqual(readCards(text).map(segment => segment.kind === "card" ? segment.spec.root.type : segment.text), ["Before", "chips", `Between\n${fence('{"root":{"type":"chips","props":{}}}')}\nAfter`])
  assert.deepEqual({ cards: drawnCards(text).cards, faults: drawnCards(text).faults.length }, { cards: 1, faults: 1 })
  assert.match(drawnCards(text).faults[0]!, /^card 2: root\.props\.options is required for chips/)
  assert.match(drawnCards("```card\n{not json at all\n```").faults[0]!, /^card 1: /)
  assert.match(drawnCards(fence(`{"root":{"type":"text","props":{"text":"${"x".repeat(BOUNDS.fence)}"}}}`)).faults[0]!, /over the bound of 32768/)
  assert.deepEqual(drawnCards("```json\n{\"root\":\"nope\"}\n```\n`card`"), { cards: 0, faults: [] }, "only a card fence draws a card")
  const pages = door()
  const admitted = said(`Pick one.\n${good}\n${good}`)
  assert.equal(await pages.publish(admitted), admitted, "cards that read are admitted as they stand, however many")
  const refused = await pages.publish(said(`Pick one.\n${fence('{"root":{"type":"chips","props":{}}}')}`))
  assert.deepEqual({ finishReason: refused.finishReason, cause: refused.cause }, { finishReason: "limit", cause: INVALID_CARD_CAUSE })
  assert.match(refused.limit!, /card 1: root\.props\.options is required/)
  assert.match(refused.limit!, /Correct it and answer again/)
  const calling: Generation = { items: [{ kind: "text", text: fence("{}") }, { kind: "call", tool: "task", arguments: {} }], finishReason: "tool" }
  assert.equal((await pages.publish(calling)).finishReason, "tool", "words beside a call are not an ending and draw nothing")
})

test("a chart is one SVG made from the numbers, its marks carrying label and value for the document's tooltip and tap", () => {
  const ink = { ink: "#111", muted: "#888", grid: "#ddd" }
  const bar = chartSvg({ kind: "bar", title: "Price <by> day", unit: "€", labels: ["Mon", "Tue"], series: [{ name: "", values: [104, 89] }] }, ink)
  assert.match(bar, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 520 240" width="100%"/)
  assert.ok(bar.includes("Price &#60;by&#62; day"), "text is escaped")
  assert.equal((bar.match(/<rect class="mark" data-i="\d+" data-label="[^"]*" data-value="[^"]*"/g) ?? []).length, 2)
  assert.ok(bar.includes('data-label="Tue" data-value="89 €"'))
  assert.doesNotMatch(bar, /<script/)
  const line = chartSvg({ kind: "line", labels: ["a", "b", "c"], series: [{ name: "x", values: [1, -2, 3] }, { name: "y", values: [2, 2, 2] }] }, ink)
  assert.equal((line.match(/<polyline /g) ?? []).length, 2)
  assert.equal((line.match(/<circle class="mark"/g) ?? []).length, 6)
  const pie = chartSvg({ kind: "pie", labels: ["a", "b"], series: [{ name: "", values: [3, 1] }] }, ink)
  assert.equal((pie.match(/<path class="mark"/g) ?? []).length, 2)
  assert.ok(pie.includes("a · 75%") && pie.includes("b · 25%"))
  assert.deepEqual([0, 7, 89, 1500, 12_345, 2_500_000, 0.25, -1200].map(compact), ["0", "7", "89", "1.5k", "12.3k", "2.5M", "0.25", "-1.2k"])
})

// Stan staging trace 2026-09-23: a card's secret field bound its value into the card's state, and a report carried what
// the person typed into the record, which keeps every byte for good.
test("a secret field names the key it sets and where it may be used, and never gives or holds its value", () => {
  const field = (props: Record<string, unknown>) => card({ root: el("input", { label: "Key", kind: "secret", ...props }) })
  const spec = field({ name: "GITHUB_TOKEN", uses: ["https://api.github.com/repos", "exec"], value: { $bindState: "/form/key" } })
  assert.deepEqual(spec.root.props["uses"], ["https://api.github.com/repos", "exec"])
  assert.throws(() => field({}), /names the key it sets, upper snake case/)
  assert.throws(() => field({ name: "github token" }), /names the key it sets/)
  assert.throws(() => field({ name: "GITHUB_TOKEN", value: "ghp_typed_by_the_model" }), /value is never given/)
  assert.throws(() => field({ name: "GITHUB_TOKEN", uses: ["ftp://example.com"] }), /uses 1: a use is an https origin/)
  assert.throws(() => card({ root: el("input", { label: "Name", name: "GITHUB_TOKEN" }) }), /name and uses belong to a secret field/)
  assert.match(catalogPrompt(), /- input \{[^\n]*name: text, uses: \[text\]\}[^\n]*A secret field sets a key of the machine/)
})
