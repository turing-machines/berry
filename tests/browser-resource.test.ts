import {test} from 'node:test'
import assert from 'node:assert/strict'
import {access, mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {chromium} from 'playwright-core'
import {Resource} from '../machine/resource.ts'
import {BrowserResource} from '../machine/browser.ts'
import {Component, ComponentScope} from '../machine/component.ts'
import {PlaywrightBrowserComponent} from '../components/browser/component.ts'
import {PlaywrightBrowserResource} from '../components/browser/resource.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {readContent} from '../machine/ports/content.ts'
import type {Json} from '../machine/memory/value.ts'

const environment = {PATH: process.env.PATH ?? '/usr/bin:/bin'}
const text = (value: Json) => readContent(value)!.parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n')
async function call(resource: BrowserResource, name: string, args: Json, signal = AbortSignal.timeout(15000)) {
  const result = await resource.bindings.find(binding => binding.id === name)!.tool!.execute(args, {id: name, signal})
  assert.equal(result.isError, false, JSON.stringify(result.content))
  return text(result.content)
}

test('browser bindings pin configured scope and keep host bridge locators separate from identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-browser-identity-'))
  const configuration = {workspace: directory, profile: join(directory, 'profile'), headless: true, environment}
  const resource = new PlaywrightBrowserResource('browser', configuration)
  const same = new PlaywrightBrowserResource('browser', {...configuration, environment: {...environment, UNRELATED: 'changed'}})
  t.after(async () => {await resource.close(); await same.close(); await rm(directory, {recursive: true, force: true})})
  assert.ok(resource instanceof Resource && resource instanceof BrowserResource)
  assert.ok(!(resource instanceof Component))
  assert.equal(resource.id, 'browser')
  assert.equal(resource.component, 'browser')
  assert.deepEqual(resource.interfaces, [{name: 'berry.browser', version: 1}])
  assert.ok(Object.isFrozen(resource.interfaces) && Object.isFrozen(resource.interfaces[0]))
  assert.equal(resource.identity, same.identity)
  Object.assign(configuration, {headless: false})
  await resource.open(); await same.open()
  assert.equal(resource.version, same.version, 'Construction captures settings before external mutation')
  for (const patch of [{profile: join(directory, 'other')}, {workspace: join(directory, 'other')},
    {executablePath: '/another/chromium'}, {headless: false}, {cdpEndpoint: 'http://127.0.0.1:1234'}]) {
    const changed = new PlaywrightBrowserResource('browser', {...configuration, headless: true, ...patch})
    assert.notEqual(resource.identity, changed.identity)
    await changed.close()
  }
  const other = new PlaywrightBrowserResource('another-installation', {...configuration, headless: true})
  assert.notEqual(resource.identity, other.identity)
  await other.close()
  const host = new PlaywrightBrowserResource('browser', {...configuration, embedded: true, cdpEndpoint: 'ws://127.0.0.1:1234/first'})
  const reopened = new PlaywrightBrowserResource('browser', {...configuration, embedded: true, cdpEndpoint: 'ws://127.0.0.1:2345/next'})
  assert.equal(host.identity, reopened.identity)
  const remote = new PlaywrightBrowserResource('browser', {...configuration, cdpEndpoint: 'ws://127.0.0.1:1234/first'})
  const replacement = new PlaywrightBrowserResource('browser', {...configuration, cdpEndpoint: 'ws://127.0.0.1:2345/next'})
  assert.notEqual(remote.identity, replacement.identity)
  for (const owner of [host, reopened, remote, replacement]) await owner.close()
})

test('component activation publishes one resource to Tools and UI and close fences queued work', {timeout: 45000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-browser-owner-'))
  const workspace = new Workspace(directory), arrived = Promise.withResolvers<void>()
  let visits = 0
  const server = createServer((request, response) => {
    visits++
    if (request.url === '/hang') {arrived.resolve(); return}
    response.end('<title>Independent owner</title><h1>Still open</h1>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const component = new PlaywrightBrowserComponent({workspace, state: join(directory, 'state'), environment, clock: new SystemClock()},
    {id: 'browser', version: 1, selection: {package: PlaywrightBrowserComponent.package, enabled: true, dependencies: {}, configuration: {headless: true}}})
  const scope = new ComponentScope([component])
  const independent = new PlaywrightBrowserResource('independent', {workspace: directory, profile: join(directory, 'independent'), headless: true, environment})
  t.after(async () => {
    await scope.close(); await independent.close(); await workspace.close()
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, {recursive: true, force: true})
  })
  await scope.open(); await independent.open()
  const contribution = scope.get(component), resource = component.resource!
  assert.ok(resource instanceof BrowserResource)
  assert.equal(contribution.channels![0], resource.view)
  for (const binding of contribution.bindings!) {
    assert.ok('tool' in binding)
    assert.equal(binding.tool, resource.tools.find(tool => tool.definition.name === binding.id))
  }
  assert.match(await call(independent, "independent.navigate", {url}), /Still open/)
  // Browsing leaves nothing in the person's workspace until the browser saves a file there.
  await assert.rejects(access(join(directory, 'browser')), {code: 'ENOENT'})
  const active = assert.rejects(call(resource, "browser.navigate", {url: url + '/hang'}))
  await arrived.promise
  const queued = assert.rejects(call(resource, "browser.navigate", {url: url + '/must-not-run'}))
  const before = visits
  await scope.close()
  await Promise.all([active, queued])
  assert.equal(visits, before, 'Shutdown never dispatches queued work')
  await assert.rejects(resource.open(), /closed/)
  await assert.rejects(call(resource, "browser.snapshot", {}), /closed/)
  assert.match(await call(independent, "independent.snapshot", {}), /Still open/, 'Another resource keeps its context')
})

test('CDP release preserves external pages and explicit tab close affects only the named tab', {timeout: 45000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-browser-borrowed-')), profile = join(directory, 'external')
  const context = await chromium.launchPersistentContext(profile, {channel: 'chromium', chromiumSandbox: true,
    headless: true, args: ['--remote-debugging-port=0'], env: environment})
  const [port, endpoint] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n')
  const configuration = {workspace: directory, profile: join(directory, 'connection'), headless: true, environment,
    cdpEndpoint: `ws://127.0.0.1:${port}${endpoint}`}
  const page = context.pages()[0]!
  await page.setContent('<title>External page</title><h1>Retained external work</h1>')
  const otherContext = await context.browser()!.newContext(), otherPage = await otherContext.newPage()
  await otherPage.setContent('<title>Other context</title>')
  const resource = new PlaywrightBrowserResource('remote', configuration)
  const reopened = new PlaywrightBrowserResource('remote', configuration)
  const externalIndex = async (owner: BrowserResource) => {
    const tabs = await call(owner, "remote.tabs", {action: 'list'})
    const index = Number(/^[-*] (\d+):.*External page/m.exec(tabs)?.[1])
    assert.ok(Number.isSafeInteger(index), tabs)
    return index
  }
  const inspectExternal = async (owner: BrowserResource) => {
    await call(owner, "remote.tabs", {action: 'select', index: await externalIndex(owner)})
    return call(owner, "remote.snapshot", {})
  }
  t.after(async () => {await resource.close(); await reopened.close(); await otherContext.close(); await context.close(); await rm(directory, {recursive: true, force: true})})
  await resource.open()
  assert.equal((await resource.view.read(AbortSignal.timeout(1000)) as {embedded: boolean}).embedded, false, 'Remote CDP is not implicitly a native desktop view')
  assert.match(await inspectExternal(resource), /Retained external work/)
  await Promise.all([resource.close(), resource.close()])
  assert.equal(page.isClosed(), false)
  assert.equal(await page.title(), 'External page')
  assert.equal(await otherPage.title(), 'Other context')
  await reopened.open()
  assert.equal(reopened.identity, resource.identity)
  assert.equal(reopened.version, resource.version)
  assert.match(await inspectExternal(reopened), /Retained external work/)
  assert.match(await call(reopened, "remote.close", {}), /without requesting closure of external pages/)
  assert.equal(page.isClosed(), false, 'Closing a borrowed use does not close the external page')
  assert.equal(await otherPage.title(), 'Other context')
  assert.ok(context.browser()!.isConnected(), 'The external browser service is still owned by its launcher')
  assert.match(await inspectExternal(reopened), /Retained external work/)
  await call(reopened, "remote.tabs", {action: 'close', index: await externalIndex(reopened)})
  assert.equal(page.isClosed(), true, 'A selected tab can still be explicitly closed')
  assert.equal(await otherPage.title(), 'Other context')
})
