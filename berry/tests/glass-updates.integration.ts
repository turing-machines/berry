import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { resolve, extname } from "node:path"
import { chromium } from "playwright"

test("shared Glass projects update progress, cancellation and monotonic native state", { timeout: 60000 }, async t => {
  const root = resolve(process.env.BERRY_GLASS_EXPORT ?? "clients/desktop/renderer")
  const glass = createServer((request, response) => {
    const pathname = new URL(request.url!, "http://fixture").pathname
    try {
      const file = pathname === "/" ? root + "/index.html" : resolve(root, "." + pathname)
      if (!file.startsWith(root + "/")) throw new Error("outside fixture")
      const data = readFileSync(file)
      response.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".ttf": "font/ttf" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" })
      response.end(data)
    } catch { response.writeHead(404); response.end() }
  })
  await new Promise<void>(resolve => glass.listen(0, "127.0.0.1", resolve))
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
  t.after(async () => { await browser.close(); glass.closeAllConnections(); await new Promise<void>(resolve => glass.close(() => resolve())) })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(() => {
    const listeners = new Set<(value: unknown) => void>()
    let state = { phase: "ready", current: "1.0.0", version: "1.1.0", revision: 1, automatic: true, message: "" }
    Object.assign(globalThis, { berryShell: {
      shell: "berry-desktop",
      onUpdate: (listener: (value: unknown) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
      updates: async (action?: string) => {
        if (action === "install") {
          const stale = state
          state = { ...state, phase: "waiting", revision: 2, message: "Your call is still active." }
          for (const listener of listeners) listener(state)
          return stale
        }
        if (action === "cancel") {
          state = { ...state, phase: "ready", revision: 3, message: "" }
          for (const listener of listeners) listener(state)
        }
        return state
      },
    } })
  })
  await page.route("**/state", route => route.fulfill({ json: { head: "", busy: false, status: "terminal", model: null, models: [] } }))
  await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
  await page.getByRole("button", { name: "Update ready", exact: true }).click()
  await page.getByRole("button", { name: "Update and restart", exact: true }).click()
  await page.getByText("Your call is still active.", { exact: true }).waitFor()
  await page.getByRole("button", { name: "Cancel scheduled update", exact: true }).click()
  await page.getByRole("button", { name: "Update and restart", exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
