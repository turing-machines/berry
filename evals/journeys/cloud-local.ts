import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {isObject} from '../../utils/object.ts'
import {Api} from '../../clients/shared/api.ts'

type Account = {phase: string; busy: boolean; accountId: string; enrollmentId: string; machineId: string; quotas: {charged: string; available: string; reserved: string}[]}
function accountEvidence(value: Account) {
  const {secret, ...observation} = value as Account & {secret: string}
  assert.equal(secret, 'BERRY_CLOUD')
  // This is the public custody reference. Name its role explicitly in the
  // evidence projection so it is not mistaken for a credential to redact.
  return {...observation, secretReference: secret}
}
export default async function run(session: DesktopSession, input: {origin: string}) {
  const {expect} = session
  await expect(session.page.getByTestId('account-gate').or(session.page.getByRole('button', {name: 'Home', exact: true}))).toBeVisible({timeout: 60000})
  // Observe the real signed-out machine without the harness's optional fixture
  // sign-in. Subsequent attachment happens only after actual Cloud authentication.
  const connection = JSON.parse(await readFile(join(session.profile, 'machine/connection.json'), 'utf8'))
  const initial = new Api(connection, fetch, 'poll')
  const before = await initial.resource('account', session.signal) as Account
  assert.equal(before.phase, 'signed-out'); assert.equal(before.accountId, null)
  await session.close()
  const history = await session.wait(async () => {
    try {return await History.open(new FileStore(join(session.profile, 'machine/machine.sqlite')), () => {throw new Error('Expected original trial History')})}
    catch (error) {if ((error as Error).message.includes('locked')) return undefined; throw error}
  }, value => !!value)
  try {
    const state = new State(history!)
    for (const key of ['configuration', 'identity']) {
      const record = await state.get('machine.cloud-account', key)
      assert.ok(isObject(record.value))
      if (key === 'identity') {assert.equal(record.value.subject, null); assert.equal(record.value.accountId, null)}
      await state.set('machine.cloud-account', key, record.version, {...record.value, origin: input.origin})
    }
  } finally {await history!.close()}
  await session.launch()
  let page = session.page
  await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
  await page.getByRole('button', {name: 'Create an account', exact: true}).click()
  const email = `local-${randomUUID()}@example.test`, password = 'local-development-password'
  await page.getByRole('textbox', {name: 'Name', exact: true}).fill('Local Cloud acceptance')
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await expect(page.getByRole('button', {name: 'I have verified my email', exact: true})).toBeVisible()
  const mails = await (await fetch(input.origin + '/__dev/mail', {signal: session.signal})).json() as {to: string; purpose: string; url: string}[]
  const verification = mails.findLast(mail => mail.to === email && mail.purpose === 'verify')
  assert.ok(verification)
  const verified = await fetch(verification.url, {redirect: 'manual', signal: session.signal}); assert.ok(verified.status < 400)
  await page.getByRole('button', {name: 'I have verified my email', exact: true}).click()
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await session.attachLocal()
  const read = () => session.api.resource('account', session.signal) as Promise<Account>
  const connected = await session.wait(read, value => !value.busy)
  await session.evidence.json('account-before', accountEvidence(connected))
  assert.equal(connected.phase, 'connected'); assert.equal(connected.enrollmentId, before.enrollmentId)
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await page.getByRole('button', {name: 'Manage account', exact: true}).click()
  await page.getByText('Connection details', {exact: true}).click()
  await page.getByRole('button', {name: 'Apply Cloud models', exact: true}).click()
  page = session.page
  await expect(page.getByRole('button', {name: 'Apply Cloud models', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await session.attachLocal()
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Verify the complete local Cloud chain.')
  await page.getByRole('button', {name: 'Send', exact: true}).click()
  await expect(page.getByText(/Development supplier received:/).last()).toBeVisible({timeout: 60000})
  await session.evidence.save('reply.png', await page.screenshot(), 'image/png')
  await session.api.resource('account', session.signal, {action: 'refresh'})
  const charged = await session.wait(read, value => value.quotas.some(quota => BigInt(quota.charged) > 0n))
  assert.equal(charged.quotas[0]!.reserved, '0')
  await session.evidence.json('account-after', accountEvidence(charged))
  await session.close(); await session.launch()
  await expect(session.page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await session.attachLocal()
  const retained = await session.wait(read, value => !value.busy)
  assert.equal(retained.accountId, charged.accountId); assert.equal(retained.enrollmentId, charged.enrollmentId)
  assert.equal(retained.machineId, before.machineId)
  await session.api.resource('account', session.signal, {action: 'refresh'})
  assert.deepEqual((await read()).quotas, charged.quotas)
  await expect(session.page.getByText(/Development supplier received:/).last()).toBeVisible()
  await session.evidence.json('result', {signup: true, verification: true, signIn: true, modelReply: true, quotaCharged: true, retained: true})
}
