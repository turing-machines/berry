import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  const open = async () => {
    await allAgents(page)
    await page.getByRole('button', {name: 'Open Harness conversation', exact: true}).click()
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  }
  await open()
  await expect(page.getByText('Sign in to Independent peer',{exact:true}).first()).toBeVisible()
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
  await page.reload()
  await open()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained ACP draft')
  await send('Third', 'Reply 3: Third')
  await send('form')
  await page.getByRole('textbox',{name:'Task title',exact:true}).fill('Reviewed in desktop')
  await page.getByRole('textbox',{name:'Copies',exact:true}).fill('2')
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
  await send('loss', 'The native turn could not be completed with confirmed continuity. See Activity for the original events. No prompt was retried.')
  await send('Never dispatch', 'The previous native turn is unconfirmed. See Activity for its original events. This conversation will not send another prompt into that session.')
  const instances = (await session.api.instances(session.signal)).filter(item => item.name === 'conversation')
  assert.equal(instances.length, 1); assert.equal(instances[0]!.id, instance.id)
  await session.evidence.json('result', {sameInstance: instances[0]!.id === instance.id, restoredDraft: true, blocked: true, form:true})
  await session.evidence.json('conversation', await session.api.history(instance.id, session.signal))
  await session.evidence.save('after.png', await page.screenshot(), 'image/png')
}
