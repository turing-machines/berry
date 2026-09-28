import {_electron} from '@playwright/test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {pathToFileURL} from 'node:url'

if (process.platform !== 'win32') throw new Error('Run with native Windows Node')
const executable = process.argv[2]
if (!executable) throw new Error('Supply the installed Berry executable')
const directory = mkdtempSync(join(tmpdir(), 'berry-browser-observations-'))
console.log(directory)
const {Browser} = await import(pathToFileURL(join(dirname(executable), 'resources/runtime/host/adapters/browser/browser.ts')))
const environment = {...process.env}
delete environment.OPENROUTER_API_KEY
const app = await _electron.launch({executablePath: executable, args: [`--user-data-dir=${join(directory, 'profile')}`], env: environment, timeout: 60000})
// This observer also attaches to guest pages. Leave their dialogs to the
// machine's browser driver; Playwright otherwise dismisses them automatically.
app.context().on('dialog', () => {})
let browser, writes = 0
const site = createServer((request, response) => {
  if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return }
  if (request.url === '/missing') { response.writeHead(404, {'content-type': 'text/plain'}); response.end('missing desktop data'); return }
  if (request.url === '/save') { writes++; response.end('saved'); return }
  response.setHeader('content-type', 'text/html')
  response.end(`<!doctype html><title>Desktop diagnostics</title><h1>Desktop diagnostics</h1><p id="status">Unsaved</p><button onclick="fetch('/save').then(()=>{document.querySelector('#status').textContent='Acknowledged';console.error('saved then failed')})">Save</button><button id="confirm" onclick="document.querySelector('#decision').textContent=confirm('Apply the change?')?'Change applied':'Change declined'">Confirm change</button><p id="decision"></p><script>console.error('desktop console witness');fetch('/missing');throw new Error('desktop exception witness')</script>`)
})
try {
  // Exercise the exact packaged guest owner and adapter without provider calls
  // or touching the user's machine. The ordinary application's host stays idle.
  await app.firstWindow()
  const endpoint = await app.evaluate(async ({app, BrowserWindow}, directory) => {
    const {join} = process.getBuiltinModule('node:path')
    const require = process.getBuiltinModule('node:module').createRequire(join(app.getAppPath(), 'main.mjs'))
    const {BrowserHost} = require('./browser.mjs')
    globalThis.observationBrowser = new BrowserHost(BrowserWindow.getAllWindows()[0], join(directory, 'guest'))
    const endpoint = await globalThis.observationBrowser.listen()
    globalThis.observationBrowser.present({x: 0, y: 80, width: 900, height: 650})
    return endpoint
  }, directory)
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${site.address().port}/`
  browser = await Browser.create({workspace: directory, profile: join(directory, 'unused-profile'), headless: false, environment: {}, cdpEndpoint: endpoint})
  const call = async (name, args) => {
    const result = await browser.tools.find(tool => tool.definition.name === name).execute(args, {id: name, signal: AbortSignal.timeout(30000)})
    assert.equal(result.isError, false, JSON.stringify(result))
    return result.content.parts.map(part => part.text ?? '').join('\n')
  }
  const opened = await call('browser_navigate', {url})
  assert.match(opened, /desktop console witness/)
  assert.match(opened, /desktop exception witness/)
  assert.match(opened, /404/)
  const snapshot = await call('browser_snapshot', {})
  const target = /button "Save" \[ref=([^\]]+)\]/.exec(snapshot)?.[1]
  assert.ok(target)
  const clicked = await call('browser_click', {target})
  assert.match(clicked, /saved then failed/)
  assert.match(clicked, /Acknowledged/)
  assert.equal(writes, 1)
  const network = await call('browser_network_requests', {static: true})
  const index = /^(\d+)\. .*\/missing/m.exec(network)?.[1]
  assert.ok(index, network)
  assert.match(await call('browser_network_request', {index: Number(index), part: 'response-body'}), /missing desktop data/)
  assert.match(await call('browser_console_messages', {level: 'error'}), /desktop exception witness/)
  assert.match(await call('browser_click', {target: '#confirm'}), /browser_handle_dialog/)
  assert.match(await call('browser_handle_dialog', {accept: false}), /Change declined/)
  await call('browser_click', {target: '#confirm'})
  assert.match(await call('browser_handle_dialog', {accept: true}), /Change applied/)
  await app.evaluate(async ({BrowserWindow}, path) => {
    const window = BrowserWindow.getAllWindows()[0]
    const guest = window.contentView.children.find(view => view.webContents && view.webContents !== window.webContents && view.webContents.getURL().startsWith('http://127.0.0.1:'))
    if (!guest) throw new Error('Packaged guest was not created')
    process.getBuiltinModule('node:fs').writeFileSync(path, (await guest.webContents.capturePage()).toPNG())
  }, join(directory, 'guest.png'))
  writeFileSync(join(directory, 'report.json'), JSON.stringify({status: 'passed', platform: process.platform, writes,
    checks: ['packaged guest and adapter', 'inline console, exception and 404', 'inline post-action page state', 'successful write with rendering error', 'network response body', 'explicit console read', 'accept and decline guest dialogs without observer interference'], opened}, null, 2))
  console.log('PASS packaged Windows browser observations; no inference')
} finally {
  await browser?.close()
  await app.evaluate(async () => {await globalThis.observationBrowser?.close()}).catch(() => {})
  await app.close()
  site.closeAllConnections(); await new Promise(resolve => site.close(() => resolve()))
}
