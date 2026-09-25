import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Browser } from '../adapters/browser/browser.ts'
import { readContent } from '../machine/ports/content.ts'
import type { Json } from '../machine/history/value.ts'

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
    response.end(`<!doctype html><title>Berry browser witness</title><h1>Browser notebook</h1>
      <form action="/submit"><label>Note<input name="note"></label><button>Save note</button></form>
      <p id="cookie"></p><script>document.querySelector('#cookie').textContent = document.cookie.includes('berry=retained') ? 'Profile retained' : 'Fresh profile'; document.cookie='berry=retained; max-age=3600; path=/'</script>`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const configuration = { workspace, profile: join(directory, 'profile'), headless: true, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin' } }
  let browser = await Browser.create(configuration)
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }) })
  const call = async (name: string, args: Json, signal = AbortSignal.timeout(30000)) => {
    const result = await browser.tools.find(tool => tool.definition.name === name)!.execute(args, { id: name, signal })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return result.content
  }
  const text = (value: Json) => readContent(value)!.parts.filter(part => 'text' in part).map(part => part.text).join('\n')
  await call('browser_navigate', { url })
  const first = text(await call('browser_snapshot', {}))
  assert.match(first, /Browser notebook/)
  assert.match(first, /Fresh profile/)
  const input = /textbox "Note" \[ref=([^\]]+)\]/.exec(first)?.[1]
  assert.ok(input, first)
  await call('browser_type', { target: input, text: 'Cedar' })
  const snapshot = text(await call('browser_snapshot', {}))
  const save = /button "Save note" \[ref=([^\]]+)\]/.exec(snapshot)?.[1]
  assert.ok(save, snapshot)
  await call('browser_click', { target: save })
  assert.match(text(await call('browser_snapshot', {})), /Saved: Cedar/)
  assert.equal(submitted, 'Cedar')
  const screenshot = readContent(await call('browser_take_screenshot', { scale: 'css' }))!
  const image = screenshot.parts.find(part => 'raw' in part)
  assert.ok(image && 'raw' in image)
  assert.equal(Buffer.from(image.raw, 'base64').subarray(1, 4).toString(), 'PNG')
  await call('browser_navigate_back', {})
  assert.match(text(await call('browser_snapshot', {})), /Browser notebook/)
  await call('browser_tabs', { action: 'new', url })
  assert.match(text(await call('browser_tabs', { action: 'list' })), /Berry browser witness/)
  const controller = new AbortController()
  const navigation = call('browser_navigate', { url: `${url}/hang` }, controller.signal)
  const rejected = assert.rejects(navigation)
  await arrived
  const busy = await browser.tools.find(tool => tool.definition.name === 'browser_snapshot')!.execute({}, { id: 'busy', signal: AbortSignal.timeout(5000) })
  assert.equal(busy.isError, true)
  controller.abort()
  await rejected
  await call('browser_navigate', { url })
  assert.match(text(await call('browser_snapshot', {})), /Profile retained/)
  await browser.close()
  browser = await Browser.create(configuration)
  await call('browser_navigate', { url })
  assert.match(text(await call('browser_snapshot', {})), /Profile retained/)
  await call('browser_close', {})
  await call('browser_navigate', { url })
  assert.match(text(await call('browser_snapshot', {})), /Browser notebook/)
  const denied = await browser.tools.find(tool => tool.definition.name === 'browser_navigate')!.execute({ url: 'file:///etc/passwd' }, { id: 'file', signal: AbortSignal.timeout(10000) })
  assert.equal(denied.isError, true)
  assert.equal(submitted, 'Cedar', 'Restart and cancellation must not resubmit the form')
})
