import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve, extname } from "node:path"
import { chromium } from "playwright"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { appendValue } from "../processor/invocation.ts"
import { BerryServer } from "../server/server.ts"
import { appendContent } from "../processor/record.ts"

type PlayingMedia = { paused: boolean; controls: boolean; readyState: number; currentTime: number; seeking: boolean; error: unknown; play(): Promise<void>; pause(): void }

function document(): Buffer {
  const content = "BT /F1 24 Tf 40 150 Td (Berry PDF preview) Tj ET"
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 2 /Kids [3 0 R 3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 220] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`]
  let body = "%PDF-1.4\n"
  const offsets = objects.map((value, index) => { const at = body.length; body += `${index + 1} 0 obj\n${value}\nendobj\n`; return at })
  const xref = body.length
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(body)
}

function recording(): Buffer {
  const samples = 16_000, wav = Buffer.alloc(44 + samples * 2)
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40)
  for (let sample = 0; sample < samples; sample++) wav.writeInt16LE(Math.round(Math.sin(sample * 2 * Math.PI * 440 / 8000) * 1000), 44 + sample * 2)
  return wav
}

// Run against the actual exported Glass after npm run desktop.
test("Glass previews documents and plays uploaded media without restoring accepted drafts", { timeout: 45000 }, async t => {
  const memory = volatileMemory()
  const report = appendValue(memory, "# Research findings\n\nA readable stored document.\n\n- Evidence one\n- Evidence two")
  const instructions = memory.append(new TextEncoder().encode(`Inspect the file. Stored report: sha256:${report}`), [report])
  const target = memory.append(contextDescriptorData({ name: "test", description: "test", session: true, parameters: { type: "object" } }, 0), [instructions])
  const argument = memory.append(new TextEncoder().encode("{}"), [])
  let fail!: (reason: Error) => void
  let generations = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: () => {
    const step = ++generations
    if (step === 1) return new Promise<never>((_, reject) => { fail = reject })
    if (step === 2 || step === 3) return Promise.resolve({ items: (step === 2 ? ["first", "second"] : ["third"]).map(value => ({ kind: "call" as const, tool: "store", arguments: { value } })), finishReason: "tool" as const })
    return Promise.resolve({ items: [{ kind: "text" as const, text: `[Shared resource](https://example.org/shared)\n\nThe research is ready: [Research report](sha256:${report}).` }], finishReason: "stop" as const })
  } }) })
  await machine.start(exportBundle(memory, target), argument)
  const world = new World(machine, { maxSteps: 8 })
  let previewReads = 0
  const thumbnail = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1sAAAAASUVORK5CYII="
  const server = new BerryServer({ world, linkPreviews: { read: async url => { previewReads++; return { url, site: "example.org", title: "Shared link title", description: "A bounded preview from the shared machine.", image: thumbnail } } } })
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
  const profile = mkdtempSync(resolve(tmpdir(), "berry-preview-cache-"))
  const open = () => chromium.launchPersistentContext(profile, { headless: true, args: ["--no-sandbox"], viewport: { width: 1280, height: 900 } })
  let browser = await open()
  t.after(async () => { fail?.(new Error("fixture cleanup")); await browser.close(); rmSync(profile, { recursive: true, force: true }); await world.shutdown(); await server.close(); glass.closeAllConnections(); await new Promise<void>(resolve => glass.close(() => resolve())) })
  const page = await browser.newPage()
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
  await page.getByText("Berry couldn't finish that reply", { exact: false }).waitFor()
  await page.getByRole("button", { name: "Try again", exact: true }).waitFor()
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "My next draft")
  assert.equal(await page.getByLabel("Remove fixture.pdf", { exact: true }).count(), 0)
  await page.getByLabel("Open fixture.pdf", { exact: true }).click()
  const pdf = page.frameLocator('iframe[title="fixture.pdf"]')
  await pdf.locator("#page").filter({ hasText: "1 / 2" }).waitFor()
  await pdf.getByRole("button", { name: "Next page", exact: true }).click()
  await pdf.locator("#page").filter({ hasText: "2 / 2" }).waitFor()
  assert.equal(await pdf.locator("canvas").first().isVisible(), true)
  await page.getByLabel("Close viewer", { exact: true }).last().click()
  await page.locator('iframe[title="fixture.pdf"]').waitFor({ state: "detached" })
  const mediaPicker = page.waitForEvent("filechooser")
  await page.getByLabel("Attach files", { exact: true }).click()
  // The WebM fixture is two seconds of solid blue VP8 video, with no audio.
  await (await mediaPicker).setFiles([
    { name: "voice.wav", mimeType: "audio/wav", buffer: recording() },
    { name: "clip.webm", mimeType: "video/webm", buffer: Buffer.from(readFileSync(new URL("./fixtures/playback.webm.base64", import.meta.url), "utf8").trim(), "base64") },
    { name: "picture.png", mimeType: "image/png", buffer: Buffer.from(thumbnail.split(",")[1]!, "base64") },
  ])
  await page.getByLabel("Remove voice.wav", { exact: true }).waitFor()
  // Pictures and clips wait in the composer as thumbnails of their own bytes, before anything is sent.
  await page.waitForFunction(`[...document.querySelectorAll('video[aria-label="clip.webm"]')].some(video => video.currentSrc.startsWith("data:video/webm") && video.readyState >= 2)`)
  await page.getByLabel("picture.png", { exact: true }).waitFor()
  // The served copies are held back: the acknowledged message keeps drawing the local frames until they arrive.
  const held: string[] = []
  let serve!: () => void
  const served = new Promise<void>(resolve => { serve = resolve })
  await page.route("**/data?address=*", async route => { held.push(route.request().url()); await served; await route.continue() })
  const frames = (name: string) => page.evaluate(`[...document.querySelector('[aria-label="Open ${name}"]')?.querySelectorAll("[style*='background-image'], video") ?? []].map(node => {
    let shown = 1
    for (let at = node; at; at = at.parentElement) shown *= Number(getComputedStyle(at).opacity)
    return { source: (node.currentSrc || node.style.backgroundImage.replace(/^url\\("?/, "")).slice(0, 5), shown, ready: node.readyState ?? 4 }
  })`) as Promise<{ source: string; shown: number; ready: number }[]>
  const drawn = async (name: string, source: string) => (await frames(name)).some(frame => frame.shown === 1 && frame.ready >= 2 && frame.source === source)
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("See https://example.org/shared")
  await page.getByLabel("Send", { exact: true }).click()
  for (const deadline = Date.now() + 20_000; held.length < 3;) { assert.ok(Date.now() < deadline, "the acknowledged message names its served copies"); await new Promise(resolve => setTimeout(resolve, 50)) }
  for (const name of ["picture.png", "clip.webm"]) assert.ok(await drawn(name, "data:"), `${name} keeps its local frame while the served copy loads`)
  serve()
  for (const name of ["picture.png", "clip.webm"]) {
    for (const deadline = Date.now() + 20_000; !(await drawn(name, "http:") && (await frames(name)).length === 1);) { assert.ok(Date.now() < deadline, `${name} shows the served copy alone`); await new Promise(resolve => setTimeout(resolve, 50)) }
  }
  await page.unroute("**/data?address=*")
  await page.locator("audio").waitFor()
  await page.locator("video").waitFor()
  // Tool work stays out of the feed: the machine's stores are visible through the API, never as feed rows.
  const stored = () => page.evaluate(async base => {
    const conversation = await (await fetch(`${base}/conversation`)).json() as { messages: { role: string; calls?: { tool: string }[] }[] }
    return conversation.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : []).filter(call => call.tool === "store").length
  }, base)
  for (const deadline = Date.now() + 20_000; await stored() < 3;) { assert.ok(Date.now() < deadline, "the machine stores three values"); await new Promise(resolve => setTimeout(resolve, 100)) }
  assert.equal(await page.getByText("store", { exact: true }).count(), 0, "tool names never reach the feed")
  assert.equal(await page.getByText('"first"', { exact: false }).count(), 0, "tool arguments never reach the feed")
  // The clip is a first-frame tile in the feed, the way a messenger shows a video; playback lives in the viewer over the chat.
  const tile = page.locator("video:not([controls])")
  await page.waitForFunction(element => (element as unknown as PlayingMedia).readyState >= 1, await tile.elementHandle())
  assert.equal(await tile.evaluate(element => (element as unknown as PlayingMedia).paused), true, "tiles never autoplay")
  for (const selector of ["audio", "video[controls]"]) {
    if (selector !== "audio") await page.getByLabel("Open clip.webm", { exact: true }).click()
    const player = page.locator(selector)
    await page.waitForFunction(element => (element as unknown as PlayingMedia).readyState >= 2, await player.elementHandle())
    assert.equal(await player.evaluate(element => (element as unknown as PlayingMedia).controls), true)
    // Sound in the feed waits for a gesture; a clip someone opened plays at once, that tap was the gesture.
    if (selector === "audio") {
      assert.equal(await player.evaluate(element => (element as unknown as PlayingMedia).paused), true, "uploads never autoplay")
      await player.evaluate(async element => { await (element as unknown as PlayingMedia).play() })
    }
    await page.waitForFunction(element => (element as unknown as PlayingMedia).currentTime > 0, await player.elementHandle())
    await player.evaluate(element => { const media = element as unknown as PlayingMedia; media.pause(); media.currentTime = 1 })
    await page.waitForFunction(element => { const media = element as unknown as PlayingMedia; return !media.seeking && media.currentTime >= 1 }, await player.elementHandle())
    assert.equal(await player.evaluate(element => (element as unknown as PlayingMedia).error), null)
    if (selector !== "audio") {
      await page.getByText("1 / 2", { exact: true }).waitFor()
      await page.getByLabel("Next attachment", { exact: true }).click()
      await page.getByText("picture.png", { exact: true }).waitFor()
      await page.getByText("2 / 2", { exact: true }).waitFor()
      await page.getByLabel("Close viewer", { exact: true }).last().click()
      await page.locator("video[controls]").waitFor({ state: "detached" })
    }
  }
  assert.equal(await page.getByLabel("Remove voice.wav", { exact: true }).count(), 0)
  await page.getByRole("link", { name: "Open Shared link title", exact: true }).nth(1).waitFor()
  assert.equal(previewReads, 1)
  assert.deepEqual(errors, [])
  // A fresh browser process must restore both metadata and image bytes from disk.
  const location = page.url()
  await browser.close()
  browser = await open()
  const reopened = await browser.newPage()
  let previewRequests = 0
  reopened.on("request", request => { if (new URL(request.url()).pathname === "/link-preview") previewRequests++ })
  await reopened.goto(location)
  await reopened.getByRole("link", { name: "Open Shared link title", exact: true }).nth(1).waitFor()
  const picture = reopened.getByRole("link", { name: "Open Shared link title", exact: true }).first().locator("img")
  await picture.waitFor({ state: "attached" })
  assert.equal(await picture.getAttribute("src"), thumbnail)
  await reopened.waitForFunction(image => { const decoded = image as unknown as { complete: boolean; naturalWidth: number }; return decoded.complete && decoded.naturalWidth > 0 }, await picture.elementHandle())
  assert.equal(previewRequests, 0)
  assert.equal(previewReads, 1)
  await reopened.getByRole("button", { name: "Open Research report", exact: true }).click()
  await reopened.getByRole("heading", { name: "Research findings", exact: true }).waitFor()
  await reopened.getByText("A readable stored document.", { exact: true }).waitFor()
  assert.equal(await reopened.getByText("File bytes (hex):", { exact: false }).count(), 0)
  await reopened.getByLabel("Close viewer", { exact: true }).click()
  const child = await machine.launch(target, argument, world.head)
  const delivered = memory.append(document(), [])
  assert.equal(await world.finish(child, appendContent(memory, [{ kind: "text", text: `The report is ready. [Returned report.pdf](sha256:${delivered})` }])), true)
  await reopened.getByRole("button", { name: "Open Returned report.pdf", exact: true }).click()
  const returnedPdf = reopened.frameLocator('iframe[title="Returned report.pdf"]')
  await returnedPdf.locator("#page").filter({ hasText: "1 / 2" }).waitFor()
  assert.equal(await returnedPdf.locator("canvas").first().isVisible(), true)
  assert.equal(await reopened.getByLabel("Next attachment", { exact: true }).count(), 0)
  assert.equal(await reopened.getByLabel("Previous attachment", { exact: true }).count(), 0)
  await reopened.keyboard.press("ArrowLeft")
  await returnedPdf.locator("#page").filter({ hasText: "1 / 2" }).waitFor()
  const download = reopened.waitForEvent("download")
  await reopened.getByRole("button", { name: "Download file", exact: true }).click()
  const saved = await download
  assert.equal(saved.suggestedFilename(), "Returned report.pdf")
  assert.deepEqual(readFileSync((await saved.path())!), document())
})
