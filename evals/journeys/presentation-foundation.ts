import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {instanceUIFixture} from '../../tests/fixtures/instance-ui.ts'
import {Host} from '../../composition/host.ts'
import {Api} from '../../clients/shared/api.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {history, options} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  let responseProbes = 0
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/resources/ui') && request.postData()?.includes('"operation":"response"')) responseProbes++
  })
  await session.connectLocal()
  const local = session.api
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const f = await instanceUIFixture(), token = randomUUID() + randomUUID()
  const home = await f.start('foundation-home')
  let declaration: 'available' | 'unavailable' | 'removed' | 'future' = 'available'
  const interfaceRequests: {operation: string; declaration: string}[] = []
  // A controlled protocol peer changes current owner observations while keeping
  // the actual publication, instance and full machine History intact.
  const ui: HostChannel = {...f.ui.resource, send: async (value, signal) => {
    const operation = (value as {operation?: string})?.operation
    if (operation === 'launch' || operation === 'mount') interfaceRequests.push({operation, declaration})
    const result = await f.ui.resource.send!(value, signal)
    if (operation !== 'offers' || declaration === 'available') return result
    const items = (result as {items: Record<string, Json>[]}).items
    return {items: declaration === 'removed' ? [] : items.map(item => declaration === 'unavailable'
      ? {...item, available:false, reason:'Controlled interface access is unavailable.'} : {...item, format:'future/42'})}
  }}
  const limits = {calls: 32, steps: 96, concurrency: 2, timeout: 180000}
  const host = new Host(f.machine, {token, clientOrigin: new URL(page.url()).origin, entry: f.entry, executionId: home, limits}, f.clock,
    [ui, f.hosting.resource, account])
  const api = new Api({url: await host.listen(), token}, fetch)
  try {
    const graph = await f.machine.prepare(packageBundle(buildComposition([{path: 'board.md', content: `---
name: board
description: A graphical-only controlled board.
language: javascript
---
export default () => null`}], 'board', [], [], [], [
      {uri: 'file:///board.html', mimeType: 'text/html', blob: Buffer.from('<!doctype html><html><body><h1>Graphical workspace</h1><label>Board note <input aria-label="Board note"></label></body></html>').toString('base64')},
    ], [{name: 'board', title: 'Board', fallback: 'A graphical workspace', format: 'html', entry: 'board', index: 'file:///board.html', actions: []}]),
    {name: 'test/board', version: '1'}, {board: {title: 'Graphical board', description: 'A graphical-only board', entry: 'board'}}), [])
    const finite = await f.machine.prepare(packageBundle(buildComposition([{path: 'finite.md', content: `---
name: finite
description: Emit finite output and finish.
language: javascript
port: {input: false, output: true, limits: {messages: 8, bytes: 8192, pending: 1}}
---
export default (input, tools, context) => {context.emit('Finite output.'); context.emit({parts: [{mediaType: 'text/plain', raw: 'UmV0YWluZWQgcmVwb3J0Lg==', filename: 'report.txt'}]}); return {answer: 42}}`}], 'finite'),
    {name: 'test/finite', version: '1'}, {finite: {title: 'Finite result', description: 'One finite result', entry: 'finite'}}), [])
    await f.machine.selectInstallation('board', 0, graph)
    await f.machine.selectInstallation('finite', 0, finite)
    await session.connectRemote({url: api.url, token, sameHost: true})
    const foreignBrowser = await page.evaluate<string>(`(async () => {
      try {await window.berry.browser.present({x:0,y:0,width:400,height:300});return 'unexpected admission'}
      catch(error){return error instanceof Error?error.message:String(error)}
    })()`)
    assert.match(foreignBrowser,/Embedded browser belongs to the local machine/)
    await page.setViewportSize({width: 1280, height: 900})
    const composer = page.getByRole('textbox', {name: 'Message', exact: true})
    await expect(composer).toBeEditable()
    await expect(page.frameLocator('iframe[title="Instance notes"]').getByRole('button', {name: 'Load saved', exact: true})).toBeVisible()
    await composer.fill('save: one admitted input')
    await page.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(page.getByText(/"value":\["one admitted input"\]/)).toBeVisible()
    await composer.fill('Main window draft')
    const executions = f.machine.executions.map(item => item.id)
    await page.getByRole('button', {name: 'Instance notes', exact: true}).click()
    await expect(page.locator('iframe[title="Instance notes"]')).toHaveCount(0)
    await page.getByRole('button', {name: 'Instance notes', exact: true}).click()
    await expect(page.locator('iframe[title="Instance notes"]')).toBeVisible()
    assert.deepEqual(f.machine.executions.map(item => item.id), executions, 'Switching a renderer does not dispatch another execution')
    await expect(composer).toHaveValue('Main window draft')
    await session.evidence.save('dual.png', await page.screenshot(), 'image/png')
    const admitted = interfaceRequests.length
    declaration = 'unavailable'
    await expect(page.getByText('Controlled interface access is unavailable.', {exact:true})).toBeVisible()
    await expect(page.locator('iframe[title="Instance notes"]')).toHaveCount(0)
    await expect(composer).toHaveValue('Main window draft')
    assert.equal(interfaceRequests.length,admitted,'Changed availability cannot mount or republish a stale offer')
    declaration = 'removed'
    await expect(page.getByText('The selected interface is no longer available.', {exact:true})).toBeVisible()
    declaration = 'future'
    // The original reference keeps its format; same-name replacement never
    // silently inherits an already-open selection.
    await expect.poll(()=>interfaceRequests.length).toBe(admitted)
    // Choosing again lives beside the interface, in the dock.
    await page.locator('#workspace-dock:visible').getByRole('button',{name:'Choose interface',exact:true}).click()
    await expect(page.getByText('This client does not support this interface format.',{exact:true})).toBeVisible()
    await expect(composer).toHaveValue('Main window draft')
    assert.equal(interfaceRequests.length,admitted)
    await session.evidence.save('unsupported.png',await page.screenshot(),'image/png')
    declaration = 'available'
    await expect(page.getByRole('button',{name:'Instance notes',exact:true})).toBeEnabled()
    await page.getByRole('button',{name:'Instance notes',exact:true}).click()
    await expect(page.locator('iframe[title="Instance notes"]')).toBeVisible()
    assert.deepEqual(f.machine.executions.map(item=>item.id),executions)
    const opening = session.app.waitForEvent('window')
    await options(page)
    await page.getByRole('menuitem', {name: 'Open in new window', exact: true}).click()
    const independent = await opening
    await independent.waitForLoadState()
    const otherComposer = independent.getByRole('textbox', {name: 'Message', exact: true})
    await expect(otherComposer).toBeEditable()
    await otherComposer.fill('Independent draft')
    await expect(composer).toHaveValue('Main window draft')
    await expect(independent.locator('iframe[title="Instance notes"]')).toBeVisible()
    assert.deepEqual(f.machine.executions.map(item => item.id), executions, 'An independent observer retains the same work')
    await session.evidence.save('independent.png', await independent.screenshot(), 'image/png')
    await independent.getByRole('button', {name: 'Agent menu', exact: true}).click()
    await independent.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
    assert.equal(f.machine.inspect(home).outcome, null, 'Closing an observer cannot cancel the conversation')
    const installed = (await api.info(session.signal)).agents
    const openFinite = async (name: string, request: string) => {
      const agent = installed.find(item => item.name === name)!
      const instance = await api.startAgent(agent.id, request, session.signal)
      await session.wait(() => api.status(instance, session.signal), value => value.outcome !== null)
      await history(page)
      await page.getByTestId('instance-' + instance).getByRole('button', {name: /^Open /}).click()
      return instance
    }
    const board = await openFinite('board', 'board-once')
    await expect(page.frameLocator('iframe[title="Board"]').getByRole('heading', {name: 'Graphical workspace', exact: true})).toBeVisible()
    await expect(composer).toHaveCount(0)
    await session.evidence.save('graphics.png', await page.screenshot(), 'image/png')
    const result = await openFinite('finite', 'finite-once')
    await expect(page.getByTestId('execution-output').getByText('Finite output.', {exact: true})).toBeVisible()
    await expect(page.getByText('report.txt', {exact: true})).toBeVisible()
    await expect(page.getByText(/"answer":\s*42/)).toBeVisible()
    await expect(composer).toHaveCount(0)
    await session.evidence.save('finite.png', await page.screenshot(), 'image/png')
    assert.equal(responseProbes, 0, 'Ordinary output cannot request a generated interface by having source provenance')
    await expect(page.getByText('Machine rejected the operation', {exact: true})).toHaveCount(0)
    await page.getByRole('button', {name: 'Home', exact: true}).click()
    await expect(composer).toHaveValue('Main window draft')
    await page.setViewportSize({width: 390, height: 740})
    await page.getByRole('button', {name: 'Instance notes', exact: true}).click()
    await expect(composer).toHaveValue('Main window draft')
    await session.evidence.save('narrow.png', await page.screenshot(), 'image/png')
    const inputCount = (await f.machine.read(home)).records.filter(record => record.direction === 'input').length
    assert.equal(inputCount, 1)
    // A connection through loopback may be a tunnel. Removing the explicit
    // same-host route must refuse local sites even though the API still works.
    const beforeRemote=f.machine.executions.map(item=>item.id), beforeRemoteRequests=interfaceRequests.length
    await page.setViewportSize({width:1280,height:900})
    await session.connectRemote({url:api.url,token,sameHost:false})
    await expect(composer).toHaveValue('Main window draft')
    // The earlier narrow-view toggle may have closed this view. Exercise the
    // selected interface before asserting its route refusal; a hidden panel
    // does not promise to display a warning elsewhere in the conversation.
    const interfaceButton=page.getByRole('button',{name:'Interface',exact:true})
    if(await interfaceButton.getAttribute('aria-selected')!=='true')await interfaceButton.click()
    await expect(page.getByText('This interface is hosted on the machine device. Open Berry on that device to use it.',{exact:true})).toBeVisible()
    await expect(page.locator('iframe[title="Instance notes"]')).toHaveCount(0)
    assert.deepEqual(f.machine.executions.map(item=>item.id),beforeRemote)
    assert.equal(interfaceRequests.length,beforeRemoteRequests,'Unsupported routes refuse before publication or mounting')
    await session.evidence.save('remote.png',await page.screenshot(),'image/png')
    await session.evidence.json('interface-requests',interfaceRequests)
    await session.evidence.json('result', {sameWork: true, independentDrafts: true, graphicsOnly: true, finiteOutput: true,
      freshSelection:true, unsupportedRefused:true, remoteRefused:true, foreignBrowser,
      inputCount, narrowDraft: true, home, board, finite: result, controlledRequests: f.requests.length})
  } finally {
    await session.evidence.save('controlled-history.bundle', await f.machine.export(), 'application/json')
    try {await session.capture()}
    finally {try {await session.close()} finally {await host.close(); await f.close()}}
  }
}
