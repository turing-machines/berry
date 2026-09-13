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
import { BerryServer } from "../server/server.ts"

function document(): Buffer {
  const content = "BT /F1 24 Tf 40 150 Td (Berry PDF preview) Tj ET"
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 2 /Kids [3 0 R 3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 220] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`]
  let body = "%PDF-1.4\n"
  const offsets = objects.map((value, index) => { const at = body.length; body += `${index + 1} 0 obj\n${value}\nendobj\n`; return at })
  const xref = body.length
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(body)
}

// Run against the actual exported Glass after npm run desktop.
test("Glass previews PDF and never restores accepted input after a model failure", { timeout: 45000 }, async t => {
  const memory = volatileMemory()
  const instructions = memory.append(new TextEncoder().encode("Inspect the file"), [])
  const target = memory.append(contextDescriptorData({ name: "test", description: "test", parameters: { type: "object" } }, 0), [instructions])
  const argument = memory.append(new TextEncoder().encode("{}"), [])
  let fail!: (reason: Error) => void
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: () => new Promise<never>((_, reject) => { fail = reject }) }) })
  machine.start(exportBundle(memory, target), argument)
  const world = new World(machine, { maxSteps: 8 })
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
  t.after(async () => { fail?.(new Error("fixture cleanup")); await browser.close(); await world.shutdown(); await server.close(); glass.closeAllConnections(); await new Promise<void>(resolve => glass.close(() => resolve())) })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${(glass.address() as { port: number }).port}`)
  await page.getByLabel("Attach files", { exact: true }).waitFor()
  const picker = page.waitForEvent("filechooser")
  await page.getByLabel("Attach files", { exact: true }).click()
  await (await picker).setFiles({ name: "fixture.pdf", mimeType: "application/pdf", buffer: document() })
  await page.getByLabel("Remove fixture.pdf", { exact: true }).waitFor()
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Read this PDF")
  const accepted = page.waitForResponse(response => response.url() === base + "/send")
  await page.getByLabel("Send", { exact: true }).click()
  assert.equal((await accepted).status(), 202)
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "")
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("My next draft")
  fail(new Error("Fixture model failed after delivery"))
  await page.getByText("Fixture model failed after delivery", { exact: true }).waitFor()
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "My next draft")
  assert.equal(await page.getByLabel("Remove fixture.pdf", { exact: true }).count(), 0)
  await page.getByLabel("Open application/pdf", { exact: true }).click()
  const pdf = page.frameLocator('iframe[title="PDF document"]')
  await pdf.locator("#page").filter({ hasText: "1 / 2" }).waitFor()
  await pdf.getByRole("button", { name: "Next page", exact: true }).click()
  await pdf.locator("#page").filter({ hasText: "2 / 2" }).waitFor()
  assert.equal(await pdf.locator("canvas").isVisible(), true)
  assert.deepEqual(errors, [])
})
