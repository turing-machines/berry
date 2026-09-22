import test from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import { diagramDocument } from "../clients/app/src/diagram-document.ts"
import { buildMarkdown } from "../clients/app/src/markdown.ts"

test("the shared offline diagram reader renders labels, pans, zooms and fits inside an opaque frame", { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const source = "flowchart LR\n A[Request] --> B[Task] --> C{Check}\n C -->|done| D[Reply]\n C -->|continue| B"
  const html = buildMarkdown(() => "").render(`Before\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nAfter`)
  assert.ok(html.includes(`data-diagram="${encodeURIComponent(source + "\n")}"`))
  assert.ok(!html.includes("<pre>"))
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width === 390 })
    const requests: string[] = []
    page.on("request", request => requests.push(request.url()))
    await page.setContent('<iframe title="Diagram" sandbox="allow-scripts" style="width:100%;height:750px;border:0"></iframe>')
    await page.locator("iframe").evaluate((frame, html) => { (frame as unknown as { srcdoc: string }).srcdoc = html }, diagramDocument(source, true, "dark"))
    const frame = page.frameLocator("iframe")
    await frame.locator("svg").waitFor()
    await frame.locator("#error").waitFor({ state: "hidden" })
    const initial = await frame.locator("#drawing").getAttribute("style")
    await frame.getByRole("button", { name: "Zoom in", exact: true }).click()
    await page.waitForTimeout(500)
    assert.notEqual(await frame.locator("#drawing").getAttribute("style"), initial)
    await frame.getByRole("button", { name: "Fit", exact: true }).click()
    assert.equal(await frame.locator("#drawing").getAttribute("style"), initial)
    const box = (await page.locator("iframe").boundingBox())!
    await page.mouse.move(box.x + 100, box.y + 300)
    await page.mouse.down(); await page.mouse.move(box.x + 160, box.y + 350, { steps: 5 }); await page.mouse.up()
    assert.notEqual(await frame.locator("#drawing").getAttribute("style"), initial)
    assert.deepEqual(requests, [], "diagram rendering needs no CDN, cookies or network")
    await page.close()
  }
})

test("diagram text cannot escape its script literal or gain network and navigation authority", { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const requests: string[] = []
  await page.route("**/*", route => { requests.push(route.request().url()); return route.abort() })
  const source = `%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\n A["</script><script>globalThis.diagramEscaped=true</script><img src='https://example.invalid/tracker'>"] --> B[End]`
  await page.setContent('<iframe sandbox="allow-scripts"></iframe>')
  await page.locator("iframe").evaluate((frame, html) => { (frame as unknown as { srcdoc: string }).srcdoc = html }, diagramDocument(source, true, "light"))
  const frame = page.frameLocator("iframe")
  await frame.locator("#error").waitFor({ state: "hidden" })
  assert.equal(await frame.locator("body").evaluate(() => (globalThis as { diagramEscaped?: boolean }).diagramEscaped), undefined)
  assert.equal(await frame.locator("#drawing script").count(), 0)
  assert.deepEqual(requests, [])
})
