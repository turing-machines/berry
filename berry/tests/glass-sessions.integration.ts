import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { extname, resolve } from "node:path"
import { chromium } from "playwright"
import { Machine } from "../machine.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent } from "../processor/record.ts"
import { exportBundle } from "../memory/bundle.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"

test("a session chip opens the same Glass feed and keeps its transcript after completion", { timeout: 60000 }, async t => {
  const memory = volatileMemory()
  const descriptor = (name: string) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), [system])
  }
  const root = descriptor("chat"), voice = descriptor("conversation")
  let turns = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000,
    model: target => ({ generate: async () => target.equals(root)
      ? { items: [{ kind: "text", text: "Main chat is ready" }], finishReason: "stop" }
      : (++turns, { items: [{ kind: "text", text: "A response in the separate session" }], finishReason: "yield" }) }),
  })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 20 })
  const server = new BerryServer({ world })
  await server.listen(0, "127.0.0.1")
  const base = `http://127.0.0.1:${server.address()!.port}`
  const output = resolve(process.env.BERRY_GLASS_EXPORT ?? "clients/desktop/renderer")
  const glass = createServer((request, response) => {
    const path = new URL(request.url!, "http://fixture").pathname
    try {
      const file = path === "/" ? output + "/index.html" : resolve(output, "." + path)
      if (!file.startsWith(output + "/")) { response.writeHead(403); response.end(); return }
      const data = readFileSync(file)
      response.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".ttf": "font/ttf" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" })
      response.end(path === "/" ? data.toString().replace("<head>", `<head><meta name="berry-server" content="${base}">`) : data)
    } catch { response.writeHead(404); response.end() }
  })
  await new Promise<void>(resolve => glass.listen(0, "127.0.0.1", resolve))
  const browser = await chromium.launch({ headless: true })
  t.after(async () => { await browser.close(); await server.close(); await world.shutdown(); await new Promise<void>(resolve => glass.close(() => resolve())) })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  await world.input([{ kind: "text", text: "Main chat input" }])
  await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
  await page.getByText("Main chat is ready", { exact: true }).waitFor()
  const sessid = (await world.launch(voice, appendValue(memory, {})))
  const chip = page.getByLabel("Open conversation conversation", { exact: true })
  await chip.waitFor()
  await chip.click()
  await page.getByText("A response in the separate session", { exact: true }).waitFor()
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).count(), 1, "the archived/session dock cannot create a second main-chat composer")
  const admissions = turns
  await world.finish(sessid, appendContent(memory, [{ kind: "text", text: "Session ended" }]))
  await chip.getByText("Ended", { exact: true }).waitFor()
  await page.getByLabel("Close side dock", { exact: true }).last().click()
  await chip.click()
  await page.getByText("A response in the separate session", { exact: true }).waitFor()
  assert.equal(turns, admissions, "opening a finished feed cannot restart its model")
  assert.deepEqual(errors, [])
})
