import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { resolve, extname } from "node:path"
import { chromium } from "playwright"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { appendValue } from "../processor/invocation.ts"
import { BerryServer } from "../server/server.ts"

type Recorded = Readonly<{ title: string; body: string; tag: string; closed: boolean }>

// Run against the actual exported Glass after npm run desktop.
test("a reply that lands while the person is away surfaces as the browser's notification and is dismissed when they return", { timeout: 60_000 }, async t => {
  const memory = volatileMemory()
  const instructions = memory.append(new TextEncoder().encode("You are Berry."), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [instructions])
  const replies: (() => void)[] = []
  let turn = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: () => new Promise(resolve => {
    const own = ++turn
    replies.push(() => resolve({ items: [{ kind: "text" as const, text: own === 1 ? "Right here with you." : "Your **trip** is ready: [Lisbon](https://example.org) in October." }], finishReason: "stop" as const }))
  }) }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 4 })
  const server = new BerryServer({ world })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const root = resolve(process.env.BERRY_GLASS_EXPORT ?? "clients/desktop/renderer")
  const glass = createServer((request, response) => {
    const path = new URL(request.url!, "http://fixture").pathname
    try {
      const file = path === "/" ? root + "/index.html" : resolve(root, "." + path)
      if (!file.startsWith(root + "/")) { response.writeHead(403); response.end(); return }
      const data = readFileSync(file)
      const type = ({ ".html": "text/html", ".js": "text/javascript", ".ttf": "font/ttf", ".png": "image/png", ".ico": "image/x-icon" } as Record<string, string>)[extname(file)] ?? "application/octet-stream"
      response.writeHead(200, { "content-type": type })
      response.end(path === "/" ? data.toString().replace("<head>", `<head><meta name="berry-server" content="${base}">`) : data)
    } catch { response.writeHead(404); response.end() }
  })
  await new Promise<void>(resolve => glass.listen(0, "127.0.0.1", resolve))
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
  const context = await browser.newContext({ viewport: { width: 1000, height: 760 } })
  await context.grantPermissions(["notifications"])
  // The browser's Notification is recorded, never shown: a headless window has no notification center.
  await context.addInitScript(() => {
    const recorded: { title: string; body: string; tag: string; closed: boolean }[] = []
    class Recorder {
      static permission = "granted"
      static requestPermission = async () => "granted"
      onclick: null | (() => void) = null
      readonly #entry: { title: string; body: string; tag: string; closed: boolean }
      constructor(title: string, options: { body?: string; tag?: string } = {}) { this.#entry = { title, body: options.body ?? "", tag: options.tag ?? "", closed: false }; recorded.push(this.#entry) }
      close() { this.#entry.closed = true }
    }
    Object.assign(globalThis, { Notification: Recorder, __recordedNotices: recorded })
  })
  t.after(async () => { await browser.close(); await world.shutdown(); await server.close(); glass.closeAllConnections(); await new Promise<void>(resolve => glass.close(() => resolve())) })
  const page = await context.newPage()
  const recorded = () => page.evaluate(() => (globalThis as unknown as { __recordedNotices: Recorded[] }).__recordedNotices)
  await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
  await page.getByLabel("Attach files", { exact: true }).waitFor()
  const reply = async (text: string) => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(text)
    await page.getByLabel("Send", { exact: true }).click()
    for (const deadline = Date.now() + 10_000; replies.length === 0;) { assert.ok(Date.now() < deadline, "the model was asked"); await new Promise(resolve => setTimeout(resolve, 20)) }
    replies.shift()!()
  }
  await reply("Hello")
  await page.getByText("Right here with you.", { exact: true }).waitFor()
  assert.deepEqual(await recorded(), [], "a reply the person watches land is only the feed")

  // The person looks away: the tab is hidden, the machine hears it, a reply lands, the browser's notification carries its words.
  const away = () => page.evaluate("Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange'))")
  const back = () => page.evaluate("delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'))")
  await away()
  for (const deadline = Date.now() + 5000; ((await (await fetch(`${base}/notices`)).json()) as { attended: boolean }).attended;) { assert.ok(Date.now() < deadline, "the machine hears that nobody is looking"); await new Promise(resolve => setTimeout(resolve, 20)) }
  await reply("Plan my weekend")
  await page.getByText("Lisbon", { exact: false }).waitFor()
  await page.waitForFunction(() => (globalThis as unknown as { __recordedNotices: unknown[] }).__recordedNotices.length === 1)
  const [notice] = await recorded()
  assert.equal(notice!.title, "Berry")
  assert.equal(notice!.body, "Your trip is ready: Lisbon in October.")
  assert.equal(notice!.closed, false)
  assert.equal(notice!.tag.length, 64, "the notification is tagged by the reply's address")

  // Back: the machine hears it, the feed is the record and the notification is dismissed; nothing is repeated.
  await back()
  for (const deadline = Date.now() + 5000; !((await (await fetch(`${base}/notices`)).json()) as { attended: boolean }).attended;) { assert.ok(Date.now() < deadline, "the machine hears that the person is back"); await new Promise(resolve => setTimeout(resolve, 20)) }
  await page.waitForFunction(() => (globalThis as unknown as { __recordedNotices: Recorded[] }).__recordedNotices[0]!.closed)
  await page.reload()
  await page.getByText("Lisbon", { exact: false }).waitFor()
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal((await recorded()).length, 0, "a fresh page starts from what it sees")
})
