import assert from 'node:assert/strict'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {backgroundAgentsFixture, backgroundPermissions} from '../../tests/fixtures/background-agents.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'
import {readSchedules} from '../../server/observations.ts'
import {Agents} from '../../machine/agents.ts'

export default async function run(session: DesktopSession) {
  assert.equal(process.platform, 'win32')
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const f = await backgroundAgentsFixture(join(session.profile, 'background.sqlite'), undefined, new packaged.JavaScript(), join(dirname(process.execPath), '../host/bundles'))
  const peer = await accountService()
  Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-background-password', name: 'Background evaluator'})
  const vault = new SecretVault('vault', join(session.profile, 'background-vault')), token = randomBytes(32).toString('hex')
  let host: Host | undefined, account: CloudAccount | undefined
  const inbox = await new Agents(f.machine, {limits: {...f.limits, timeout: 180000}}, f.clock).start(f.agent('inbox').id, undefined, 'inbox')
  const open = async (port = 0) => {
    const secrets = new Secrets(f.machine.state!, vault.storeIdentity)
    secrets.admit('vault', 'Background evaluation vault', vault)
    const access = new ComponentAccess(f.machine, f.clock, 'background-account')
    account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
      stores: () => secrets.snapshot(), credentials: secrets.manage('Background account', [{name: 'BACKGROUND_ACCOUNT', destination: 'cloud:background-account'}])},
    {id: 'background-account', origin: peer.origin, secret: 'BACKGROUND_ACCOUNT'})
    await account.start()
    if (!port) await account.send({action: 'signin', email: peer.email, password: peer.state.password}, session.signal)
    host = new Host(f.machine, {token, entrySelection: {id: 'inbox', agent: 'inbox'}, executionId: inbox,
      limits: {...f.limits, timeout: 180000}, clientOrigin: new URL(session.page.url()).origin}, f.clock,
    [account, f.hosting.scheduleResource, f.notifications.resource])
    return host.listen(port)
  }
  const errors: string[] = [], page = session.page, expect = session.expect
  page.on('pageerror', error => errors.push(error.message))
  const schedules = async () => readSchedules(await f.hosting.schedules.read()).items
  const list = async () => {
    await page.getByTestId('taskbar').getByRole('button', {name: 'History', exact: true}).click()
    await page.getByRole('button', {name: 'Scheduled', exact: true}).click()
  }
  const save = async (name: string) => session.evidence.save(name, await page.screenshot({fullPage: true}), 'image/png')
  try {
    await f.write('inventory', {count: 12})
    const direct = await f.agents.start(f.agent('inventory-monitor').id, {sourceKey: 'inventory', checkpointKey: 'inventory-checkpoint', minimum: 5}, 'direct-inventory')
    assert.deepEqual(await f.machine.run(direct), {status: 'completed', content: {status: 'quiet', count: 12}})
    const url = await open()
    await session.connectRemote({url, token, sameHost: true})
    await page.setViewportSize({width: 1180, height: 900})
    await list()
    await page.getByRole('button', {name: 'Schedule an agent', exact: true}).click()
    let editor = page.getByRole('dialog', {name: 'Schedule an agent', exact: true})
    await editor.getByRole('button', {name: 'Inventory monitor', exact: true}).click()
    await editor.getByRole('textbox', {name: 'Schedule name', exact: true}).fill('Daily inventory')
    await editor.getByRole('button', {name: 'JSON input', exact: true}).click()
    await editor.getByRole('textbox', {name: 'Input for each run', exact: true}).fill(JSON.stringify({sourceKey: 'inventory', checkpointKey: 'inventory-checkpoint', minimum: 5}))
    await editor.getByRole('button', {name: 'Repeat', exact: true}).click()
    await editor.getByRole('textbox', {name: 'Repeat every minutes', exact: true}).fill('60')
    await editor.getByRole('textbox', {name: 'Total run limit', exact: true}).fill('2')
    // Lose only the first HTTP acknowledgement after its real State commit.
    // The editor must retry that same body, including absolute time and identity.
    const bodies: unknown[] = []
    await page.route('**/resources/schedules', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      const body = route.request().postDataJSON()
      if (body.action !== 'create') return route.continue()
      bodies.push(body)
      if (bodies.length !== 1) return route.continue()
      await route.fetch()
      await route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'Controlled acknowledgement loss'})})
    })
    await editor.getByRole('button', {name: 'Create schedule', exact: true}).click()
    await expect(editor.getByRole('button', {name: 'Retry same change', exact: true})).toBeEnabled()
    await expect(editor.getByRole('textbox', {name: 'Schedule name', exact: true})).not.toBeEditable()
    await save('lost-acknowledgement.png')
    await editor.getByRole('button', {name: 'Retry same change', exact: true}).click()
    await expect(editor).toHaveCount(0)
    assert.equal(bodies.length, 2); assert.deepEqual(bodies[1], bodies[0])
    await page.unroute('**/resources/schedules')
    assert.equal((await schedules()).length, 1)
    await page.getByRole('button', {name: 'Pause Daily inventory', exact: true}).click()
    await expect.poll(async () => (await schedules())[0]!.status).toBe('paused')
    await page.getByRole('button', {name: 'Edit Daily inventory', exact: true}).click()
    editor = page.getByRole('dialog', {name: 'Edit schedule', exact: true})
    await editor.getByRole('textbox', {name: 'Start in minutes', exact: true}).fill('0.2')
    await page.setViewportSize({width: 390, height: 844})
    const box = await editor.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 391, 'Schedule editor stays inside the narrow viewport')
    await save('narrow-editor.png')
    await editor.getByRole('button', {name: 'Save schedule', exact: true}).click()
    await expect(editor).toHaveCount(0)
    assert.equal((await schedules())[0]!.status, 'paused')
    await page.setViewportSize({width: 1180, height: 900})
    await page.getByRole('button', {name: 'Resume Daily inventory', exact: true}).click()
    await page.getByTestId('taskbar').getByRole('button', {name: 'Home', exact: true}).click()
    await expect.poll(async () => (await schedules())[0]!.runs, {timeout: 20000}).toBe(1)
    const inventory = (await schedules())[0]!
    await expect.poll(() => f.machine.inspect(inventory.executionId!).outcome?.status).toBe('completed')
    assert.equal(f.agents.instance(inventory.executionId!).agentId, f.agents.instance(direct).agentId)
    await list()
    await page.getByRole('button', {name: 'Pause Daily inventory', exact: true}).click()
    await expect.poll(async () => (await schedules())[0]!.status).toBe('paused')
    await page.getByRole('button', {name: 'Activity for Daily inventory', exact: true}).click()
    await expect(page.getByRole('dialog', {name: 'Schedule activity', exact: true})).toBeVisible()
    await save('schedule-activity.png')
    await page.getByRole('button', {name: 'Close schedule activity', exact: true}).click()
    // The same management form can address an existing public conversation.
    await page.getByRole('button', {name: 'Schedule an agent', exact: true}).click()
    editor = page.getByRole('dialog', {name: 'Schedule an agent', exact: true})
    await editor.getByRole('button', {name: 'Background inbox', exact: true}).click()
    await editor.getByRole('button', {name: /^Continue:/}).click()
    await editor.getByRole('textbox', {name: 'Schedule name', exact: true}).fill('Inbox check')
    await editor.getByRole('textbox', {name: 'Input for each run', exact: true}).fill('Check the retained plan')
    await editor.getByRole('textbox', {name: 'Start in minutes', exact: true}).fill('0.05')
    await editor.getByRole('button', {name: 'Create schedule', exact: true}).click()
    await expect(editor).toHaveCount(0)
    await expect.poll(async () => (await schedules()).find(item => item.configuration.name === 'Inbox check')?.runs, {timeout: 15000}).toBe(1)
    await page.getByTestId('taskbar').getByRole('button', {name: 'Home', exact: true}).click()
    await expect(page.getByText('Scheduled input', {exact: true})).toBeVisible()
    await expect(page.getByText('Checked: Check the retained plan', {exact: true})).toBeVisible()
    await save('scheduled-input.png')
    const originalInput = (await f.machine.read(inbox)).records.filter(item => item.direction === 'input')
    assert.equal(originalInput.length, 1)
    assert.ok(originalInput[0]!.source && 'schedule' in originalInput[0]!.source)
    // Controlled model routing on the same ordinary scheduler and public Agent.
    const reflection = f.agent('background-reflection'), input = {sourceKey: 'notes', checkpointKey: 'reflection-checkpoint'}
    await f.write('notes', {text: 'Routine update. No decision is needed.'})
    for (const [request, change] of [['quiet', false], ['notify', true]] as const) {
      if (change) await f.write('notes', {text: 'The review deadline is tomorrow and final approval is still missing.'})
      const created = await f.hosting.schedules.create({name: `Reflection ${request}`, agent: reflection.id, root: reflection.selection!.preparation!, entry: 'reflect', input,
        start: Date.now() + 100, missed: 'latest', limits: f.limits}, request, {kind: 'host', permissions: backgroundPermissions}) as {id: string}
      await expect.poll(async () => (await schedules()).find(item => item.id === created.id)?.runs).toBe(1)
      const held = (await schedules()).find(item => item.id === created.id)!
      await expect.poll(() => f.machine.inspect(held.executionId!).outcome?.status).toBe('completed')
    }
    const before = await schedules(), revision = f.machine.revision
    assert.equal(f.requests.length, 2)
    assert.equal((await f.notifications.resource.read(session.signal) as {items: unknown[]}).items.length, 1)
    await host!.close(); await f.reopen()
    await open(Number(new URL(url).port))
    await page.reload()
    await expect(page.getByTestId('taskbar')).toBeVisible()
    await list()
    await expect(page.getByRole('button', {name: 'Resume Daily inventory', exact: true})).toBeVisible()
    assert.deepEqual(await schedules(), before)
    assert.equal(f.requests.length, 2)
    assert.deepEqual((await f.machine.read(inbox)).records.filter(item => item.direction === 'input'), originalInput)
    await save('reopened-schedules.png')
    await session.evidence.save('background-history.bundle', await f.machine.export(), 'application/json')
    await session.evidence.json('result', {direct, inbox, inventory: inventory.executionId, schedules: before.length, modelCalls: f.requests.length,
      notices: (await f.notifications.resource.read(session.signal) as {items: unknown[]}).items.length,
      scheduledInputs: originalInput.length, createRequests: bodies.length, beforeRevision: revision, afterRevision: f.machine.revision, errors})
    assert.deepEqual(errors, [])
  } finally {
    try {await session.capture()} finally {
      await session.close(); await host?.close(); await f.close(); await account?.close(); vault.close(); await peer.close()
    }
  }
}
