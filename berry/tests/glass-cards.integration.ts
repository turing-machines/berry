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
    '```card\n{"card":"choice","ask":"Choose a report","options":["Overview","Details"]}\n```',
    '```card\n{"card":"form","ask":"Report settings","fields":[{"name":"topic","label":"Topic"},{"name":"pages","label":"Pages","kind":"number"}],"submit":"Create report"}\n```',
    "Your report settings are saved.\n\n```mermaid\nflowchart LR\n A[Request] --> B[Task] --> C[Result]\n```",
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
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    await world.input([{ kind: "text", text: "Show interactive UI" }])
    await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
    await page.getByLabel("choose Details", { exact: true }).last().click()
    await page.getByLabel("Topic", { exact: true }).last().fill("Quarterly revenue")
    await page.getByLabel("Pages", { exact: true }).last().fill("5")
    const sent = page.waitForRequest(request => request.method() === "POST" && request.url().includes("/screen/input"))
    await page.getByLabel("Create report", { exact: true }).last().click()
    assert.deepEqual((await sent).postDataJSON().event, { form: { topic: "Quarterly revenue", pages: 5 } })
    await page.getByText("Your report settings are saved.", { exact: true }).last().waitFor()
    await page.reload()
    await page.getByLabel("Topic", { exact: true }).last().waitFor()
    assert.equal(await page.getByLabel("Topic", { exact: true }).last().inputValue(), "Quarterly revenue")
    assert.equal(await page.getByLabel("Pages", { exact: true }).last().inputValue(), "5")
    assert.equal(await page.getByText("Screen interaction", { exact: true }).count(), 0)
    assert.equal(await page.getByText(/Screen-authored report/).count(), 0, "the control owns its answer; protocol input has no chat bubble")
    assert.equal(await page.locator("pre").count(), 0, "card JSON never appears as source code")
    await page.getByLabel("Open diagram", { exact: true }).last().click()
    const diagram = page.frameLocator('iframe[title="Diagram"]')
    await diagram.locator("svg").waitFor()
    await diagram.getByRole("button", { name: "Zoom in", exact: true }).click()
    await diagram.getByRole("button", { name: "Fit", exact: true }).click()
    await page.getByLabel("Close viewer", { exact: true }).last().click()
    assert.equal(await page.locator('iframe[title="Diagram"]').count(), 0)
    await page.close()
  }
})
