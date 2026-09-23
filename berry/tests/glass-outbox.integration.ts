import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve, extname, join } from "node:path"
import { chromium } from "playwright"
import { BerryServer, Composition, ModelCatalog } from "../public.ts"

test("messages survive delivery uncertainty and task controls preserve corrections while awaiting acknowledgement", { timeout: 90000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-glass-outbox-"))
  const runtime = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" },
    catalog: ModelCatalog.fromText('providers: { test: { protocol: openai, auth_env: UNUSED } }\nmodels: { test: { provider: test, wire: test, max_output: 128 } }'),
    models: { create: () => ({ generate: async () => ({ items: [{ kind: "text", text: "Received." }], finishReason: "stop" }) }) } })
  await runtime.ready
  const server = new BerryServer({ runtime })
  await server.listen(0)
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
  t.after(async () => { await browser.close(); await runtime.shutdown(); await server.close(); glass.closeAllConnections(); await new Promise<void>(resolve => glass.close(() => resolve())); rmSync(directory, { recursive: true, force: true }) })
  const page = await browser.newPage({ viewport: { width: 393, height: 850 } })
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  let mode: "hold" | "fail" | "lost" | "ok" = "hold", blockedFeed = false, sends = 0
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route("**/send", async route => {
    sends++
    if (mode === "hold") await held
    if (mode === "fail") { await route.abort(); return }
    if (mode === "lost") { await route.fetch(); await route.abort(); return }
    await route.continue()
  })
  await page.route("**/conversation**", async route => {
    if (blockedFeed) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ fault: { code: "machine_unavailable" } }) })
    else await route.continue()
  })
  const input = page.getByRole("textbox", { name: "Message", exact: true })
  const send = async (text: string) => { await input.fill(text); await page.getByRole("button", { name: "Send", exact: true }).click() }
  await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
  await page.getByText("Your agent is ready.", { exact: true }).waitFor()
  await send("First message")
  await page.getByText("First message", { exact: true }).waitFor()
  await page.getByText("Sending…", { exact: true }).waitFor()
  assert.equal(await input.inputValue(), "")
  assert.equal(runtime.world.trace().events.some(({ event }) => event.kind === "input" && event.inputId !== undefined), false, "the bubble appears before the server receives anything")
  await send("Second message")
  await page.getByText("Second message", { exact: true }).waitFor()
  assert.ok(sends <= 1, "one sender preserves queued message order")
  mode = "ok"; release()
  await page.getByText("Sending…", { exact: true }).first().waitFor({ state: "detached" })
  for (const text of ["First message", "Second message"]) assert.equal(await page.getByText(text, { exact: true }).count(), 1)
  const inputs = () => runtime.world.trace().events.flatMap(({ event }) => event.kind === "input" && event.inputId !== undefined ? [event] : [])
  assert.deepEqual(inputs().flatMap(event => event.content.flatMap(part => part.kind === "text" ? [part.text] : [])), ["First message", "Second message"])
  mode = "fail"
  await send("Remove this failed message")
  await page.getByRole("button", { name: "Retry sending message" }).waitFor()
  await page.reload()
  await page.getByRole("button", { name: "Remove local message copy" }).waitFor()
  assert.equal(await page.getByText("Remove this failed message", { exact: true }).count(), 1)
  await page.getByRole("button", { name: "Remove local message copy" }).click()
  await page.getByText("Remove this failed message", { exact: true }).waitFor({ state: "detached" })
  assert.equal(inputs().length, 2)
  mode = "lost"; blockedFeed = true
  const picker = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Attach files", exact: true }).click()
  await (await picker).setFiles({ name: "outgoing.txt", mimeType: "text/plain", buffer: Buffer.from("Retain these bytes") })
  await page.getByLabel("Remove outgoing.txt", { exact: true }).waitFor()
  await send("Accepted with a lost response")
  await page.getByRole("button", { name: "Retry sending message" }).waitFor()
  await page.screenshot({ path: "/tmp/berry-outbox-mobile.png" })
  assert.equal(await page.getByText("outgoing.txt", { exact: true }).count(), 1)
  assert.equal(inputs().length, 3)
  const identity = inputs().at(-1)!.inputId
  assert.ok(identity)
  mode = "ok"
  await page.getByRole("button", { name: "Retry sending message" }).click()
  await page.getByRole("button", { name: "Retry sending message" }).waitFor({ state: "detached" })
  await page.getByText("Sending…", { exact: true }).waitFor({ state: "detached" })
  blockedFeed = false
  assert.equal(inputs().filter(event => event.inputId === identity).length, 1)
  assert.equal(await page.getByText("Accepted with a lost response", { exact: true }).count(), 1)
  assert.equal(await page.getByRole("alert").count(), 0)
  // A busy state and delayed control response expose real UI ordering independently of provider speed.
  let working = true, failed = false, controls = 0, allowControl!: () => void
  let controlResponse = new Promise<void>(resolve => { allowControl = resolve })
  await page.route("**/state", async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), busy: working, ...(failed ? { failure: "fixture_failure" } : {}) } })
  })
  await page.route("**/interrupt", async route => {
    controls++
    await controlResponse
    await route.fulfill({ status: controls === 1 ? 503 : 200, contentType: "application/json", body: "{}" })
  })
  // The fixture's busy state is invented at the route, so no machine word announces it, and a heartbeat wakes no
  // reading: the page reads the state again when it opens.
  await page.reload()
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor()
  await input.fill("Keep this correction")
  assert.ok(await page.getByRole("button", { name: "Stop", exact: true }).isVisible(), "a draft cannot hide Stop")
  await page.getByRole("button", { name: "Stop", exact: true }).click()
  await page.getByRole("button", { name: "Stopping", exact: true }).waitFor()
  assert.ok(await page.getByRole("button", { name: "Stopping", exact: true }).isDisabled())
  assert.equal(controls, 1)
  allowControl()
  await page.getByText(/Could not confirm the stop/).waitFor()
  assert.equal(await input.inputValue(), "Keep this correction")
  controlResponse = new Promise<void>(resolve => { allowControl = resolve })
  await page.getByRole("button", { name: "Stop", exact: true }).click()
  await page.getByRole("button", { name: "Stopping", exact: true }).waitFor()
  working = false; allowControl()
  await page.getByText("Stop requested. Actions already completed will not be undone.", { exact: true }).waitFor()
  assert.equal(await input.inputValue(), "Keep this correction")
  assert.equal(controls, 2)
  failed = true
  await page.getByRole("button", { name: "Try again", exact: true }).waitFor()
  let resumes = 0, allowResume!: () => void
  const resumeResponse = new Promise<void>(resolve => { allowResume = resolve })
  await page.route("**/resume", async route => { resumes++; await resumeResponse; await route.fulfill({ status: 200, contentType: "application/json", body: "{}" }) })
  await page.getByRole("button", { name: "Try again", exact: true }).click()
  await page.getByText("Continuing…", { exact: true }).waitFor()
  assert.ok(await page.getByRole("button", { name: "Try again", exact: true }).isDisabled())
  assert.equal(resumes, 1)
  failed = false; allowResume()
  await page.getByRole("button", { name: "Try again", exact: true }).waitFor({ state: "detached" })
  assert.equal(await input.inputValue(), "Keep this correction", "continue resumes the existing work without sending the unsent correction")
  await page.screenshot({ path: "/tmp/berry-ux-stop.png" })
  assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).count(), 0)
  // On the web Berry offers no Copy of its own: a message's words are selectable and the browser's menu copies them.
  // What the menu still offers (a report, a mark) stands; it is closed again before the next step.
  await page.getByText("Received.", { exact: true }).first().click({ button: "right" })
  assert.equal(await page.getByRole("menuitem", { name: "Copy", exact: true }).count(), 0)
  if (await page.getByRole("menuitem").count()) { await page.getByLabel("Close menu", { exact: true }).click({ position: { x: 4, y: 4 } }); await page.getByRole("menuitem").first().waitFor({ state: "detached" }) }
  await page.getByRole("button", { name: "Open outgoing.txt", exact: true }).click()
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download file", exact: true }).click()
  assert.equal((await download).suggestedFilename(), "outgoing.txt")
  await page.getByText("Download started. Check your downloads.", { exact: true }).waitFor()
  await page.waitForTimeout(350) // Let the native/web modal's fade finish before retaining its visual evidence.
  await page.screenshot({ path: "/tmp/berry-ux-download.png" })
  await page.getByRole("button", { name: "Close file message", exact: true }).click()
  assert.deepEqual(errors, [])
})
