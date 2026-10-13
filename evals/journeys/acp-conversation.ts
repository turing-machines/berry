import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {inspectConversationFeed} from './conversation-feed.ts'
import {isObject} from '../../utils/object.ts'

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
  await page.getByRole('button',{name:'Native subscription',exact:true}).click()
  await page.getByRole('button',{name:'Send answers',exact:true}).click()
  await page.getByRole('button',{name:'Take terminal control',exact:true}).click()
  await page.getByLabel('Terminal input',{exact:true}).fill('controlled-authorization')
  await page.getByRole('button',{name:'Send to terminal',exact:true}).click()
  await expect(page.getByText('Sign-in process finished. Continue below.',{exact:true})).toBeVisible()
  await session.evidence.save('native-login.png',await page.screenshot(),'image/png')
  await page.getByRole('button',{name:'Continue after sign-in',exact:true}).click()
  const send = async (text: string, reply?: string) => {
    await page.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await page.getByRole('button', {name: 'Send', exact: true}).click()
    if (reply) await expect(page.getByText(reply, {exact: true})).toBeVisible({timeout: 30000})
  }
  await send('First', 'Reply 1: First')
  const instance = (await session.api.instances(session.signal)).find(item => item.name === 'conversation')!
  assert.ok(instance)
  await send('permission')
  await expect(page.getByRole('button', {name: 'Reject once: Do not write', exact: true})).toBeVisible()
  await expect(page.getByText('Always allow', {exact: true})).toHaveCount(0)
  await session.evidence.save('permission.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Reject once: Do not write', exact: true}).click()
  await page.getByRole('button', {name: 'Send answer', exact: true}).click()
  await expect(page.getByText('Permission: no', {exact: true})).toBeVisible({timeout: 30000})
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retained ACP draft')
  await reload()
  await open()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained ACP draft')
  await send('Third', 'Reply 3: Third')
  await send('form')
  await page.getByRole('textbox',{name:'Task title',exact:true}).fill('Reviewed in desktop')
  await page.getByRole('textbox',{name:'Copies',exact:true}).click()
  await page.getByRole('textbox',{name:'Copies',exact:true}).fill('2')
  await expect(page.getByRole('textbox',{name:'Copies',exact:true})).toHaveValue('2')
  await page.getByRole('button',{name:'Code',exact:true}).click()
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
  await expect(catalog.locator('#ui-root')).toHaveJSProperty('inert',false)
  await catalog.getByLabel('Native note',{exact:true}).click()
  await catalog.getByLabel('Native note',{exact:true}).fill('Submitted in desktop')
  await expect(catalog.getByLabel('Native note',{exact:true})).toHaveValue('Submitted in desktop')
  await session.evidence.save('catalog-ui.png',await page.screenshot(),'image/png')
  await catalog.getByRole('button',{name:'Send native note',exact:true}).click()
  await expect(page.getByText('Reply 9: Submitted in desktop',{exact:true})).toBeVisible({timeout:30000})
  await send('berry-a2ui')
  const a2ui=page.frameLocator('iframe[title="Native A2UI form"]')
  await a2ui.getByLabel('Native note',{exact:true}).click()
  await a2ui.getByLabel('Native note',{exact:true}).fill('Submitted by A2UI')
  await expect(a2ui.getByLabel('Native note',{exact:true})).toHaveValue('Submitted by A2UI')
  await session.evidence.save('a2ui.png',await page.screenshot(),'image/png')
  await a2ui.getByRole('button',{name:'Send native note',exact:true}).click()
  await expect(page.getByText('Reply 11: Submitted by A2UI',{exact:true})).toBeVisible({timeout:30000})
  await send('permission-large')
  const permission=page.getByTestId('interaction-request').filter({has:page.getByRole('button',{name:/^Reject once: Do not write(?: · Selected)?$/,disabled:false})})
  await permission.getByRole('button',{name:'Details',exact:true}).click()
  await expect(permission).toContainText('Exact proposed content: '+'🍓'.repeat(1500)+' end-of-operation')
  await session.evidence.save('large-permission.png',await page.screenshot(),'image/png')
  await permission.getByRole('button',{name:'Reject once: Do not write',exact:true}).click()
  // Editing an unsent message rerenders the surrounding conversation. It must
  // not reload the publication's draft over this just-selected decision.
  await page.getByRole('textbox',{name:'Message',exact:true}).fill('Unsent draft while reviewing')
  await expect(permission.getByRole('button',{name:'Reject once: Do not write · Selected',exact:true})).toBeVisible()
  await page.getByRole('textbox',{name:'Message',exact:true}).fill('')
  await expect(permission.getByRole('button',{name:'Reject once: Do not write · Selected',exact:true})).toBeVisible()
  await expect(permission.getByText('Draft saved',{exact:true})).toBeVisible()
  await permission.getByRole('button',{name:'Send answers',exact:true}).click()
  // The feed mounts a window of messages. The native-continuity grader checks
  // both retained decisions; here wait for the latest visible response.
  await expect(page.getByText('Permission: no',{exact:true}).last()).toBeVisible({timeout:30000})
  const replies = (await session.historyRecords(instance.id)).filter(record => record.direction === 'output'
    && isObject(record.content) && record.content.type === 'response.completed'
    && isObject(record.content.response) && record.content.response.content === 'Permission: no')
  assert.equal(replies.length, 2, 'Both refusals remain in History even when the first row is outside the virtual window')
  await send('loss', 'The connection was interrupted. Continue here with a fresh agent session. Your messages stay saved; the interrupted request will not be sent again.')
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Keep the interrupted-session draft')
  await expect(page.getByRole('button', {name: 'Send', exact: true})).toBeDisabled()
  await expect(page.getByRole('button', {name: 'Continue here', exact: true})).toBeVisible()
  const instances = (await session.api.instances(session.signal)).filter(item => item.name === 'conversation')
  assert.equal(instances.length, 1); assert.equal(instances[0]!.id, instance.id)
  await session.evidence.json('result', {sameInstance: instances[0]!.id === instance.id, restoredDraft: true, blocked: true, form:true, catalogUI:true, a2ui:true, largePermission:true})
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
