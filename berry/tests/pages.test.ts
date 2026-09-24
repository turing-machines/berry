import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { Composition, BerryServer, ModelCatalog, type Generation } from "../public.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { Screens } from "../server/screen.ts"
import { decodeUtf8, encodeUtf8 } from "../utils/utf8.ts"
import type { Files, FileValue } from "../world/files.ts"
import { ABSENT_PAGE_CAUSE, Pages } from "../world/pages.ts"

/** A workspace held in memory: paths to bytes, read as the file port reads them, a directory as its tree. */
class TreeFiles implements Files {
  readonly #held: ReadonlyMap<string, string>
  reads: string[] = []
  constructor(held: Readonly<Record<string, string>>) { this.#held = new Map(Object.entries(held)) }
  read(path: string): FileValue | undefined {
    this.reads.push(path)
    const at = path === "." ? "" : `${path.replace(/\/$/, "")}/`
    const exact = this.#held.get(path)
    if (exact !== undefined) { const bytes = encodeUtf8(exact); return { kind: "file", size: bytes.length, read: () => bytes } }
    const names = [...new Set([...this.#held.keys()].filter(name => name.startsWith(at)).map(name => name.slice(at.length).split("/")[0]!))]
    return names.length === 0 ? undefined : { kind: "directory", entries: names.sort().map(name => ({ name, value: this.read(`${at}${name}`)! })) }
  }
  list(path: string): readonly string[] | undefined {
    const value = this.read(path)
    return value?.kind === "directory" ? value.entries.map(entry => entry.name) : undefined
  }
  write(): void { throw new Error("a published page writes nothing") }
}

const limits = { bytes: 1_000_000, entries: 64, depth: 8 }
const said = (text: string): Generation => ({ items: [{ kind: "text", text }], finishReason: "stop" })
const words = (generation: Generation): string => generation.items.flatMap(item => item.kind === "text" ? [item.text] : []).join("")

test("public prose loses the internal addresses it said and stands, while named links and structured results retain them", async () => {
  const memory = volatileMemory(), pages = new Pages(new TreeFiles({}), memory, limits)
  const address = appendValue(memory, "a session or file")
  const mended: [string, string][] = [
    [`Working in ${reference(address)}.`, "Working in."],
    [`Session \`${reference(address)}\` is running.`, "Session is running."],
    [`Saved ${address}.`, "Saved."],
    [`The report (${reference(address)}) is ready, see [the report](${reference(address)}).`, `The report is ready, see [the report](${reference(address)}).`],
    [`\`\`\`js\nconst a = '${reference(address)}'\n\`\`\`\nDone in ${reference(address)}.`, `\`\`\`js\nconst a = '${reference(address)}'\n\`\`\`\nDone in.`],
  ]
  for (const [text, expected] of mended) {
    const report = await pages.published(said(text))
    assert.equal(report.generation.finishReason, "stop", text)
    assert.equal(words(report.generation), expected, "the door removes what the refusal asked the model to remove, and nothing else")
    assert.equal(report.unsaid, 1, "and the log says it did")
  }
  // An address that is a link's whole title cannot be removed without leaving a link nobody sees: those words are refused.
  const refused = await pages.publish(said(`[${reference(address)}](${reference(address)})`))
  assert.equal(refused.finishReason, "limit")
  assert.equal(refused.cause, "unpublished_reference")
  assert.match(refused.limit!, /human-readable title/)
  for (const text of [`[Your report](${reference(address)})`, `[Current task](session:${reference(address)})`, "The work is underway.", `\`\`\`js\nconst address = '${reference(address)}'\n\`\`\``]) assert.equal((await pages.publish(said(text))).finishReason, "stop")
  assert.equal((await pages.published(said(JSON.stringify({ value: reference(address) })), false)).generation.finishReason, "stop")
  const calling: Generation = { ...said(reference(address)), finishReason: "tool", items: [{ kind: "call", tool: "load", arguments: { from: reference(address) } }] }
  assert.equal((await pages.publish(calling)).finishReason, "tool", "tool arguments remain machine references")
})

test("the window's label the model echoes around its words is notation, never an address of its own: the door reads the words as the record will hold them", async () => {
  const memory = volatileMemory(), pages = new Pages(new TreeFiles({}), memory, limits)
  const address = appendValue(memory, "the task")
  for (const text of [`Passed on to the task. [address=${reference(address)}]`, `Passed on to the task.[${reference(address)}]`, `[${reference(address)}]\nPassed on to the task.`, `[address=${reference(address)}]\nPassed on to the task.`]) {
    assert.equal((await pages.publish(said(text))).finishReason, "stop", text)
  }
  const inside = await pages.publish(said(`Passed on to the task ${reference(address)}, as asked.`))
  assert.equal(words(inside), "Passed on to the task, as asked.", "an address inside the words is the model's own, and the door removes it")
})

test("a page is published by the link that names its path: the machine stores the screen, titled by the link, and the link names it", async () => {
  const memory = volatileMemory()
  const files = new TreeFiles({ "lighthouse-tour/index.html": "<!doctype html><h1>Lighthouse tour</h1><a href=\"https://example.com/map\">Map</a>" })
  const admitted = await new Pages(files, memory, limits).publish(said("Here it is: [**Lighthouse tour**](lighthouse-tour/index.html), and again [**Lighthouse tour**](./lighthouse-tour/index.html)."))
  assert.equal(admitted.finishReason, "stop")
  assert.equal(admitted.made?.length, 1, "one page named twice is one screen")
  const address = admitted.made![0]!
  assert.equal(words(admitted), `Here it is: [**Lighthouse tour**](screen:sha256:${address}), and again [**Lighthouse tour**](screen:sha256:${address}).`)
  const screens = new Screens({ read: at => memory.get(at) })
  const screen = screens.resolve(Address.parse(address))
  assert.deepEqual({ kind: screen.kind, title: screen.title }, { kind: "page", title: "Lighthouse tour" })
  assert.match(decodeUtf8(screens.frame(screen)), /<h1>Lighthouse tour<\/h1>/)
  assert.deepEqual(files.reads, ["lighthouse-tour/index.html"], "a page that names nothing beside it never walks its directory")
})

test("an index.html that names files standing beside it is published as its directory", async () => {
  const memory = volatileMemory()
  const files = new TreeFiles({ "dist/index.html": "<!doctype html><link rel=stylesheet href=\"./assets/site.css\"><script src='app.js'></script>", "dist/app.js": "document.title = 'Ledger'", "dist/assets/site.css": "body{margin:0}", "notes.txt": "not part of the site" })
  const admitted = await new Pages(files, memory, limits).publish(said("[Ledger](dist/index.html)"))
  const screens = new Screens({ read: at => memory.get(at) })
  const screen = screens.resolve(Address.parse(admitted.made![0]!))
  assert.deepEqual({ kind: screen.kind, title: screen.title }, { kind: "site", title: "Ledger" })
  assert.equal(decodeUtf8(screens.asset(screen, ["assets", "site.css"]).data), "body{margin:0}")
  assert.equal(screens.asset(screen, ["app.js"]).mediaType, "text/javascript")
  assert.throws(() => screens.asset(screen, ["notes.txt"]), /absent/, "the site is the page's own directory, never the workspace")
})

test("a link to a page that does not stand refuses the words whole, in words that name the path and what stands nearest", async () => {
  const memory = volatileMemory()
  const pages = new Pages(new TreeFiles({ "tides/index.html": "<!doctype html><p>Tides</p>" }), memory, limits)
  const refused = await pages.publish({ ...said("The site is ready and published: [Tide table](tides/table.html)"), usage: { input: 10, output: 5 } })
  assert.equal(refused.finishReason, "limit")
  assert.equal(refused.cause, ABSENT_PAGE_CAUSE)
  assert.match(refused.limit!, /\[Tide table\]\(tides\/table\.html\) names no page that can be published/)
  assert.match(refused.limit!, /tides\/table\.html; tides holds index\.html/)
  assert.equal(words(refused), "The site is ready and published: [Tide table](tides/table.html)", "the words rest as they were said")
  assert.deepEqual(refused.usage, { input: 10, output: 5 })
  assert.equal(refused.made, undefined)
})

test("only the words that end a turn publish, and only links that name a workspace path", async () => {
  const memory = volatileMemory()
  const files = new TreeFiles({ "report.html": "<!doctype html><p>Report</p>" })
  const pages = new Pages(files, memory, limits)
  const untouched = "See [the guide](https://example.com/guide.html), [the top](#top), [mail](mailto:desk@example.com), ![chart](chart.html), `[quoted](absent.html)` and\n```\n[fenced](absent.css)\n```"
  assert.equal(await pages.publish(said(untouched)).then(words), untouched)
  const beside: Generation = { items: [{ kind: "text", text: "Writing [Report](absent.html) now." }, { kind: "call", tool: "write_file", arguments: { path: "absent.html", text: "" } }], finishReason: "tool" }
  assert.equal(await pages.publish(beside), beside, "words beside a call are no ending")
  assert.deepEqual(files.reads, [])
  assert.match(words(await pages.publish(said("[Report](report.html \"The report\")"))), /^\[Report\]\(screen:sha256:[0-9a-f]{64}\)$/)
})

test("a link to any other workspace file names its bytes as they stand, the form a client opens for a stored file, and one that does not stand refuses the words as a page's does", async () => {
  // Phone 2026-09-19T22:13Z: an ending linked site/styles.css and site/app.js as bare paths, which the client
  // resolved by guessing among the recorded versions of each file, and the phone showed two broken attachments.
  const memory = volatileMemory()
  const files = new TreeFiles({ "kiosk/index.html": "<!doctype html><h1>Kiosk</h1>", "kiosk/styles.css": "h1{margin:0}", "kiosk/app.js": "document.title = 'Kiosk'" })
  const pages = new Pages(files, memory, limits)
  const admitted = await pages.publish(said("The kiosk is [here](kiosk/index.html); its files: [styles.css](kiosk/styles.css), [app.js](./kiosk/app.js?v=2) and again [the stylesheet](<kiosk/styles.css>)."))
  assert.equal(admitted.finishReason, "stop")
  const [, styles, app] = /\[styles\.css\]\((sha256:[0-9a-f]{64})\), \[app\.js\]\((sha256:[0-9a-f]{64})\)/.exec(words(admitted)) ?? []
  assert.ok(styles !== undefined && app !== undefined, words(admitted))
  assert.ok(words(admitted).endsWith(`[the stylesheet](${styles}).`), "one file under two names is one value")
  assert.equal(decodeUtf8(memory.get(Address.parse(styles.slice(7)))!.data()), "h1{margin:0}")
  assert.equal(decodeUtf8(memory.get(Address.parse(app.slice(7)))!.data()), "document.title = 'Kiosk'")
  assert.deepEqual(admitted.items.flatMap(item => item.kind === "data" ? [item.name] : []), ["styles.css", "app.js"], "workspace publication records original filenames once, independent of the prose label")
  assert.deepEqual([...admitted.made!].sort(), [.../\(screen:sha256:([0-9a-f]{64})\)/.exec(words(admitted))!.slice(1), styles.slice(7), app.slice(7)].sort(), "the words name only what the machine made of them, so the record binds each as an edge")
  for (const [link, reason] of [["[notes](kiosk/notes.md)", /\[notes\]\(kiosk\/notes\.md\) names no file that can be opened.*kiosk holds/], ["[the kiosk](kiosk)", /kiosk is a directory; a link opens one file/], ["[the shop](shop.example.com)", /shop\.example\.com.*write a web address whole, with its https:\/\//]] as const) {
    const refused = await pages.publish(said(`Everything is saved: ${link}`))
    assert.deepEqual({ finishReason: refused.finishReason, cause: refused.cause, made: refused.made }, { finishReason: "limit", cause: ABSENT_PAGE_CAUSE, made: undefined }, link)
    assert.match(refused.limit!, reason)
    assert.equal(words(refused), `Everything is saved: ${link}`, "the words rest as they were said")
  }
  const large = await new Pages(files, memory, { ...limits, bytes: 8 }).publish(said("[styles.css](kiosk/styles.css)"))
  assert.match(large.limit!, /kiosk\/styles\.css is 12 bytes, past the 8-byte limit/)
})

test("a frame's return names the screen the machine made of its words, and no words name one the machine did not make", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const program = (name: string): Address => {
    const system = memory.append(encodeUtf8(name), [])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), [system])
  }
  const worker = program("worker")
  const origin = processor.origin(program("root"), appendValue(memory, {}))
  const asked = processor.input(origin, [{ kind: "data", address: worker, mediaType: "application/octet-stream" }])
  const launched = processor.step(processor.state(asked), ScriptedModel.call("call", { tool: reference(worker), argument: {} }))
  const child = processor.state(launched).children[0]!
  const admitted = await new Pages(new TreeFiles({ "almanac.html": "<!doctype html><p>Almanac</p>" }), memory, limits).publish(said("Done: [Almanac](almanac.html)"))
  const invented = processor.step(processor.state(child.head), said(words(admitted)))
  assert.equal(readEvent(memory, invented).kind, "rejection", "the same address as a model's own words names nothing its window showed")
  const returned = processor.step(processor.state(invented), admitted)
  const event = readEvent(memory, returned)
  assert.ok(event.kind === "return")
  assert.deepEqual(decodeContent(memory.get(event.value)!), [{ kind: "text", text: `Done: [Almanac](screen:sha256:${admitted.made![0]})` }])
  assert.ok(memory.get(event.value)!.edges.some(edge => edge.toString() === admitted.made![0]), "the return holds the screen as its edge")
})

const catalog = ModelCatalog.fromText(`providers:
  test: { protocol: openai, auth_env: UNUSED }
models:
  test: { provider: test, wire: test, max_output: 128 }
`)

test("an answer's link publishes a workspace page end to end: refused while the page is absent, then listed, served sandboxed, and looked at by its path before any words", async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-pages-"))
  const workspace = join(root, "workspace")
  mkdirSync(join(workspace, "harbour"), { recursive: true })
  writeFileSync(join(workspace, "harbour", "index.html"), "<!doctype html><link rel=\"stylesheet\" href=\"harbour.css\"><h1>Harbour</h1>")
  writeFileSync(join(workspace, "harbour", "harbour.css"), "h1{color:teal}")
  writeFileSync(join(workspace, "solo.html"), "<!doctype html><p>Solo</p>")
  const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: workspace, BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" }, catalog,
    // The first words claim a page that was never written; the refusal stands in the window, and the next name what stands.
    models: { create: () => ({ generate: async context => said(context.messages.some(message => "rejection" in message && message.rejection === true) ? "Published: [Harbour](harbour/index.html), styled by [harbour.css](harbour/harbour.css)" : "Published: [Harbour](harbor/index.html)") }) } })
  await runtime.ready
  const server = new BerryServer({ runtime })
  t.after(async () => { await runtime.shutdown(); await server.close(); rmSync(root, { recursive: true, force: true }) })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  await runtime.world.input([{ kind: "text", text: "Make the harbour page" }])
  const events = runtime.world.trace().events.map(entry => entry.event)
  const rejection = events.find(event => event.kind === "rejection")
  assert.ok(rejection?.kind === "rejection" && /harbor\/index\.html/.test(rejection.reason) && rejection.cause === ABSENT_PAGE_CAUSE, "the false claim was refused in words that name the path")
  const listed = await (await fetch(`${base}/screens`)).json() as { address: string; title: string }[]
  assert.deepEqual(listed.map(screen => screen.title), ["Harbour"], "the Screens panel lists it as any screen")
  const site = await fetch(`${base}/site/${listed[0]!.address}/harbour.css`)
  assert.equal(await site.text(), "h1{color:teal}")
  assert.match(site.headers.get("content-security-policy") ?? "", /^sandbox /)
  // The frame that shows a site is sandboxed into an opaque origin, so its own fetch says Origin: null: a site's bytes
  // answer it, the address being the capability, and no other door does.
  assert.equal((await fetch(`${base}/site/${listed[0]!.address}/harbour.css`, { headers: { origin: "null" } })).status, 200)
  assert.equal((await fetch(`${base}/screens`, { headers: { origin: "null" } })).status, 403)
  // The stylesheet's link names its bytes, an edge of the answer, so the door's projection hands the client the file
  // under the address the link spells: the one form a client resolves without guessing among versions.
  const answer = (await (await fetch(`${base}/compile`)).json() as { messages: { role: string; content: { kind: string; text?: string }[]; files?: { address: string; bytes: number }[] }[] }).messages.findLast(message => message.role === "assistant")!
  const linked = /\[harbour\.css\]\(sha256:([0-9a-f]{12,64})\)/.exec(answer.content.map(part => part.text ?? "").join(""))?.[1]
  assert.ok(linked !== undefined, "the link names the file's bytes")
  assert.deepEqual(answer.files?.filter(file => file.address.startsWith(linked)).map(file => file.bytes), [14])
  const looked = await fetch(`${base}/workspace/harbour/index.html`, { redirect: "manual" })
  assert.equal(looked.status, 302)
  assert.match(looked.headers.get("location") ?? "", /^\.\.\/\.\.\/site\/[0-9a-f]{64}\/$/, "the way there is relative, so a door under a prefix keeps it")
  const solo = await fetch(`${base}/workspace/solo.html`)
  assert.match(solo.url, /\/screen\/frame\?address=[0-9a-f]{64}$/)
  assert.match(await solo.text(), /<p>Solo<\/p>/)
  assert.match(solo.headers.get("content-security-policy") ?? "", /^sandbox /)
  assert.equal((await fetch(`${base}/workspace/absent.html`)).status, 400)
})
