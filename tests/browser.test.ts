import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PlaywrightBrowserResource } from '../components/browser/resource.ts'
import { readContent } from '../machine/ports/content.ts'
import type { Json } from '../machine/memory/value.ts'

test('browser uses real pages, returns images, preserves a profile and stops cancelled work', { timeout: 90000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-browser-'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  let submitted = '', hanging: (() => void) | undefined
  const arrived = new Promise<void>(resolve => { hanging = resolve })
  const server = createServer((request, response) => {
    if (request.url === '/hang') { hanging!(); return }
    if (request.url?.startsWith('/submit')) {
      submitted = new URL(request.url, 'http://localhost').searchParams.get('note') ?? ''
      response.end(`<h1>Saved: ${submitted}</h1>`)
      return
    }
    response.setHeader('Content-Type', 'text/html')
    if (request.url === '/deep') {
      response.end('<title>Nested application</title>' + '<section aria-label="Nested region">'.repeat(8)
        + '<button id="deep-action">Inspect deep content</button>' + '</section>'.repeat(8))
      return
    }
    response.end(`<!doctype html><title>Berry browser witness</title><h1>Browser notebook</h1>
      <form action="/submit"><label>Note<input name="note"></label><button>Save note</button></form>
      <label>Upload file<input type="file" onchange="document.querySelector('#uploaded').textContent=this.files[0].name"></label><p id="uploaded"></p>
      <button id="confirm" onclick="document.querySelector('#decision').textContent=confirm('Apply the change?')?'Change applied':'Change declined'">Confirm change</button><p id="decision"></p>
      <p id="cookie"></p><button style="position:absolute;left:8px;top:200px;height:40px" onclick="document.querySelector('#clicks').textContent='Clicks: '+(++window.clicks)">Count clicks</button><p id="clicks">Clicks: 0</p>
      <script>window.clicks=0;document.querySelector('#cookie').textContent = document.cookie.includes('berry=retained') ? 'Profile retained' : 'Fresh profile'; document.cookie='berry=retained; max-age=3600; path=/'</script>`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const configuration = { workspace, profile: join(directory, 'profile'), headless: true, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin' } }
  let browser = await new PlaywrightBrowserResource('browser', configuration).open()
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }) })
  const call = async (name: string, args: Json, signal = AbortSignal.timeout(30000)) => {
    const result = await browser.tools.find(tool => tool.definition.name === name)!.execute(args, { id: name, signal })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return result.content
  }
  const text = (value: Json) => readContent(value)!.parts.filter(part => 'text' in part).map(part => part.text).join('\n')
  const first = text(await call("browser.navigate", { url }))
  assert.match(first, /Browser notebook/)
  assert.match(first, /Fresh profile/)
  const nested = text(await call("browser.navigate", {url: url + '/deep'}))
  assert.match(nested, /depth 5; request a full or targeted/)
  assert.doesNotMatch(nested, /Inspect deep content/, 'Automatic context is an explicitly scoped observation')
  assert.match(text(await call("browser.snapshot", {})), /Inspect deep content/, 'Full observation remains available')
  assert.match(text(await call("browser.snapshot", {target: '#deep-action'})), /Inspect deep content/)
  const restored = text(await call("browser.navigate", {url}))
  const input = /textbox "Note" \[ref=([^\]]+)\]/.exec(restored)?.[1]
  assert.ok(input, first)
  await call("browser.type", { target: input, text: 'Cedar' })
  const snapshot = text(await call("browser.snapshot", {}))
  const save = /button "Save note" \[ref=([^\]]+)\]/.exec(snapshot)?.[1]
  assert.ok(save, snapshot)
  assert.match(text(await call("browser.click", { target: save })), /Saved: Cedar/, 'The action itself must return the resulting page state')
  assert.match(text(await call("browser.snapshot", {})), /Saved: Cedar/)
  assert.equal(submitted, 'Cedar')
  const screenshot = readContent(await call("browser.take_screenshot", { scale: 'css' }))!
  const image = screenshot.parts.find(part => 'raw' in part)
  assert.ok(image && 'raw' in image)
  assert.equal(image.mediaType, 'image/jpeg', 'A screenshot a model reads is a JPEG unless it names a format')
  assert.equal(Buffer.from(image.raw, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff')
  const png = readContent(await call("browser.take_screenshot", { scale: 'css', type: 'png' }))!.parts.find(part => 'raw' in part)
  assert.ok(png && 'raw' in png)
  assert.equal(Buffer.from(png.raw, 'base64').subarray(1, 4).toString(), 'PNG')
  const saved = await call("browser.take_screenshot", {scale: 'css', filename: 'saved-observation.png'})
  assert.ok(!readContent(saved)!.parts.some(part => 'raw' in part))
  assert.match(text(saved), /file-only output: no pixels/)
  assert.match(text(saved), /read.*exact saved file/i)
  assert.match(browser.tools.find(tool => tool.definition.name === "browser.take_screenshot")!.definition.description,
    /omit filename.*returned inline/)
  await call("browser.navigate_back", {})
  assert.match(text(await call("browser.snapshot", {})), /Browser notebook/)
  await call("browser.tabs", { action: 'new', url })
  assert.match(text(await call("browser.tabs", { action: 'list' })), /Berry browser witness/)
  const current = text(await call("browser.snapshot", {}))
  const target = /textbox "Note" \[ref=([^\]]+)\]/.exec(current)?.[1]
  assert.ok(target)
  const parallel = await Promise.all([
    call("browser.type", {target, text: 'First queued value'}),
    call("browser.type", {target, text: 'Second queued value'}),
    call("browser.snapshot", {}),
  ])
  assert.match(text(parallel[2]!), /Second queued value/, 'Parallel calls observe resource admission order without busy refusals')
  await writeFile(join(workspace, 'sample.txt'), 'Actual uploaded bytes')
  const chooser = text(await call("browser.click", {target: 'input[type=file]'}))
  assert.match(chooser, /File chooser.*browser_file_upload/, 'Original upstream observations retain their text')
  assert.doesNotMatch(chooser, /unavailable|does not handle the modal state/)
  assert.match(text(await call("browser.file_upload", {paths: [join(workspace, 'sample.txt')]})), /sample.txt/)
  const dialog = text(await call("browser.click", {target:'#confirm'}))
  assert.match(dialog, /browser_handle_dialog/, 'Original upstream observations retain their text')
  assert.match(dialog, /"title":"Berry browser witness"/)
  assert.doesNotMatch(dialog, /unavailable|does not handle the modal state/)
  assert.match(text(await call("browser.handle_dialog", {accept:false})), /Change declined/)
  await call("browser.click", {target:'#confirm'})
  assert.match(text(await call("browser.handle_dialog", {accept:true})), /Change applied/)
  const controller = new AbortController()
  const navigation = call("browser.navigate", { url: `${url}/hang` }, controller.signal)
  const rejected = assert.rejects(navigation)
  await arrived
  await assert.rejects(browser.tools.find(tool => tool.definition.name === "browser.snapshot")!.execute({}, { id: 'queued', signal: AbortSignal.timeout(30) }))
  controller.abort()
  await rejected
  await call("browser.navigate", { url })
  assert.match(text(await call("browser.snapshot", {})), /Profile retained/)
  await browser.close()
  browser = await new PlaywrightBrowserResource('browser', configuration).open()
  await call("browser.navigate", { url })
  assert.match(text(await call("browser.snapshot", {})), /Profile retained/)
  await call("browser.close", {})
  await call("browser.navigate", { url })
  assert.match(text(await call("browser.snapshot", {})), /Browser notebook/)
  const denied = await browser.tools.find(tool => tool.definition.name === "browser.navigate")!.execute({ url: 'file:///etc/passwd' }, { id: 'file', signal: AbortSignal.timeout(10000) })
  assert.equal(denied.isError, true)
  assert.match(String(denied.content), /before changing any page or tab/)
  assert.match(String(denied.content), /machine\.service\.start/)
  assert.equal(browser.view.page?.url, url + '/')
  assert.equal(submitted, 'Cedar', 'Restart and cancellation must not resubmit the form')

  // The human view and MCP tools share both page selection and the actual DOM.
  const signal = AbortSignal.timeout(15000)
  const observer = new AbortController()
  const stream = browser.view.subscribe(AbortSignal.any([signal, observer.signal]))
  let latest: any
  for await (const value of stream) {
    latest = value
    if (latest.type === 'frame') break
  }
  assert.equal(Buffer.from(latest.data, 'base64').subarray(0, 2).toString('hex'), 'ffd8')
  const state = await browser.view.read(signal) as any
  const pageId = state.active
  await browser.view.send({ action: 'resize', pageId, width: 640, height: 480 }, signal)
  await browser.view.send({ action: 'click', pageId, width: 640, height: 480, x: 85, y: 88, button: 'left', count: 1 }, signal)
  // Coordinate input is checked against a real, deterministic fixture.
  await browser.view.send({ action: 'key', pageId, key: 'ControlOrMeta+A' }, signal)
  await browser.view.send({ action: 'text', pageId, text: 'Human input' }, signal)
  assert.match(text(await call("browser.snapshot", {})), /Human input/)
  await browser.view.send({ action: 'click', pageId, width: 640, height: 480, x: 35, y: 220, button: 'left', count: 2 }, signal)
  assert.match(text(await call("browser.snapshot", {})), /Clicks: 1/, 'One delivered click must remain one click, even with a double-click detail')
  await browser.view.send({ action: 'new' }, signal)
  const two = await browser.view.read(signal) as any
  assert.equal(two.tabs.length, 2)
  assert.notEqual(two.active, pageId)
  await assert.rejects(browser.view.send({ action: 'text', pageId, text: 'Wrong tab' }, signal), /tab changed/)
  await browser.view.send({ action: 'select', pageId }, signal)
  assert.match(text(await call("browser.snapshot", {})), /Human input/)
  await call("browser.tabs", { action: 'select', index: 1 })
  assert.equal((await browser.view.read(signal) as any).active, two.active)
  await call("browser.tabs", { action: 'close', index: 1 })
  assert.equal((await browser.view.read(signal) as any).active, pageId)
  await assert.rejects(browser.view.send({ action: 'navigate', url: 'file:///etc/passwd' }, signal), /HTTP/)
  await assert.rejects(browser.view.send({ action: 'resize', pageId, width: 1e9, height: 480 }, signal), /coordinates/)
  const failedTab = await browser.tools.find(tool => tool.definition.name === "browser.tabs")!.execute(
    { action: 'new', url: 'file:///etc/passwd' }, { id: 'failed-tab', signal })
  assert.equal(failedTab.isError, true)
  const failedState = await browser.view.read(signal) as any
  assert.equal(failedState.tabs.length, 1)
  assert.equal(failedState.active, pageId, 'Refused URLs cannot create or select a tab')
  assert.equal(submitted, 'Cedar', 'Observation and dock input must not resubmit the earlier form')
  // A closed observation does not close the underlying browser.
  assert.match(text(await call("browser.snapshot", {})), /Human input/)
})
