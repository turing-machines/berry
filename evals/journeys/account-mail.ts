import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import type {Account} from '../../clients/app/src/account.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const {expect} = session, peer = session.account.mail
  const hosted = {id: randomUUID(), accountId: peer.accountId, kind: 'hosted' as const}
  peer.machines.push(hosted)
  let page = session.page
  const read = () => session.api.resource('account', session.signal) as Promise<Account>
  const open = async () => {
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await page.getByRole('button', {name: 'Manage account', exact: true}).click()
    await page.getByRole('button', {name: 'Manage email', exact: true}).click()
    await expect(page.getByRole('button', {name: 'Refresh email', exact: true})).toBeEnabled()
  }
  await open()
  await expect(page.getByText('No reserved addresses yet.', {exact: true})).toBeVisible()
  assert.equal(peer.boxes.length, 0)
  await page.getByRole('button', {name: 'Reserve default address', exact: true}).click()
  await session.wait(read, value => !!value.mail?.data?.directory.mailboxes.length && !value.busy)
  const original = peer.boxes[0]!
  await expect(page.getByText('Delivery not connected. Reserved addresses cannot send or receive messages yet.', {exact: true})).toBeVisible()
  const name = () => page.getByRole('textbox', {name: /^Address name:/}).first()
  const save = () => page.getByRole('button', {name: /^Save address:/}).first()
  await name().fill('support'); await save().click()
  await expect(page.getByText('This mail name is reserved for Berry services or generated addresses', {exact: true}).last()).toBeVisible()
  await expect(name()).toHaveValue('support')
  assert.equal((await read()).mail!.pending, null)
  await page.getByRole('button', {name: 'Refresh email', exact: true}).click()
  await expect(name()).toBeEditable()
  await name().fill(' Person-Mail '); await save().click()
  await expect(page.getByLabel('Email address: person-mail@mail.example.test', {exact: true})).toBeVisible()
  await expect(name()).toHaveValue('person-mail')
  await expect(page.getByText(original.address, {exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Copy person-mail@mail.example.test', exact: true}).click()
  await expect(page.getByText('Address copied.', {exact: true})).toBeVisible()
  const copied = await session.app.evaluate(({clipboard}) => clipboard.readText())
  assert.equal(copied, 'person-mail@mail.example.test')
  // Another machine changes the name while this client has a local draft.
  await name().fill('draft-name')
  peer.handle(`/api/mailboxes/${original.id}/name`, 'POST', {expectedRevision: '2', handle: 'other-machine'})
  await page.getByRole('button', {name: 'Refresh email', exact: true}).click()
  await expect(page.getByText('The address changed elsewhere. Your edited name is still here.', {exact: true})).toBeVisible()
  await expect(name()).toHaveValue('draft-name'); await expect(save()).toBeDisabled()
  await page.getByRole('button', {name: 'Review current address', exact: true}).click()
  await expect(name()).toHaveValue('other-machine')
  const local = peer.machines.find(machine => machine.kind === 'local')!
  const readAccess = page.getByRole('checkbox', {name: 'Read: This machine', exact: true})
  await readAccess.focus(); await readAccess.press('Space'); await expect(readAccess).toBeChecked()
  await page.getByRole('button', {name: 'Save access: This machine', exact: true}).click()
  await session.wait(read, value => value.mail?.data?.directory.access.some(item => item.machineId === local.id && item.mode === 'read') === true)
  await expect(page.getByText('Saved: Read only', {exact: true})).toBeVisible()
  const cloud = `Cloud machine · ${hosted.id.slice(-8)}`
  await page.getByRole('checkbox', {name: `Send: ${cloud}`, exact: true}).check()
  await page.getByRole('button', {name: `Save access: ${cloud}`, exact: true}).click()
  await session.wait(read, value => value.mail?.data?.directory.access.some(item => item.machineId === hosted.id && item.mode === 'send') === true)
  await expect(page.getByText('Saved: Send only', {exact: true})).toBeVisible()
  await page.getByRole('checkbox', {name: 'Read: This machine', exact: true}).uncheck()
  await page.getByRole('button', {name: 'Save access: This machine', exact: true}).click()
  await session.wait(read, value => value.mail?.data?.directory.access.some(item => item.machineId === local.id && item.mode === 'none') === true)
  await expect(page.getByText('Saved: No access', {exact: true})).toBeVisible()
  await readAccess.check()
  peer.handle(`/api/mailboxes/${original.id}/access/${local.id}`, 'PUT', {expectedRevision: '2', mode: 'send'})
  await page.getByRole('button', {name: 'Refresh email', exact: true}).click()
  await expect(page.getByText('Permissions changed elsewhere. Review the saved access before editing again.', {exact: true})).toBeVisible()
  await expect(readAccess).toBeChecked()
  await expect(page.getByRole('checkbox', {name: 'Send: This machine', exact: true})).not.toBeChecked()
  await page.getByRole('button', {name: 'Use saved access: This machine', exact: true}).click()
  await page.getByRole('checkbox', {name: 'Send: This machine', exact: true}).uncheck()
  await page.getByRole('button', {name: 'Save access: This machine', exact: true}).click()
  await expect(page.getByText('Saved: No access', {exact: true})).toBeVisible()
  assert.equal(peer.boxes.length, 1)
  peer.drop = true
  await page.getByRole('button', {name: 'Add another address', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Resume saved email change', exact: true})).toBeVisible()
  const pending = (await read()).mail!.pending!
  assert.equal(peer.boxes.length, 2)
  await session.close(); await session.launch(); await session.attachLocal(); page = session.page
  await open()
  assert.deepEqual((await read()).mail!.pending, pending)
  await page.getByRole('button', {name: 'Resume saved email change', exact: true}).click()
  await session.wait(read, value => !value.busy && value.mail?.pending === null)
  assert.equal(peer.boxes.length, 2)
  await expect(page.getByRole('textbox', {name: /^Address name:/})).toHaveCount(2)
  await page.getByRole('button', {name: 'Check delivery activity', exact: true}).first().click()
  await expect(page.getByText('No recent activity observed.', {exact: true})).toBeVisible()
  peer.activity = {mailboxId: original.id, incoming: [], outgoing: [{operationId: randomUUID(), providerId: randomUUID(),
    submission: 'accepted', createdAt: new Date().toISOString(), feedback: [{eventId: 'controlled-complaint',
      eventType: 'email.complained', recipients: ['recipient@example.test'], observedAt: new Date().toISOString()}]}],
    limit: 50, meaning: 'Controlled retained delivery observations'}
  await page.getByRole('button', {name: 'Check delivery activity', exact: true}).first().click()
  await expect(page.getByText(/^Outgoing · Accepted by provider/)).toBeVisible()
  await expect(page.getByText(/^complained · recipient@example\.test/)).toBeVisible()
  assert.equal((await read()).mail!.pending, null)
  await page.setViewportSize({width: 1280, height: 900})
  await page.getByRole('button', {name: 'Hide email settings', exact: true}).scrollIntoViewIfNeeded()
  await session.evidence.save('mail.png', await page.screenshot(), 'image/png')
  await page.setViewportSize({width: 390, height: 760})
  await expect(name()).toBeVisible()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await session.evidence.save('mail-narrow.png', await page.screenshot(), 'image/png')
  await session.evidence.json('mail-state', (await read()).mail)
  peer.delivery = 'connected'
  await page.getByRole('button', {name: 'Refresh email', exact: true}).click()
  await expect(page.getByText(/^Receiving is connected\. Sending also requires an available mail allowance\./)).toBeVisible()
  await expect(page.getByText('Delivery not connected. Reserved addresses cannot send or receive messages yet.', {exact: true})).toHaveCount(0)
  peer.unavailable = true
  await page.getByRole('button', {name: 'Refresh email', exact: true}).click()
  await expect(page.getByText('Email settings are not available from this account service yet. Your account remains connected.', {exact: true})).toBeVisible()
  assert.equal((await read()).phase, 'connected')
  await expect(save()).toBeDisabled()
  assert.deepEqual(session.account.state.errors, [])
  await session.evidence.json('result', {readOnlyOpening: true, rename: true, aliases: true, copy: true, draftRetained: true,
    staleEdit: true, machineAccess: true, revocation: true, lostResponse: true, restartRecovery: true, noDuplicate: true,
    narrowLayout: true, unavailable: true, deliveryHonesty: true, deliveryActivity: true, service: 'controlled-http-fixture'})
}
