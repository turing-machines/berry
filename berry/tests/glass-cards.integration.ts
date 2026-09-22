import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { extname, resolve } from "node:path"
import { chromium } from "playwright"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { exportBundle } from "../memory/bundle.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"

test("Glass choices and forms submit recorded answers and survive reload on narrow and wide screens", { timeout: 60000 }, async t => {
  const memory = volatileMemory()
  const source = memory.append(new TextEncoder().encode("Card fixture"), [])
  const target = memory.append(contextDescriptorData({ name: "chat", description: "chat", session: true, parameters: { type: "object" } }, 0), [source])
  const replies = [
    'Pick one:\n```card\n{"root":{"type":"chips","props":{"options":["Overview","Details"],"value":{"$bindState":"/report_kind"}},"on":{"change":{"action":"report","params":{"event":{"choice":{"$state":"/report_kind"}}}}}}}\n```',
    '```card\n{"state":{"form":{"topic":"","pages":""},"sent":false},"root":{"type":"stack","children":[{"type":"input","props":{"label":"Topic","value":{"$bindState":"/form/topic"},"checks":[{"type":"required"}]}},{"type":"input","props":{"label":"Pages","kind":"number","value":{"$bindState":"/form/pages"}}},{"type":"button","props":{"label":"Create report"},"on":{"press":{"action":"report","params":{"event":{"form":{"$state":"/form"}},"set":[{"statePath":"/sent","value":true}]}}}},{"type":"note","props":{"tone":"success","text":"Settings received."},"visible":{"$state":"/sent"}}]}}\n```',
    "Your report settings are saved.\n\n```mermaid\nflowchart LR\n A[Request] --> B[Task] --> C[Result]\n```",
    'Friday looks like this:\n```card\n{"state":{"tab":"list","flights":[{"id":"TP1","title":"TAP 12:40","detail":"Direct","price":"89 €","booked":false},{"id":"RY7","title":"Ryanair 06:10","detail":"Direct","price":"104 €","booked":false}]},"root":{"type":"tabs","props":{"value":{"$bindState":"/tab"}},"children":[{"type":"tab","props":{"value":"list","label":"Flights"},"children":[{"type":"metric","props":{"label":"Cheapest","value":"89","unit":"€","delta":"−12","trend":"down"}},{"type":"stack","props":{"gap":"none"},"repeat":{"statePath":"/flights","key":"id"},"children":[{"type":"row","props":{"title":{"$item":"title"},"detail":{"$item":"detail"},"meta":{"$item":"price"},"badge":{"$cond":{"$item":"booked"},"$then":"Booked"}},"on":{"press":{"action":"report","params":{"event":{"book":{"$item":"id"}},"set":[{"statePath":{"$item":"booked"},"value":true}]}}}}]}]},{"type":"tab","props":{"value":"prices","label":"Prices"},"children":[{"type":"chart","props":{"kind":"bar","title":"Price by day","unit":"€","labels":["Mon","Tue"],"values":[104,89]}}]}]}}\n```',
    '```card\n{"root":{"type":"stack","props":{"direction":"horizontal"},"children":[{"type":"button","props":{"label":"Book now"},"on":{"press":{"action":"report","params":{"event":{"confirm":true}}}}},{"type":"button","props":{"label":"Not now","variant":"secondary"},"on":{"press":{"action":"report","params":{"event":{"confirm":false}}}}}]}}\n```',
    "Booked.",
  ]
  let turn = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000,
    model: () => ({ generate: async () => ({ items: [{ kind: "text", text: replies[turn++ % replies.length]! }], finishReason: "stop" }) }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 10 })
  const server = new BerryServer({ world })
  await server.listen(0, "127.0.0.1")
  const base = `http://127.0.0.1:${server.address()!.port}`
  const root = resolve(process.env.BERRY_GLASS_EXPORT ?? "clients/desktop/renderer")
  const glass = createServer((request, response) => {
    const path = new URL(request.url!, "http://fixture").pathname
    try {
      const file = path === "/" ? root + "/index.html" : resolve(root, "." + path)
      if (!file.startsWith(root + "/")) { response.writeHead(403); response.end(); return }
      const data = readFileSync(file)
      response.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".ttf": "font/ttf" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" })
      response.end(path === "/" ? data.toString().replace("<head>", `<head><meta name="berry-server" content="${base}">`) : data)
    } catch { response.writeHead(404); response.end() }
  })
  await new Promise<void>(resolve => glass.listen(0, "127.0.0.1", resolve))
  const browser = await chromium.launch({ headless: true })
  t.after(async () => { await browser.close(); await server.close(); await world.shutdown(); glass.closeAllConnections(); await new Promise<void>(resolve => glass.close(() => resolve())) })
  // The second round sees the first round's cards too: every step waits for its own round's card before it acts on
  // the last one, since the reply to a report lands a moment after the report leaves.
  let round = 0
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    await world.input([{ kind: "text", text: "Show interactive UI" }])
    await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
    await page.getByLabel("choose Details", { exact: true }).nth(round).waitFor()
    const chosen = page.waitForRequest(request => request.method() === "POST" && request.url().includes("/screen/input"))
    await page.getByLabel("choose Details", { exact: true }).last().click()
    assert.deepEqual((await chosen).postDataJSON().event, { choice: "Details" })
    await page.getByLabel("Topic", { exact: true }).nth(round).waitFor()
    await page.getByLabel("Topic", { exact: true }).last().fill("Quarterly revenue")
    await page.getByLabel("Pages", { exact: true }).last().fill("5")
    const sent = page.waitForRequest(request => request.method() === "POST" && request.url().includes("/screen/input"))
    await page.getByLabel("Create report", { exact: true }).last().click()
    const sentBody = (await sent).postDataJSON()
    assert.deepEqual({ event: sentBody.event, set: sentBody.set }, { event: { form: { topic: "Quarterly revenue", pages: "5" } }, set: [{ statePath: "/sent", value: true }] })
    await page.getByText("Settings received.", { exact: true }).nth(round).waitFor()
    await page.getByText("Your report settings are saved.", { exact: true }).nth(round).waitFor()
    await page.reload()
    await page.getByLabel("Topic", { exact: true }).last().waitFor()
    assert.equal(await page.getByText("Settings received.", { exact: true }).count(), round + 1, "the record's marks replay into the card")
    assert.equal(await page.getByText("Screen interaction", { exact: true }).count(), 0)
    assert.equal(await page.getByText(/Screen-authored report/).count(), 0, "the card owns its answer; protocol input has no chat bubble")
    assert.equal(await page.locator("pre").count(), 0, "card JSON never appears as source code")
    await page.getByLabel("Open diagram", { exact: true }).last().click()
    const diagram = page.frameLocator('iframe[title="Diagram"]')
    await diagram.locator("svg").waitFor()
    await diagram.getByRole("button", { name: "Zoom in", exact: true }).click()
    await diagram.getByRole("button", { name: "Fit", exact: true }).click()
    await page.getByLabel("Close viewer", { exact: true }).last().click()
    assert.equal(await page.locator('iframe[title="Diagram"]').count(), 0)
    // A composed card: tabs over a repeated list and a chart; a row's press reports with its mark, the chart is an SVG
    // in its own frame, a confirmation is two buttons, and no card is ever shown as its JSON.
    await world.input([{ kind: "text", text: "Show flights" }])
    await page.getByText("Cheapest", { exact: true }).nth(round).waitFor()
    const booked = page.waitForRequest(request => request.method() === "POST" && request.url().includes("/screen/input"))
    await page.getByLabel("TAP 12:40", { exact: true }).last().click()
    const body = (await booked).postDataJSON()
    assert.deepEqual({ event: body.event, set: body.set }, { event: { book: "TP1" }, set: [{ statePath: "/flights/0/booked", value: true }] })
    await page.getByText("Booked", { exact: true }).nth(round).waitFor()
    await page.getByLabel("Prices", { exact: true }).last().click()
    await page.frameLocator('iframe[title="Price by day"]').last().locator("svg .mark").first().waitFor()
    await page.getByLabel("Book now", { exact: true }).nth(round).waitFor()
    const confirmed = page.waitForRequest(request => request.method() === "POST" && request.url().includes("/screen/input"))
    await page.getByLabel("Book now", { exact: true }).last().click()
    assert.deepEqual((await confirmed).postDataJSON().event, { confirm: true })
    await page.getByText("Booked.", { exact: true }).nth(round).waitFor()
    assert.equal(await page.locator("pre").count(), 0, "no card of the catalogue appears as source code")
    await page.close()
    round++
  }
})
