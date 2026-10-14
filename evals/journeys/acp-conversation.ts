import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {inspectConversationFeed} from './conversation-feed.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  const reload = async () => {
    // Wait for the restored workspace's initial observation before navigating;
    // the shell taskbar can mount while that connection is still opening.
    const ready = page.waitForResponse(response => new URL(response.url()).pathname === '/instances' && response.ok())
    await page.reload()
    await (await ready).finished()
  }
  const open = async () => {
    await allAgents(page)
    try {await page.getByRole('button', {name: 'Open Harness conversation', exact: true}).click()}
    catch (error) {
      const connection=page.getByTestId('machine-connection')
      if(await connection.count()) {
        const details=connection.getByRole('button',{name:'Technical details',exact:true})
        if(await details.count())await details.click()
        await session.evidence.json('workspace-connection-failure',{text:await connection.innerText()})
      }
      throw error
    }
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  }
  await open()
  await expect(page.getByText('Sign in to Independent peer',{exact:true}).first()).toBeVisible({timeout:30000})
  const question=page.getByRole('button',{name:'Answer question',exact:true})
  if(await question.count())await question.last().click()
  await page.getByRole('radio',{name:'Native subscription',exact:true}).click()
  await page.getByRole('button',{name:'Send answers',exact:true}).click()
  await page.getByRole('button',{name:'Take terminal control',exact:true}).click()
  await page.getByLabel('Terminal input',{exact:true}).fill('controlled-authorization')
  await page.getByRole('button',{name:'Send to terminal',exact:true}).click()
  await expect(page.getByText('Sign-in process finished. Continue below.',{exact:true})).toBeVisible()
  await session.evidence.save('native-login.png',await page.screenshot(),'image/png')
  await page.getByRole('button',{name:'Continue after sign-in',exact:true}).click()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await composer.fill('Keep this settings draft')
  await page.getByRole('button', {name: 'Session settings', exact: true}).click()
  const settings = page.getByRole('dialog', {name: 'Session settings', exact: true})
  await expect(settings.getByTestId('setting-row')).toHaveCount(8)
  const firstRows = await settings.getByTestId('setting-row').evaluateAll(rows => rows.slice(0, 2).map(row => {
    const {x, y, width, height} = row.getBoundingClientRect(); return {x, y, width, height}
  }))
  assert.ok(Math.abs(firstRows[0]!.y - firstRows[1]!.y) <= 1 && firstRows[1]!.x - firstRows[0]!.x > 300, 'Wide settings use two columns')
  assert.ok(firstRows.every(row => row.height < 90), 'A long option catalog occupies one compact control')
  await settings.evaluate(dialog => {
    const controls = [...dialog.querySelectorAll('[role="switch"],select')]
    const initial = dialog.getBoundingClientRect()
    const audit = {dialog, controls, initial: {x: initial.x, y: initial.y, width: initial.width, height: initial.height}, active: true,
      frames: [] as {connected: boolean; open: boolean; rows: number; sameControls: boolean; x: number; y: number; width: number; height: number}[]}
    Object.assign(window, {settingsAudit: audit})
    const sample = () => {
      if (!audit.active) return
      const rect = dialog.getBoundingClientRect()
      audit.frames.push({connected: dialog.isConnected, open: dialog.hasAttribute('open'), rows: dialog.querySelectorAll('[data-testid="setting-row"]').length,
        sameControls: controls.every(control => control.isConnected && dialog.contains(control)), x: rect.x, y: rect.y, width: rect.width, height: rect.height})
      requestAnimationFrame(sample)
    }
    sample()
  })
  const model = settings.getByRole('combobox', {name: 'Model', exact: true})
  await model.selectOption('careful')
  await expect(model).toHaveValue('careful'); await expect(model).toBeEnabled()
  const focus = settings.getByRole('switch', {name: 'Focus', exact: true})
  await focus.click(); await expect(focus).toBeChecked(); await expect(focus).toBeEnabled()
  const settingsFrames = await page.evaluate(() => {
    const audit = (window as unknown as {settingsAudit: {active: boolean; frames: unknown[]; initial: unknown}}).settingsAudit
    audit.active = false; return {frames: audit.frames, initial: audit.initial}
  })
  await session.evidence.json('settings-continuity', settingsFrames)
  const initial = settingsFrames.initial as {x: number; y: number; width: number; height: number}
  const frames = settingsFrames.frames as {connected: boolean; open: boolean; rows: number; sameControls: boolean; x: number; y: number; width: number; height: number}[]
  assert.ok(frames.length > 10 && frames.every(frame => frame.connected && frame.open && frame.rows === 8 && frame.sameControls
    && Math.abs(frame.x - initial.x) <= 1 && Math.abs(frame.y - initial.y) <= 1 && Math.abs(frame.width - initial.width) <= 1
    && Math.abs(frame.height - initial.height) <= 1), 'Applying values keeps the same dialog, controls and geometry on every painted frame')
  await session.evidence.save('session-settings-wide.png', await page.screenshot(), 'image/png')
  await page.emulateMedia({colorScheme: 'dark'})
  await session.evidence.save('session-settings-dark.png', await page.screenshot(), 'image/png')
  await page.emulateMedia({colorScheme: 'light'})
  const viewport = page.viewportSize() ?? await page.evaluate(() => ({width: innerWidth, height: innerHeight}))
  await page.setViewportSize({width: 390, height: 844})
  const narrowRows = await settings.getByTestId('setting-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().x))
  assert.ok(narrowRows.every(x => Math.abs(x - narrowRows[0]!) <= 1), 'Narrow settings use one column')
  assert.equal(await settings.evaluate(dialog => dialog.scrollWidth > dialog.clientWidth), false)
  const focusLabel = settings.getByText('Focus', {exact: true})
  assert.ok(Math.abs((await focusLabel.boundingBox())!.y - (await focus.boundingBox())!.y) < 24, 'A narrow toggle stays beside its label')
  await session.evidence.save('session-settings-narrow.png', await page.screenshot(), 'image/png')
  const context = settings.getByRole('combobox', {name: 'Context window', exact: true})
  await context.scrollIntoViewIfNeeded(); await context.focus()
  const scroll = settings.getByTestId('dialog-content'), beforeScroll = await scroll.evaluate(node => node.scrollTop)
  await context.selectOption('large')
  await expect(context).toHaveValue('large'); await expect(context).toBeEnabled(); await expect(context).toBeFocused()
  assert.ok(Math.abs(await scroll.evaluate(node => node.scrollTop) - beforeScroll) <= 1, 'Applying a setting retains the dialog reading position')
  await session.evidence.json('settings-scroll', {before: beforeScroll, after: await scroll.evaluate(node => node.scrollTop), focused: true})
  await page.getByRole('button', {name: 'Close session settings', exact: true}).click()
  await expect(composer).toHaveValue('Keep this settings draft')
  await page.setViewportSize(viewport)
  const send = async (text: string, reply?: string) => {
    await page.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await page.getByRole('button', {name: 'Send', exact: true}).click()
    if (reply) await expect(page.getByText(reply, {exact: true})).toBeVisible({timeout: 30000})
  }
  await send('First', 'Reply 1: First')
  await send('rich', 'Live final answer.')
  await expect(page.getByRole('button', {name: 'Update example: Completed', exact: true})).toBeVisible()
  let activityCapture = 0
  const inspectActivity = async () => {
    await page.getByRole('button', {name: 'Agent menu', exact: true}).click()
    await page.getByRole('menuitemcheckbox', {name: 'Activity', exact: true}).click()
    const activity = page.getByLabel('Activity history', {exact: true})
    await expect(activity.getByRole('button', {name: 'Update example: Completed', exact: true})).toBeVisible()
    await expect(activity.getByRole('button', {name: 'Plan: Completed', exact: true})).toBeVisible()
    await activity.getByRole('button', {name: 'Update example: Completed', exact: true}).click()
    await expect(activity.getByText('/example.txt', {exact: true})).toBeVisible()
    await expect(activity.getByText('before', {exact: true})).toBeVisible()
    await expect(activity.getByText('after', {exact: true})).toBeVisible()
    await session.evidence.save('native-activity-' + ++activityCapture + '.png', await page.screenshot(), 'image/png')
    await page.getByRole('button', {name: 'Close activity', exact: true}).click()
  }
  await inspectActivity()
  await send('media')
  const liveMedia = page.locator('[data-testid="conversation-history"]:visible')
  await expect(liveMedia.getByText('Native document text.[Native resource: External native resource]Native media attached.', {exact: true})).toBeVisible({timeout:30000})
  await expect(liveMedia.getByTestId('attachment-gallery')).toHaveCount(3)
  await expect(liveMedia.getByRole('button', {name:'Open native-image',exact:true})).toBeVisible()
  await expect.poll(() => liveMedia.locator('img').evaluateAll(nodes => nodes.length === 1 && (nodes[0] as HTMLImageElement).naturalWidth > 0)).toBe(true)
  await expect(liveMedia.locator('audio')).toHaveCount(1)
  await expect(liveMedia.getByTestId('file-attachment')).toHaveCount(1)
  await session.evidence.save('native-live-media.png', await page.screenshot(), 'image/png')
  const instance = (await session.api.instances(session.signal)).find(item => item.name === 'conversation')!
  assert.ok(instance)
  await send('permission')
  await expect(page.getByRole('radio', {name: 'Reject once: Do not write', exact: true})).toBeVisible()
  await expect(page.getByText('Always allow', {exact: true})).toHaveCount(0)
  await session.evidence.save('permission.png', await page.screenshot(), 'image/png')
  await page.getByRole('radio', {name: 'Reject once: Do not write', exact: true}).click()
  await page.getByRole('button', {name: 'Send answer', exact: true}).click()
  await expect(page.getByText('Permission: no', {exact: true})).toBeVisible({timeout: 30000})
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retained ACP draft')
  await reload()
  await open()
  await inspectActivity()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained ACP draft')
  await send('Third', 'Reply 5: Third')
  await send('form')
  await page.getByRole('textbox',{name:'Task title',exact:true}).fill('Reviewed in desktop')
  await page.getByRole('textbox',{name:'Copies',exact:true}).click()
  await page.getByRole('textbox',{name:'Copies',exact:true}).fill('2')
  await expect(page.getByRole('textbox',{name:'Copies',exact:true})).toHaveValue('2')
  await page.getByRole('checkbox',{name:'Code',exact:true}).click()
  await expect(page.getByText('Draft saved',{exact:true})).toBeVisible()
  await session.evidence.save('form.png',await page.screenshot(),'image/png')
  await page.getByRole('button',{name:'Send answers',exact:true}).click()
  await expect(page.getByText('Interaction: accept',{exact:true})).toBeVisible({timeout:30000})
  await send('file-edit','File written')
  await send('terminal-tail','Terminal released')
  await send('berry-tool')
  await expect(page.getByText('Berry tool:',{exact:false})).toBeVisible({timeout:30000})
  await session.evidence.save('host-operations.png',await page.screenshot(),'image/png')
  await send('berry-ui','The native form is ready.')
  const catalog=page.frameLocator('iframe[title="Native catalog form"]')
  // The retained preview and the live form share a title. Only the live,
  // connected form accepts edits; a streamed response is not its readiness.
  await expect(catalog.locator('#ui-root')).toHaveJSProperty('inert',false,{timeout:30000})
  await catalog.getByLabel('Native note',{exact:true}).click()
  await catalog.getByLabel('Native note',{exact:true}).fill('Submitted in desktop')
  await expect(catalog.getByLabel('Native note',{exact:true})).toHaveValue('Submitted in desktop')
  await session.evidence.save('catalog-ui.png',await page.screenshot(),'image/png')
  await catalog.getByRole('button',{name:'Send native note',exact:true}).click()
  await expect(page.getByText('Reply 11: Submitted in desktop',{exact:true})).toBeVisible({timeout:30000})
  await send('berry-a2ui')
  const a2ui=page.frameLocator('iframe[title="Native A2UI form"]')
  await a2ui.getByLabel('Native note',{exact:true}).click()
  await a2ui.getByLabel('Native note',{exact:true}).fill('Submitted by A2UI')
  await expect(a2ui.getByLabel('Native note',{exact:true})).toHaveValue('Submitted by A2UI')
  await session.evidence.save('a2ui.png',await page.screenshot(),'image/png')
  await a2ui.getByRole('button',{name:'Send native note',exact:true}).click()
  await expect(page.getByText('Reply 13: Submitted by A2UI',{exact:true})).toBeVisible({timeout:30000})
  await send('permission-large')
  const permission=page.getByTestId('interaction-request').filter({has:page.getByRole('radio',{name:'Reject once: Do not write',exact:true,disabled:false})})
  await permission.getByRole('button',{name:'Details',exact:true}).click()
  await expect(permission).toContainText('Exact proposed content: '+'🍓'.repeat(1500)+' end-of-operation')
  await session.evidence.save('large-permission.png',await page.screenshot(),'image/png')
  await permission.getByRole('radio',{name:'Reject once: Do not write',exact:true}).click()
  // Editing an unsent message rerenders the surrounding conversation. It must
  // not reload the publication's draft over this just-selected decision.
  await page.getByRole('textbox',{name:'Message',exact:true}).fill('Unsent draft while reviewing')
  await expect(permission.getByRole('radio',{name:'Reject once: Do not write',exact:true})).toBeChecked()
  await page.getByRole('textbox',{name:'Message',exact:true}).fill('')
  await expect(permission.getByRole('radio',{name:'Reject once: Do not write',exact:true})).toBeChecked()
  await expect(permission.getByText('Draft saved',{exact:true})).toBeVisible()
  await permission.getByRole('button',{name:'Send answers',exact:true}).click()
  // The feed mounts a window of messages. The native-continuity grader checks
  // both retained decisions; here wait for the latest visible response.
  await expect(page.getByText('Permission: no',{exact:true}).last()).toBeVisible({timeout:30000})
  await send('loss', 'The connection was interrupted. Continue here with a fresh agent session. Your messages stay saved; the interrupted request will not be sent again.')
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Keep the interrupted-session draft')
  await expect(page.getByRole('button', {name: 'Send', exact: true})).toBeDisabled()
  await expect(page.getByRole('button', {name: 'Continue here', exact: true})).toBeVisible()
  const instances = (await session.api.instances(session.signal)).filter(item => item.name === 'conversation')
  assert.equal(instances.length, 1); assert.equal(instances[0]!.id, instance.id)
  await session.evidence.json('result', {sameInstance: instances[0]!.id === instance.id, restoredDraft: true, blocked: true, form:true, catalogUI:true, a2ui:true, largePermission:true, activity: true, liveMedia: true})
  await session.evidence.json('conversation', await session.api.history(instance.id, session.signal))
  await session.evidence.save('after.png', await page.screenshot(), 'image/png')
  await reload()
  await open()
  await session.evidence.json('conversation-feed', await inspectConversationFeed(page, await session.historyRecords(instance.id)))
  const latest=page.getByRole('button',{name:'Latest messages',exact:true})
  if(await latest.count())await latest.click()
  await page.getByRole('button', {name: 'Continue here', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Keep the interrupted-session draft')
  await expect(page.getByRole('button', {name: 'Send', exact: true})).toBeEnabled()
  await send('Fresh task', 'Reply 1: Fresh task')
  const fresh = (await session.api.instances(session.signal)).filter(item => item.name === 'conversation')
  assert.deepEqual(fresh.map(item => item.id), [instance.id])
  await session.evidence.json('recovery', {retained: instance.id, instances: fresh.map(item => item.id), explicitFreshSession: true, restoredDraft: true})
}
