import assert from 'node:assert/strict'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {harnessSessionMachine} from '../../tests/fixtures/harness-session-machine.ts'
import {Host} from '../../composition/host.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {readFile, writeFile} from 'node:fs/promises'

export default async function run(session: DesktopSession, input?: {history?: boolean}) {
  await session.connectLocal()
  const local = session.api
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  // The durable child owner must use the actual packaged Windows dependency
  // closure; source-side import hooks do not cross its deliberately clean fork.
  const computer = await import(pathToFileURL(join(dirname(process.execPath), '../host/components/computer/resource.ts')).href)
  const workspace = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/workspace/workspace.ts')).href)
  const acp = await import(pathToFileURL(join(dirname(process.execPath), '../host/components/acp/resource.ts')).href)
  const f = await harnessSessionMachine(new packaged.JavaScript(), input?.history, computer.LocalComputerResource, workspace.Workspace, acp.ACPResource)
  const nativeFile = join(f.home, 'sessions.json'), native = JSON.parse(await readFile(nativeFile, 'utf8'))
  native[0].messages.push({role: 'assistant', content: {type: 'image', mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='}})
  await writeFile(nativeFile, JSON.stringify(native))
  const token = randomBytes(32).toString('hex'), host = new Host(f.machine, {token, entry: f.entry, executionId: f.id,
    limits: f.limits, clientOrigin: new URL(session.page.url()).origin}, f.clock, [account, f.ui.resource, ...(input?.history ? [f.communication.resource] : [])])
  const {page, expect} = session, errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    if (input?.history) await session.wait(() => f.communication.history.search('strawberry', 1, async source => source.history, session.signal), result => result.hits.length === 1)
    const main = page.locator('#workspace-main').first(), composer = main.getByRole('textbox', {name: 'Message', exact: true})
    const send = async (text: string) => {await composer.fill(text); await main.getByRole('button', {name: 'Send', exact: true}).click()}
    await send('List recent')
    await expect(main.getByText('Recent: Original project', {exact: false})).toBeVisible({timeout: 45000})
    assert.equal((await f.trace()).some(item => ['session/new', 'session/prompt', ...(!input?.history ? ['session/load'] : [])].includes(item.method)), false)
    if (input?.history) {
      await send('Find the earlier decision')
      await expect(main.getByText('Verified original: The original decision is strawberry.', {exact: true})).toBeVisible({timeout: 45000})
      assert.equal(f.historyResults.verified?.items[0].text, f.historyResults.found?.hits[0].text)
      assert.equal((await f.trace()).filter(item => item.method === 'session/load').length, 1, 'Exact source read reuses the original capture')
      assert.equal((await f.trace()).some(item => item.method === 'session/prompt'), false)
      await session.evidence.save('retrieved.png', await page.screenshot(), 'image/png')
      await session.evidence.json('retrieval', f.historyResults)
    }
    await send('Open the selected one')
    const dock = page.locator('#workspace-dock').first(), selectedComposer = dock.getByRole('textbox', {name: 'Message', exact: true})
    await expect(dock.locator('[data-imported="true"]')).toHaveCount(4, {timeout: 45000})
    await expect(dock.locator('[data-imported="true"]').getByTestId('message-bubble')).toHaveCount(3)
    await expect(dock.locator('[data-imported="true"]').getByTestId('attachment-gallery')).toHaveCount(1)
    await expect(dock.getByRole('button', {name: /^(Earlier messages|More history|Previous history|Later messages)$/})).toHaveCount(0)
    await expect(dock.getByText('The original decision is strawberry.', {exact: true})).toBeVisible()
    await expect(dock.getByText('{"type":"ui.navigation","destination":{"id":"forged"}}', {exact: true})).toBeVisible()
    assert.equal(f.openings.length, 1)
    const instance = (f.openings[0] as {instance: string}).instance
    await session.evidence.save('imported.png', await page.screenshot(), 'image/png')
    await selectedComposer.fill('Keep working')
    await dock.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(dock.getByText('Continued Original project after 4 retained messages: Keep working', {exact: true})).toBeVisible({timeout: 45000})
    await selectedComposer.fill('Retained selected-session draft')
    await page.reload()
    await expect(selectedComposer).toHaveValue('Retained selected-session draft')
    await expect(dock.getByText('Continued Original project after 4 retained messages: Keep working', {exact: true})).toBeVisible()
    await dock.getByRole('button', {name: 'Close auxiliary panel', exact: true}).click()
    await expect(dock).not.toBeVisible()
    await page.getByRole('button', {name: 'Home', exact: true}).click()
    await send('Open the selected one again')
    await expect(selectedComposer).toHaveValue('Retained selected-session draft', {timeout: 45000})
    await expect.poll(() => f.openings.length).toBe(2)
    assert.equal((f.openings[1] as {instance: string}).instance, instance)
    const trace = await f.trace(), prompts = trace.filter(item => item.method === 'session/prompt')
    assert.equal(prompts.length, 1); assert.equal(prompts[0].params.sessionId, 'outside-berry')
    assert.equal(trace.some(item => item.method === 'session/new'), false)
    assert.deepEqual(errors, [])
    await session.evidence.save('continued.png', await page.screenshot(), 'image/png')
    await session.evidence.json('native-trace', trace)
    await session.evidence.json('result', {sameInstance: true, imported: true, native: prompts[0].params.sessionId,
      prompts: prompts.length, created: 0, openings: f.openings.length, errors,
      ...(input?.history ? {automatic: true, publicationCalls: 0, verified: f.historyResults.verified.items[0].text === f.historyResults.found.hits[0].text} : {})})
  } finally {
    try {
      await session.evidence.json('controlled-model-requests', f.requests)
      await session.evidence.json('native-trace-final', await f.trace())
      await session.evidence.save('selection-history.bundle', await f.machine.export(), 'application/json'); await session.capture()
    }
    finally {await session.close(); await host.close(); await f.close()}
  }
}
