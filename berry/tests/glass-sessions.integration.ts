import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { extname, resolve } from "node:path"
import { chromium } from "playwright"
import { Machine } from "../machine.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { exportBundle } from "../memory/bundle.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"
import { Conversation, RecordingList } from "../server/conversation.ts"
import { Recordings } from "../world/recordings.ts"

test("an active session returns to its caller on completion and its archive remains readable", { timeout: 60000 }, async t => {
  const memory = volatileMemory()
  const descriptor = (name: string) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    return memory.append(contextDescriptorData({ name, description: name, session: true, parameters: { type: "object" } }, 0), [system])
  }
  const root = descriptor("chat"), voice = descriptor("conversation"), nested = descriptor("nested")
  let turns = 0, voiceTurns = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000,
    model: target => ({ generate: async context => target.equals(voice) && voiceTurns++ === 0
      ? ScriptedModel.call("load", { from: context.systemAddress! })
      : target.equals(root)
      ? { items: [{ kind: "text", text: "Main chat is ready" }], finishReason: "stop" }
      : (++turns, { items: [{ kind: "text", text: target.equals(nested) ? "Nested session reply" : "A response in the separate session" }], finishReason: "yield" }) }),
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
  let disconnect: (() => void) | undefined
  let offline = false
  await page.routeWebSocket("**/events", socket => {
    if (offline) { socket.close(); return }
    const server = socket.connectToServer()
    disconnect = () => { socket.close(); server.close() }
  })
  const errors: string[] = []
  let readsFail = true, contextReads = 0, resumes = 0
  await page.route("**/compile**", async route => { contextReads++; await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ fault: { code: "request_failed", hint: "Unsupported code" } }) }) })
  await page.route("**/browsers", async route => {
    if (readsFail) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ fault: { code: "machine_unavailable" } }) })
    else await route.continue()
  })
  page.on("request", request => { if (new URL(request.url()).pathname === "/resume") resumes++ })
  page.on("pageerror", error => errors.push(error.message))
  await world.input([{ kind: "text", text: "Main chat input" }])
  await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
  await page.getByText("Connecting to your agent…", { exact: true }).waitFor()
  assert.equal(await page.getByRole("alert").count(), 0, "a background read failure is not a failed conversation")
  assert.equal(await page.getByRole("button", { name: "Refresh conversation", exact: true }).count(), 0)
  assert.equal(await page.getByText("Berry couldn't finish that reply. Give it another try in a moment.", { exact: true }).count(), 0)
  readsFail = false
  await world.accept([{ kind: "text", text: "Connection restored" }], { wake: false })
  await page.getByText("Main chat is ready", { exact: true }).waitFor()
  assert.equal(resumes, 0, "retrying a read must never resume the model")
  assert.equal(contextReads, 0, "rendering a conversation does not compile executable context")
  await page.context().setOffline(true)
  offline = true
  disconnect?.()
  await page.getByText("reconnecting…", { exact: true }).waitFor()
  assert.equal(await page.getByText("Main chat is ready", { exact: true }).count(), 1, "reconnecting preserves the visible conversation")
  assert.equal(await page.getByRole("alert").count(), 0)
  assert.equal(await page.getByRole("button", { name: "Try again", exact: true }).count(), 0)
  await page.context().setOffline(false)
  offline = false
  await page.getByText("online", { exact: true }).waitFor()
  assert.equal(resumes, 0, "restoring transport must never resume the model")
  const sessid = (await world.launch(voice, appendValue(memory, { title: "Meeting review" })))
  const chip = page.getByLabel("Open Meeting review session", { exact: true })
  await chip.waitFor()
  assert.equal(await page.getByLabel("Open Main chat input session", { exact: true }).count(), 0, "session names come from invocation arguments, never an earlier chat message")
  await chip.click()
  await page.getByText("A response in the separate session", { exact: true }).waitFor()
  const activity = page.getByRole("button", { name: "Read saved information", exact: true })
  assert.equal(await activity.getByText("conversation", { exact: true }).count(), 0)
  await activity.click()
  await activity.getByText("conversation", { exact: true }).waitFor()
  await world.acceptTo(sessid, [
    { kind: "text", text: "Internal delivery instructions" },
    { kind: "data", address: appendValue(memory, { from: reference(machine.registers.sessid) }), mediaType: "application/json" },
    { kind: "data", address: appendValue(memory, "Include quarterly charts."), mediaType: "application/json" },
  ], { source: "machine", origin: { via: "computation", from: reference(machine.registers.sessid) }, wake: false })
  await page.getByText("Update: Include quarterly charts.", { exact: true }).waitFor()
  assert.equal(await page.getByText("Internal delivery instructions", { exact: true }).count(), 0)
  await page.getByLabel("Close side dock", { exact: true }).click()
  await chip.click()
  await activity.waitFor()
  await activity.getByText("conversation", { exact: true }).waitFor()
  await page.getByText("Update: Include quarterly charts.", { exact: true }).waitFor()
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).count(), 1, "the archived/session dock cannot create a second main-chat composer")
  const nestedId = await machine.launch(nested, appendValue(memory, { title: "Quarterly charts", request: "Nested request" }), world.execution(sessid)!.registers.head)
  await world.acceptTo(nestedId, [{ kind: "text", text: "Nested input" }])
  await page.getByLabel("Open Quarterly charts session", { exact: true }).click()
  await page.getByText("Nested session reply", { exact: true }).first().waitFor()
  await world.finish(nestedId, appendContent(memory, [{ kind: "text", text: "Nested completed" }]))
  await page.getByText("Nested session reply", { exact: true }).first().waitFor({ state: "detached" })
  await page.getByText("A response in the separate session", { exact: true }).first().waitFor()
  await page.getByLabel("Close side dock", { exact: true }).click()

  await page.setViewportSize({ width: 393, height: 900 })
  const recordings = new Recordings(memory, () => world, { entries: 8, valueBytes: 4096 })
  await recordings.open({ session: reference(sessid), source: "microphone", began: "2026-09-20T12:00:00Z" })
  const recording = new RecordingList(() => world).at()[0]!
  const recordingChip = page.getByLabel("Open recording transcript", { exact: true })
  await recordingChip.click()
  await page.getByLabel("Back to chat", { exact: true }).waitFor()
  await recordings.close(recording.id)
  await page.getByLabel("Back to chat", { exact: true }).waitFor({ state: "detached" })
  await recordingChip.click()
  await page.getByLabel("Back to chat", { exact: true }).waitFor()
  await page.getByLabel("Back to chat", { exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 900 })
  await chip.click()
  await page.getByText("A response in the separate session", { exact: true }).first().waitFor()
  const admissions = turns
  const reportText = "# Meeting report\n" + "\nA recorded decision.\n".repeat(100) + "\nFinal line of the report."
  const report = memory.append(Buffer.from(reportText), [])
  const artifact = appendValue(memory, { title: "Meeting report", content: reference(report), mediaType: "text/markdown" })
  const html = memory.append(Buffer.from('<!doctype html><h1>Delivered website</h1><button onclick="this.textContent=\'It works\'">Try it</button>'), [])
  const website = appendValue(memory, { title: "Delivered website", content: reference(html), mediaType: "text/html" })
  await world.finish(sessid, appendContent(memory, [{ kind: "text", text: JSON.stringify({ text: "Session ended", artifact: reference(artifact), website: reference(website) }) }]))
  await chip.getByText("Ended", { exact: true }).waitFor()
  await page.getByLabel("Close side dock", { exact: true }).waitFor({ state: "detached" })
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
  // A browser cannot prove the file was kept, so the download is acknowledged in words the person closes.
  await page.getByText("Download started. Check your downloads.", { exact: true }).waitFor()
  await page.getByRole("button", { name: "Close file message", exact: true }).click()
  await page.getByLabel("Close viewer", { exact: true }).click()
  const websiteChip = page.getByRole("button", { name: "Open Delivered website", exact: true })
  await websiteChip.getByText("Open web page", { exact: true }).waitFor()
  assert.equal(await websiteChip.getByLabel(/^Download /).count(), 0, "a page chip has no download control")
  await websiteChip.click()
  const rendered = page.frameLocator('iframe[title="Delivered website"]')
  await rendered.getByRole("heading", { name: "Delivered website", exact: true }).waitFor()
  await rendered.getByRole("button", { name: "Try it", exact: true }).click()
  await rendered.getByRole("button", { name: "It works", exact: true }).waitFor()
  assert.match(new URL((await page.locator('iframe[title="Delivered website"]').getAttribute("src"))!).pathname, /^\/site\//, "a website opens its HTML, not a browser cast or source viewer")
  await page.getByRole("button", { name: "Share page", exact: true }).waitFor()
  await page.getByRole("button", { name: "Open in browser", exact: true }).waitFor()
  const opening = page.waitForEvent("popup")
  await page.getByRole("button", { name: "Open in browser", exact: true }).click()
  const external = await opening
  await external.getByRole("heading", { name: "Delivered website", exact: true }).waitFor()
  await external.close()
  const websiteDownload = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download file", exact: true }).click()
  assert.equal(readFileSync((await (await websiteDownload).path())!, "utf8"), Buffer.from(memory.get(html)!.data()).toString())
  await page.getByText("Download started. Check your downloads.", { exact: true }).waitFor()
  await page.getByRole("button", { name: "Close file message", exact: true }).click()
  await page.getByLabel("Close viewer", { exact: true }).click()
  await page.setViewportSize({ width: 1280, height: 900 })
  await document.click()
  assert.equal(await page.getByLabel("Open in side dock", { exact: true }).count(), 1, "the desktop viewer retains docking")
  await page.getByLabel("Close viewer", { exact: true }).click()
  await chip.click()
  await page.getByText("A response in the separate session", { exact: true }).first().waitFor()
  await page.getByLabel("Close side dock", { exact: true }).waitFor()
  assert.equal(turns, admissions, "opening a finished feed cannot restart its model")
  assert.deepEqual(errors, [])
})
