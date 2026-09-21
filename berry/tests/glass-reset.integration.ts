import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve, extname, join } from "node:path"
import { chromium } from "playwright"
import { BerryServer, Composition, ModelCatalog } from "../public.ts"

test("Glass fully resets the current machine and presentation in every connected tab", { timeout: 60000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-glass-reset-"))
  const runtime = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" },
    catalog: ModelCatalog.fromText('providers: { test: { protocol: openai, auth_env: UNUSED } }\nmodels: { test: { provider: test, wire: test, max_output: 128 } }'),
    models: { create: () => ({ generate: async () => ({ items: [{ kind: "text", text: "Private conversation reply" }], finishReason: "stop" }) }) } })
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
  const errors: string[] = []
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const a = await context.newPage(), b = await context.newPage()
  const url = `http://127.0.0.1:${(glass.address() as { port: number }).port}`
  await runtime.world.input([{ kind: "text", text: "Private conversation\n\n" + "Earlier context for scrolling. ".repeat(240) }])
  writeFileSync(join(directory, "workspace", "private.txt"), "private file")
  for (const page of [a, b]) {
    page.on("pageerror", error => errors.push(error.message))
    await page.addInitScript(() => {
      Object.assign(globalThis, { berryShell: { shell: "berry-desktop", onUpdatePreparation: (listener: (action: string) => Promise<{ ready: boolean }>) => {
        Object.assign(globalThis, { prepareUpdate: () => listener("prepare") })
        return () => {}
      } } })
    })
    await page.goto(url)
    await page.getByText("Private conversation reply", { exact: true }).waitFor()
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Private unsent draft")
    const picker = page.waitForEvent("filechooser")
    await page.getByLabel("Attach files", { exact: true }).click()
    await (await picker).setFiles({ name: "private.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-fixture") })
    // Each tab adds to the shared draft, which may already contain the other tab's file.
    await page.getByLabel("Remove private.pdf", { exact: true }).first().waitFor()
  }
  // The same persistence path serves ordinary reloads and installer restarts.
  await a.getByLabel("Conversation info", { exact: true }).click()
  await a.getByRole("button", { name: "Screens", exact: true }).click()
  const feed = "[...document.querySelectorAll('div')].find(element => element.scrollHeight > element.clientHeight + 500 && getComputedStyle(element).overflowY === 'auto')"
  await a.evaluate(`(${feed}).scrollTop = 600`)
  await a.getByLabel("Jump to latest", { exact: true }).waitFor()
  assert.equal(await a.evaluate(async () => (await (globalThis as unknown as { prepareUpdate(): Promise<{ ready: boolean }> }).prepareUpdate()).ready), true)
  // A late lifecycle flush in the other tab must not overwrite the open panel with its stale preferences.
  await b.evaluate('globalThis.dispatchEvent(new Event("pagehide"))')
  await a.reload()
  await a.getByText("Private conversation reply", { exact: true }).waitFor()
  // Both tabs attached the same file to the shared draft; at least one chip must survive the reload.
  await a.getByLabel("Remove private.pdf", { exact: true }).first().waitFor()
  assert.equal(await a.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "Private unsent draft")
  await a.getByText("Screens", { exact: true }).first().waitFor()
  // The feed opens at its end, where the conversation is, whatever was scrolled before.
  await a.waitForFunction(`(() => { const feed = ${feed}; return feed && feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 24 })()`)
  await a.getByLabel("Jump to latest", { exact: true }).waitFor({ state: "hidden" })
  await a.evaluate(() => localStorage.setItem("account-fixture", "signed in"))
  await a.getByLabel("Settings", { exact: true }).click()
  await a.getByText("Dark", { exact: true }).click()
  await a.getByRole("button", { name: "Reset agent", exact: true }).click()
  assert.ok(existsSync(join(directory, "workspace", "private.txt")), "confirmation has no side effect")
  const reset = a.waitForResponse(response => response.url() === base + "/reset")
  await a.getByRole("button", { name: "Erase everything", exact: true }).click()
  assert.equal((await reset).status(), 200)
  for (const page of [a, b]) {
    await page.getByText("Your agent is ready.", { exact: true }).waitFor()
    await page.waitForFunction('document.querySelector(\'[aria-label="Message"]\')?.value === ""')
    assert.equal(await page.getByLabel("Remove private.pdf", { exact: true }).count(), 0)
    assert.equal(await page.getByLabel("Close side dock", { exact: true }).count(), 0)
    assert.equal(await page.evaluate(() => localStorage.getItem("account-fixture")), "signed in")
  }
  assert.equal(existsSync(join(directory, "workspace", "private.txt")), false)
  await a.waitForFunction('JSON.parse(localStorage.getItem("berry.glass")).theme === "system"')
  await a.reload()
  await a.getByText("Your agent is ready.", { exact: true }).waitFor()
  assert.equal(await a.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "")
  assert.deepEqual(errors, [])
})
