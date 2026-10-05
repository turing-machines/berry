import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, mkdirSync, linkSync, symlinkSync, readdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {PlaywrightBrowserResource} from '../../../components/browser/resource.ts'

if (process.platform !== 'win32' || !process.argv[2]) throw Error('Supply the isolated Windows executable using native Node')
const directory = mkdtempSync(join(tmpdir(), 'berry-browser-downloads-'))
console.log(directory)
const installed = dirname(resolve(process.argv[2])), root = fileURLToPath(new URL('../../../', import.meta.url))
for (const entry of readdirSync(installed, {withFileTypes: true})) {
  if (entry.name === 'resources') continue
  if (entry.isDirectory()) symlinkSync(join(installed, entry.name), join(directory, entry.name), 'junction')
  else linkSync(join(installed, entry.name), join(directory, entry.name))
}
mkdirSync(join(directory, 'resources/app'), {recursive: true})
writeFileSync(join(directory, 'resources/app/package.json'), JSON.stringify({name: 'berry-download-test', version: '1.0.0', type: 'module', main: 'main.cjs'}))
writeFileSync(join(directory, 'resources/app/main.cjs'), `
const fail = error => {require('node:fs').writeFileSync(require('node:path').join(process.env.BERRY_BROWSER_TEST_DIRECTORY, 'error.txt'), String(error.stack || error)); require('electron').app.exit(1)};
process.on('uncaughtException', fail); process.on('unhandledRejection', fail);
import(${JSON.stringify(new URL('../../../tests/fixtures/browser-host.mjs', import.meta.url).href)}).catch(fail);
`)
const environment = {...process.env, BERRY_BROWSER_TEST_DIRECTORY: directory,
  BERRY_BROWSER_HOST_MODULE: process.argv[3] ?? join(root, 'clients/desktop/browser.mjs')}
delete environment.ELECTRON_RUN_AS_NODE
delete environment.OPENROUTER_API_KEY
const child = spawn(join(directory, 'Berry.exe'), [], {cwd: directory, env: environment, stdio: ['ignore', 'ignore', 'pipe']})
const exited = once(child, 'exit')
let stderr = '', browser, connection
child.stderr.on('data', data => {stderr = (stderr + data).slice(-8192)})
const site = createServer((request, response) => {
  if (request.url === '/file') {
    response.writeHead(200, {'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.txt"'})
    response.end('HTTP download'); return
  }
  response.setHeader('content-type', 'text/html')
  response.end(`<!doctype html><title>Download witness</title><a id="http" href="/file">HTTP export</a>
    <button id="blob" onclick="const a=document.createElement('a'); a.href=window.URL.createObjectURL(new Blob(['Blob download'])); a.download='report.txt'; a.click()">Blob export</button>`)
})
const control = async action => {
  const response = await fetch(connection.control + '/' + action, {signal: AbortSignal.timeout(5000)})
  assert.equal(response.status, 200); return response.json()
}
try {
  const deadline = Date.now() + 30000
  while (!existsSync(join(directory, 'ready.json'))) {
    if (child.exitCode !== null || Date.now() > deadline) throw Error('Guest host did not start: ' + stderr
      + (existsSync(join(directory, 'error.txt')) ? readFileSync(join(directory, 'error.txt'), 'utf8') : ''))
    await delay(50)
  }
  connection = JSON.parse(readFileSync(join(directory, 'ready.json'), 'utf8'))
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
  const call = async (name, args) => {
    const result = await browser.tools.find(tool => tool.definition.name === name).execute(args, {id: name, signal: AbortSignal.timeout(15000)})
    assert.equal(result.isError, false, JSON.stringify(result)); return JSON.stringify(result.content)
  }
  for (let round = 0; round < 2; round++) {
    browser = await new PlaywrightBrowserResource('browser', {embedded: true, headless: true, workspace: directory, profile: join(directory, 'unused'), environment: {}, cdpEndpoint: connection.endpoint}).open()
    await call('browser_navigate', {url: `http://127.0.0.1:${site.address().port}/`})
    const before = await control('state')
    for (const target of ['#http', '#blob']) {
      assert.match(await call('browser_click', {target}), /Downloaded file/)
      await call('browser_snapshot', {})
    }
    const after = await control('state')
    assert.deepEqual(after, before, 'Downloads must not show/focus a window or disable the shell')
    assert.equal(after.dialogs, 0)
    const files = readdirSync(join(directory, 'browser')).filter(file => file.startsWith('report'))
    assert.equal(files.length, (round + 1) * 2, 'Repeated suggested filenames must not overwrite previous downloads')
    assert.deepEqual(files.map(file => readFileSync(join(directory, 'browser', file), 'utf8')).sort(),
      Array.from({length: round + 1}, () => ['HTTP download', 'Blob download']).flat().sort())
    await browser.close(); browser = undefined
  }
  writeFileSync(join(directory, 'report.json'), JSON.stringify({status: 'passed', hostModule: environment.BERRY_BROWSER_HOST_MODULE,
    checks: ['HTTP', 'blob', 'duplicate filenames', 'reconnect', 'no native dialogs or focus', 'ordinary MCP tools, no observer']}))
  console.log('PASS independent Windows guest downloads')
} finally {
  await browser?.close()
  if (connection) await control('close').catch(() => {})
  if (child.exitCode === null) child.kill()
  await exited
  site.closeAllConnections(); await new Promise(resolve => site.close(() => resolve()))
}
