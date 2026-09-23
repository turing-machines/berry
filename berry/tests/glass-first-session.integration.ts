import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"
import { chromium } from "playwright"
import { BerryServer, Composition, ModelCatalog } from "../public.ts"

test("a first session offers editable examples and recovers from an oversized attachment without losing the draft", { timeout: 60000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-first-session-"))
  let calls = 0
  const runtime = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" },
    catalog: ModelCatalog.fromText('providers: { test: { protocol: openai, auth_env: UNUSED } }\nmodels: { test: { provider: test, wire: test, max_output: 128 } }'),
    models: { create: () => ({ generate: async () => { calls++; return { items: [{ kind: "text", text: "Your message is ready." }], finishReason: "stop" } } }) } })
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
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
  t.after(async () => { await browser.close(); await runtime.shutdown(); await server.close(); glass.closeAllConnections(); await new Promise<void>(resolve => glass.close(() => resolve())); rmSync(directory, { recursive: true, force: true }) })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(`globalThis.selectedFileReads = 0; const originalFetch = globalThis.fetch; globalThis.fetch = (...args) => { if (String(args[0]).startsWith('blob:')) globalThis.selectedFileReads++; return originalFetch(...args) }`)
  await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
  await page.getByText("Your agent is ready.", { exact: true }).waitFor()
  const input = page.getByRole("textbox", { name: "Message", exact: true })
  const height = () => input.evaluate(node => node.getBoundingClientRect().height)
  const oneLine = await height()
  await page.getByRole("button", { name: "Write a message", exact: true }).click()
  assert.match(await input.inputValue(), /friendly message/)
  const example = await height()
  assert.ok(example > oneLine, "the composer grows to words the app placed in it")
  assert.equal(calls, 0, "choosing an example never submits it")
  assert.equal(await page.getByRole("button", { name: "Make a plan", exact: true }).isDisabled(), true, "another example cannot replace unsent work")
  await input.fill("Please make this note friendlier.")
  assert.ok(await height() < example, "and shrinks when the words get shorter")
  const choose = async (name: string, buffer: Buffer) => {
    const picker = page.waitForEvent("filechooser")
    await page.getByRole("button", { name: "Attach files", exact: true }).click()
    await (await picker).setFiles({ name, mimeType: "text/plain", buffer })
  }
  await choose("large.txt", Buffer.alloc(8 * 1024 * 1024 + 1))
  await page.getByRole("alert").waitFor()
  assert.match(await page.getByRole("alert").innerText(), /too large/)
  assert.equal(await page.evaluate("globalThis.selectedFileReads"), 0, "size refusal happens before reading file bytes")
  assert.equal(await input.inputValue(), "Please make this note friendlier.")
  await choose("note.txt", Buffer.from("Can we meet on Thursday instead?"))
  await page.getByLabel("Remove note.txt", { exact: true }).waitFor()
  assert.equal(await page.getByRole("alert").count(), 0)
  assert.equal(await page.evaluate("globalThis.selectedFileReads"), 1)
  assert.equal(calls, 0)
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await page.getByText("Your message is ready.", { exact: true }).waitFor()
  assert.equal(calls, 1)
  assert.equal(await input.inputValue(), "")
  assert.equal(await height(), oneLine)
  assert.equal(await page.getByRole("button", { name: "Write a message", exact: true }).count(), 0)
  assert.deepEqual(errors, [])
})
