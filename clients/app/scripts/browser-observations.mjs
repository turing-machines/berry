import {_electron, chromium} from '@playwright/test'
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
const {PlaywrightBrowserResource} = await import(pathToFileURL(join(dirname(executable), 'resources/runtime/host/components/browser/resource.ts')))
const environment = {...process.env}
delete environment.OPENROUTER_API_KEY
const app = await _electron.launch({executablePath: executable, args: [`--user-data-dir=${join(directory, 'profile')}`, '--client-port=0'], env: environment, timeout: 60000})
// This observer also attaches to guest pages. Leave their dialogs to the
// machine's browser driver; Playwright otherwise dismisses them automatically.
app.context().on('dialog', () => {})
let browser, driver, writes = 0
const site = createServer((request, response) => {
  if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return }
  if (request.url === '/missing') { response.writeHead(404, {'content-type': 'text/plain'}); response.end('missing desktop data'); return }
  if (request.url === '/save') { writes++; response.end('saved'); return }
  response.setHeader('content-type', 'text/html')
  response.end(`<!doctype html><title>Desktop diagnostics</title><style>.preview {display:flex}</style><div id="preview" class="preview" hidden>Unselected preview</div><div hidden><span style="display:block" hidden>Hidden by parent</span></div><p hidden="until-found">Findable</p><h1>Desktop diagnostics</h1><p id="status">Unsaved</p><button onclick="fetch('/save').then(()=>{document.querySelector('#status').textContent='Acknowledged';console.error('saved then failed')})">Save</button><button id="confirm" onclick="document.querySelector('#decision').textContent=confirm('Apply the change?')?'Change applied':'Change declined'">Confirm change</button><button id="prompt" onclick="document.querySelector('#decision').textContent=prompt('Name the entry','Default')??'Prompt declined'">Name entry</button><button id="alert" onclick="alert('Saved');document.querySelector('#decision').textContent='Alert closed'">Show notice</button><p id="decision"></p><script>console.error('desktop console witness');fetch('/missing');throw new Error('desktop exception witness')</script>`)
})
try {
  // Exercise the exact packaged guest owner and adapter without provider calls
  // or touching the user's machine. The ordinary application's host stays idle.
  await app.firstWindow()
  const endpoint = await app.evaluate(async ({app, BrowserWindow, dialog}, {directory, module}) => {
    const {join} = process.getBuiltinModule('node:path')
    const require = process.getBuiltinModule('node:module').createRequire(join(app.getAppPath(), 'main.mjs'))
    const {BrowserHost} = require(module || './browser.mjs')
    globalThis.nativeDialogCalls = 0
    const showMessageBox = dialog.showMessageBox
    dialog.showMessageBox = (...args) => {globalThis.nativeDialogCalls++; return showMessageBox(...args)}
    globalThis.observationBrowser = new BrowserHost(BrowserWindow.getAllWindows()[0], join(directory, 'guest'))
    const endpoint = await globalThis.observationBrowser.listen()
    globalThis.observationBrowser.present({x: 0, y: 80, width: 900, height: 650})
    return endpoint
  }, {directory, module: process.env.BERRY_BROWSER_HOST_MODULE})
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${site.address().port}/`
  browser = await new PlaywrightBrowserResource('browser', {embedded: true, workspace: directory, profile: join(directory, 'unused-profile'), headless: false, environment: {}, cdpEndpoint: endpoint}).open()
  const call = async (name, args) => {
    const result = await browser.tools.find(tool => tool.definition.name === name).execute(args, {id: name, signal: AbortSignal.timeout(30000)})
    assert.equal(result.isError, false, JSON.stringify(result))
    return result.content.parts.map(part => part.text ?? '').join('\n')
  }
  const opened = await call("browser.navigate", {url})
  assert.match(opened, /desktop console witness/)
  assert.match(opened, /desktop exception witness/)
  assert.match(opened, /404/)
  assert.match(opened, /"visible_hidden_count":1/)
  assert.match(opened, /"id":"preview","display":"flex"/)
  const snapshot = await call("browser.snapshot", {})
  const target = /button "Save" \[ref=([^\]]+)\]/.exec(snapshot)?.[1]
  assert.ok(target)
  const clicked = await call("browser.click", {target})
  assert.match(clicked, /saved then failed/)
  assert.match(clicked, /Acknowledged/)
  assert.equal(writes, 1)
  const network = await call("browser.network_requests", {static: true})
  const index = /^(\d+)\. .*\/missing/m.exec(network)?.[1]
  assert.ok(index, network)
  assert.match(await call("browser.network_request", {index: Number(index), part: 'response-body'}), /missing desktop data/)
  assert.match(await call("browser.console_messages", {level: 'error'}), /desktop exception witness/)
  const confirmation = await call("browser.click", {target: '#confirm'})
  assert.match(confirmation, /browser\.handle_dialog/)
  assert.match(confirmation, /"title":"Desktop diagnostics"/)
  assert.equal(await app.evaluate(() => globalThis.nativeDialogCalls), 0,
    'An agent-owned confirmation must never open a native modal over the user window')
  await app.evaluate(() => globalThis.observationBrowser.present(null))
  const shell = await app.firstWindow()
  await shell.getByRole('textbox', {name: 'OpenRouter API key', exact: true}).fill('independent user draft')
  assert.equal(await shell.getByRole('textbox', {name: 'OpenRouter API key', exact: true}).inputValue(), 'independent user draft')
  assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isEnabled()), true)
  assert.match(await call("browser.handle_dialog", {accept: false}), /Change declined/)
  await call("browser.click", {target: '#confirm'})
  assert.match(await call("browser.handle_dialog", {accept: true}), /Change applied/)
  // Electron replaces prompt() before Chromium's dialog manager. Preserve the
  // explicit unsupported observation; do not fabricate a prompt response.
  assert.match(await call("browser.click", {target: '#prompt'}), /prompt\(\) is not supported/)
  await call("browser.click", {target: '#alert'})
  assert.match(await call("browser.handle_dialog", {accept: true}), /Alert closed/)
  assert.equal(await app.evaluate(() => globalThis.nativeDialogCalls), 0)
  await app.evaluate(async ({BrowserWindow}, path) => {
    const window = BrowserWindow.getAllWindows()[0]
    const guest = window.contentView.children.find(view => view.webContents && view.webContents !== window.webContents && view.webContents.getURL().startsWith('http://127.0.0.1:'))
    if (!guest) throw new Error('Packaged guest was not created')
    process.getBuiltinModule('node:fs').writeFileSync(path, (await guest.webContents.capturePage()).toPNG())
  }, join(directory, 'guest.png'))
  await browser.close(); browser = undefined
  // A lost driver must release its pending dialog without applying the change.
  // Disconnect CDP without closing its pages, then reconnect to that same guest.
  driver = await chromium.connectOverCDP(endpoint, {noDefaults: true})
  const page = driver.contexts()[0].pages()[0]
  await page.goto(url)
  page.on('dialog', () => {})
  const pending = page.waitForEvent('dialog')
  const click = page.locator('#confirm').click().catch(() => {})
  await pending
  await driver.close(); driver = undefined
  await click
  driver = await chromium.connectOverCDP(endpoint, {noDefaults: true})
  const retained = driver.contexts()[0].pages()[0]
  assert.equal(await retained.locator('#decision').textContent(), 'Change declined')
  retained.once('dialog', dialog => dialog.accept())
  await retained.locator('#confirm').click()
  assert.equal(await retained.locator('#decision').textContent(), 'Change applied')
  await retained.close()
  await driver.close(); driver = undefined
  assert.equal(await app.evaluate(() => globalThis.nativeDialogCalls), 0)
  writeFileSync(join(directory, 'report.json'), JSON.stringify({status: 'passed', platform: process.platform, writes,
    checks: ['packaged guest and adapter', 'inline console, exception and 404', 'inline post-action page state', 'CSS overriding hidden observed without mutation', 'successful write with rendering error', 'network response body', 'explicit console read', 'confirm and alert handled by driver', 'unsupported Electron prompt reported', 'no native modal; user composer remains editable', 'disconnect declines pending dialog; reconnect accepts a new dialog'], opened}, null, 2))
  console.log('PASS packaged Windows browser observations; no inference')
} finally {
  await driver?.close()
  await browser?.close()
  await app.evaluate(async () => {await globalThis.observationBrowser?.close()}).catch(() => {})
  await app.close()
  site.closeAllConnections(); await new Promise(resolve => site.close(() => resolve()))
}
