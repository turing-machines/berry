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
import { reference } from "../processor/references.ts"
import { exportBundle } from "../memory/bundle.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"
import { Conversation } from "../server/conversation.ts"

test("a session chip opens the same Glass feed and keeps its transcript after completion", { timeout: 60000 }, async t => {
  const memory = volatileMemory()
  const descriptor = (name: string) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    return memory.append(contextDescriptorData({ name, description: name, session: true, parameters: { type: "object" } }, 0), [system])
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
  const chip = page.getByLabel("Open Main chat input session", { exact: true })
  await chip.waitFor()
  await chip.click()
  await page.getByText("A response in the separate session", { exact: true }).waitFor()
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).count(), 1, "the archived/session dock cannot create a second main-chat composer")
  const admissions = turns
  const reportText = "# Meeting report\n" + "\nA recorded decision.\n".repeat(100) + "\nFinal line of the report."
  const report = memory.append(Buffer.from(reportText), [])
  const artifact = appendValue(memory, { title: "Meeting report", content: reference(report), mediaType: "text/markdown" })
  await world.finish(sessid, appendContent(memory, [{ kind: "text", text: JSON.stringify({ text: "Session ended", artifact: reference(artifact) }) }]))
  await chip.getByText("Ended", { exact: true }).waitFor()
  await page.getByLabel("Close side dock", { exact: true }).last().click()
  assert.ok(new Conversation(world).page().messages.some(message => message.content.some(part => part.kind === "data" && part.name === "Meeting report")), "the completed result publishes its named artifact")
  const document = page.getByRole("button", { name: "Open Meeting report", exact: true })
  await document.waitFor()
  for (const width of [1280, 393]) {
    await page.setViewportSize({ width, height: 900 })
    const title = await document.getByText("Meeting report", { exact: true }).boundingBox()
    const bounds = await document.boundingBox()
    assert.ok(title !== null && title.width > 80, `the standalone document title stays readable at ${width}px`)
    assert.ok(bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= width, "the chip stays inside the viewport")
  }
  await document.click()
  assert.equal(await page.getByLabel("Open in side dock", { exact: true }).count(), 0, "a narrow viewer has no docking action")
  const lastLine = page.getByText("Final line of the report.", { exact: true })
  await lastLine.scrollIntoViewIfNeeded()
  const lastBounds = await lastLine.boundingBox()
  assert.ok(lastBounds !== null && lastBounds.y >= 0 && lastBounds.y + lastBounds.height <= 900, "the entire last line can be scrolled into view")
  const downloading = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download file", exact: true }).click()
  const downloaded = await downloading
  assert.equal(downloaded.suggestedFilename(), "Meeting report.md")
  assert.equal(readFileSync((await downloaded.path())!, "utf8"), reportText)
  await page.getByLabel("Close viewer", { exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 900 })
  await document.click()
  assert.equal(await page.getByLabel("Open in side dock", { exact: true }).count(), 1, "the desktop viewer retains docking")
  await page.getByLabel("Close viewer", { exact: true }).click()
  await chip.click()
  await page.getByText("A response in the separate session", { exact: true }).waitFor()
  assert.equal(turns, admissions, "opening a finished feed cannot restart its model")
  assert.deepEqual(errors, [])
})
