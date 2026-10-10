import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'
import type {Account} from '../../server/account.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

export default async function run(session: DesktopSession, input: {localDevelopment?: boolean} = {}) {
  const {expect, signal} = session, peer = input.localDevelopment ? undefined : session.account
  await session.connectLocal(false)
  const email = peer?.email ?? `reset-${randomUUID()}@example.invalid`, password = 'controlled-reset-cycle-' + randomUUID()
  if (peer) {
    peer.state.registered = true; peer.state.verified = true; peer.state.name = 'Reset evaluation'; peer.state.password = password
  } else {
    await session.page.getByRole('button', {name: 'Developer settings', exact: true}).click()
    await session.page.getByRole('button', {name: 'Dev Cloud', exact: true}).click()
    await session.page.getByRole('button', {name: 'Save and reconnect', exact: true}).click()
    await session.wait(async () => {try {await session.attachLocal(false); return (await session.api.resource('account', signal) as Account).origin} catch {return ''}}, value => value === 'http://127.0.0.1:8788')
    await expect(session.page.getByTestId('account-entry')).toBeVisible()
  }
  await session.page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
  if (!peer) {
    await session.page.getByRole('button', {name: 'Create an account', exact: true}).click()
    await session.page.getByRole('textbox', {name: 'Name', exact: true}).fill('Isolated Reset evaluation')
    await session.page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
    await session.page.getByLabel('Password', {exact: true}).fill(password)
    await session.page.getByRole('button', {name: 'Create account', exact: true}).click()
    await session.page.getByRole('button', {name: 'I have verified my email', exact: true}).click()
  }
  await session.page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
  await session.page.getByLabel('Password', {exact: true}).fill(password)
  await session.page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  const account = () => session.api.resource('account', signal) as Promise<Account>
  const counts = () => peer ? {signins: peer.state.signins, logouts: peer.state.logouts, rotations: peer.state.rotations} : null
  const answers: {execution: string; marker: string}[] = []
  const converse = async (marker: string) => {
    const composer = session.page.getByRole('textbox', {name: 'Message', exact: true})
    await expect(composer).toBeEditable()
    await composer.fill(`Reply with exactly ${marker}. Do not use tools.`); await composer.press('Enter')
    const info = await session.api.info(signal)
    const instance = (await session.api.instances(signal)).find(item => item.id === info.home!.instanceId)!
    assert.ok(instance)
    await session.wait(() => session.api.read(instance.executionId, 0, signal), page =>
      page.records.some(record => record.direction === 'output' && JSON.stringify(record.content).includes(marker)))
    await expect(session.page.getByText(marker, {exact: true}).last()).toBeVisible()
    await session.wait(() => session.api.inspect(instance.executionId, signal), view => view.status === 'idle' || view.outcome !== null)
    answers.push({execution: instance.executionId, marker})
  }
  await converse('RESET_BEFORE_OK')
  const before = await session.api.info(signal), affinity = await account(), auth = counts()
  const components = await session.api.resource('components', signal) as ComponentSnapshot
  const secrets = await session.api.resource('secrets', signal) as SecretsSnapshot
  const other = randomUUID()
  if (peer) assert.equal((await fetch(peer.origin + '/api/local-machines', {method: 'POST', headers: {
    authorization: 'Bearer ' + peer.state.session, 'content-type': 'application/json'}, body: JSON.stringify({id: other})})).status, 200)
  const machines = structuredClone(peer?.mail.machines ?? null)
  await session.evidence.save('before-reset.bundle', Buffer.concat(await Array.fromAsync(session.api.export(undefined, signal))), 'application/json')
  await session.evidence.json('before-reset-usage', await session.api.resource('usage', signal))
  await settings(session.page)
  await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const started = Date.now()
  await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  await session.wait(async () => {try {return (await session.api.info(signal)).generation} catch {return before.generation}}, generation => generation > before.generation)
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(session.page.getByTestId('account-entry')).toHaveCount(0)
  const resetReadyMs = Date.now() - started, after = await session.api.info(signal), connected = await account()
  assert.equal(after.machineId, before.machineId); assert.notEqual(after.home!.instanceId, before.home!.instanceId)
  assert.equal(connected.accountId, affinity.accountId); assert.ok(connected.access)
  assert.deepEqual(counts(), auth); assert.deepEqual(peer?.mail.machines ?? null, machines)
  const savedEnrollment = affinity as Account & {enrollmentId: string; revision: string}
  const newEnrollment = connected as typeof savedEnrollment
  assert.equal(newEnrollment.enrollmentId, savedEnrollment.enrollmentId); assert.equal(newEnrollment.revision, savedEnrollment.revision)
  const retained = await session.api.resource('components', signal) as ComponentSnapshot
  assert.deepEqual(retained.selections.map(({id, selection}) => ({id, selection})), components.selections.map(({id, selection}) => ({id, selection})))
  assert.deepEqual(retained.permissions.selected.permissions, components.permissions.selected.permissions)
  assert.deepEqual((await session.api.resource('secrets', signal) as SecretsSnapshot).entries, secrets.entries)
  await expect(session.page.getByText('RESET_BEFORE_OK', {exact: true})).toHaveCount(0)
  await converse('RESET_AFTER_OK')
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal(false)
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(session.page.getByText('RESET_AFTER_OK', {exact: true}).last()).toBeVisible()
  assert.equal((await session.api.info(signal)).home!.instanceId, after.home!.instanceId)
  assert.deepEqual(counts(), auth)
  await converse('RESET_REOPENED_OK')
  assert.deepEqual(counts(), auth); assert.deepEqual(peer?.mail.machines ?? null, machines)
  assert.deepEqual(peer?.state.errors ?? [], [])
  const reopened = await account() as typeof savedEnrollment
  assert.equal(reopened.enrollmentId, savedEnrollment.enrollmentId); assert.equal(reopened.revision, savedEnrollment.revision)
  // Only this explicit action may end sign-in. The subsequent login must
  // reconnect the same enrollment and retained conversation, not create a machine.
  await session.page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await session.page.getByRole('button', {name: 'Sign out', exact: true}).click()
  await expect(session.page.getByTestId('account-entry')).toBeVisible()
  await expect(session.page.getByTestId('shell-rail')).toHaveCount(0)
  await session.page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
  await session.page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
  await session.page.getByLabel('Password', {exact: true}).fill(password)
  await session.page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(session.page.getByText('RESET_REOPENED_OK', {exact: true}).last()).toBeVisible()
  const relogged = await account() as typeof savedEnrollment
  assert.equal(relogged.enrollmentId, savedEnrollment.enrollmentId)
  assert.equal(BigInt(relogged.revision), BigInt(savedEnrollment.revision) + 1n)
  assert.equal((await session.api.info(signal)).home!.instanceId, after.home!.instanceId)
  await session.evidence.save('after-restart.png', await session.page.screenshot(), 'image/png')
  await session.evidence.json('result', {resetReadyMs, answers, accountRetained: true, otherMachinesRetained: peer ? true : null,
    setupRetained: true, oldHistoryErased: true, restartRetainsConversation: true, noEnvironmentAfterRestart: true, explicitRelogin: true,
    accountId: affinity.accountId, enrollmentId: savedEnrollment.enrollmentId, email,
    accountService: peer ? 'controlled-http-fixture' : 'local-development-better-auth', generationProvider: 'live-openrouter'})
}
