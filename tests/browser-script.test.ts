import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {PlaywrightBrowserResource} from '../components/browser/resource.ts'
import {readContent} from '../machine/ports/content.ts'
import type {Json} from '../machine/memory/value.ts'

const page = `<!doctype html><title>Diary</title>
<label>Note <input id="note"></label><button id="add">Add</button>
<label>Photo <input id="photo" type="file"></label><p role="status" id="shown"></p>
<ul id="list"></ul><button id="remove">Remove</button>
<script>
  add.onclick = () => { const item = document.createElement('li'); item.textContent = note.value; list.append(item) }
  photo.onchange = () => { shown.textContent = photo.files[0].name + ' ' + photo.files[0].size }
  remove.onclick = () => { if (confirm('Remove all?')) list.replaceChildren() }
</script>`

test('a page is verified by one script run whole, which reaches only page operations', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-browser-script-'))
  const server = createServer((_request, response) => response.writeHead(200, {'content-type': 'text/html'}).end(page))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/`
  const resource = new PlaywrightBrowserResource('browser', {workspace: directory, profile: join(directory, 'profile'), headless: true,
    environment: {PATH: process.env.PATH ?? '/usr/bin:/bin'}})
  t.after(async () => {await resource.close(); server.close(); await rm(directory, {recursive: true, force: true})})
  await resource.open()
  const tool = resource.tools.find(tool => tool.definition.name === 'browser.run_code')!
  const run = async (args: Json) => {
    const result = await tool.execute(args, {id: 'script', signal: AbortSignal.timeout(60000)})
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return readContent(result.content)!.parts
  }
  const text = (parts: Awaited<ReturnType<typeof run>>) => parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n')

  await writeFile(join(directory, 'food.jpg'), Buffer.alloc(39389, 7))
  await writeFile(join(directory, 'verify.js'), `async page => {
    await page.goto(${JSON.stringify(url)})
    await page.getByLabel('Note').fill('ZEBRA-PLUM-TART lunch')
    await page.getByRole('button', {name: 'Add'}).click()
    await page.getByLabel('Photo').setInputFiles('food.jpg')
    const items = await page.getByRole('listitem').allTextContents()
    const rows = await page.getByRole('listitem').all()
    const first = await rows[0].textContent()
    const title = await page.evaluate(() => document.title)
    await page.keyboard.press('Tab')
    await page.getByRole('button', {name: 'Remove'}).click()
    return {items, first, title, status: await page.getByRole('status').textContent(), after: await page.getByRole('listitem').count(), shot: await page.screenshot()}
  }`)
  const verified = await run({filename: 'verify.js'})
  assert.match(text(verified), /"items":\["ZEBRA-PLUM-TART lunch"\],"first":"ZEBRA-PLUM-TART lunch","title":"Diary","status":"food.jpg 39389","after":0,"shot":"\[image 1\]"/)
  assert.ok(verified.some(part => 'mediaType' in part && part.mediaType === 'image/png'), 'A returned screenshot is an image the model sees')

  // The script runs in the guest runtime with no host capability, and only page operations reach the browser.
  assert.match(text(await run({code: 'async () => [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof Date].join()'})),
    /Returned value \(observed data\): "undefined,undefined,undefined,undefined,undefined"/)
  for (const [code, refusal] of [
    ['async () => (await import("node:fs")).readFileSync("/etc/hostname", "utf8")', /.+/],
    ['async page => page.context().cookies()', /page\.context is not available to a verification script/],
    ['async page => page.request.get("http://127.0.0.1:1/")', /page\.request is not available/],
    [`async page => { await page.goto(${JSON.stringify(url)}); await page.screenshot({path: "shot.png"}) }`, /does not write files/],
    [`async page => { await page.goto(${JSON.stringify(url)}); await page.getByLabel("Photo").setInputFiles("../outside.jpg") }`, /inside the workspace only/],
    ['async page => page.goto("file:///etc/hostname")', /HTTP\(S\) URL/],
  ] as const) assert.match(text(await run({code})), new RegExp('The script stopped: .*(' + refusal.source + ')'), code)

  // A failing check reports the operation that failed and leaves the browser in service.
  const failed = text(await run({code: `async page => { await page.goto(${JSON.stringify(url)}); await page.getByRole("button", {name: "Missing"}).click({timeout: 500}) }`}))
  assert.match(failed, /The script stopped: page\.getByRole\.click: .*Timeout 500ms/)
  assert.match(text(await run({code: `async page => { await page.goto(${JSON.stringify(url)}); return page.title() }`})), /Returned value \(observed data\): "Diary"/)
  const both = await tool.execute({code: 'async () => 1', filename: 'verify.js'}, {id: 'both', signal: AbortSignal.timeout(5000)})
  assert.equal(both.isError, true)
})
