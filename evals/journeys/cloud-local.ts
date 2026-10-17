import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {isObject} from '../../utils/object.ts'

type Account = {phase: string; busy: boolean; feedback: string; message: string; accountId: string; enrollmentId: string; machineId: string; credits: {charged: string; available: string; reserved: string}; models: {reopenRequired: boolean}}
function accountEvidence(value: Account) {
  const {secret, ...observation} = value as Account & {secret: string}
  assert.equal(secret, 'BERRY_CLOUD')
  // This is the public custody reference. Name its role explicitly in the
  // evidence projection so it is not mistaken for a credential to redact.
  return {...observation, secretReference: secret}
}
export default async function run(session: DesktopSession, input: {origin: string; hosted?: boolean}) {
  const {expect} = session
  let stage = 'initial account'
  const actions: string[] = []
  try {
  await expect(session.page.getByTestId('account-gate').or(session.page.getByRole('button', {name: 'Home', exact: true})).first()).toBeVisible({timeout: 60000})
  // Observe the real signed-out machine without the harness's optional fixture
  // sign-in. Subsequent attachment happens only after actual Cloud authentication.
  await session.attachLocal(false)
  await session.ready()
  const initial = session.api
  const before = await session.wait(() => initial.resource('account', session.signal) as Promise<Account>, value => value.phase === 'signed-out')
  assert.equal(before.phase, 'signed-out'); assert.equal(before.accountId, null)
  stage = 'development origin'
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
  stage = 'registration'
  let page = session.page
  page.on('request', request => {
    if (!new URL(request.url()).pathname.endsWith('/resources/account') || request.method() !== 'POST') return
    try {const value = JSON.parse(request.postData() ?? '{}'); if (typeof value.action === 'string' && actions.length < 32) actions.push(value.action)} catch {}
  })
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
  const signedIn = page.waitForResponse(response => {
    if (!new URL(response.url()).pathname.endsWith('/resources/account') || response.request().method() !== 'POST') return false
    try {return JSON.parse(response.request().postData() ?? '{}').action === 'signin'} catch {return false}
  })
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  const response = await signedIn
  assert.equal(response.status(), 200)
  const accepted = await response.json() as Account
  assert.equal(accepted.feedback, 'success', accepted.message)
  assert.equal(accepted.phase, 'connected')
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  stage = 'connected account'
  await session.attachLocal(false)
  await session.ready()
  const read = () => session.api.resource('account', session.signal) as Promise<Account>
  const connected = await session.wait(read, value => {
    assert.notEqual(value.feedback, 'error', value.message)
    return value.phase === 'connected' && !value.busy
  })
  await session.evidence.json('account-before', accountEvidence(connected))
  assert.equal(connected.phase, 'connected'); assert.equal(connected.enrollmentId, before.enrollmentId)
  stage = 'model activation'
  // The idle machine reopens by itself to reach the models the account opens
  // through its own model connections; no grant or button is involved.
  for (;;) {
    try {
      const value = await read()
      if (value.phase === 'connected' && !value.models.reopenRequired) break
    } catch (error) {if (!(error instanceof Error) || !error.message.includes('transport failed')) throw error}
    await delay(250, undefined, {signal: session.signal}); await session.attachLocal(false)
  }
  page = session.page
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await session.attachLocal(false)
  await session.ready()
  stage = 'generation'
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Verify the complete local Cloud chain.')
  await page.getByRole('button', {name: 'Send', exact: true}).click()
  await expect(page.getByText(/Development supplier received:/).last()).toBeVisible({timeout: 60000})
  await session.evidence.save('reply.png', await page.screenshot(), 'image/png')
  await session.api.resource('account', session.signal, {action: 'refresh'})
  const charged = await session.wait(read, value => BigInt(value.credits.charged) > 0n)
  assert.equal(charged.credits.reserved, '0')
  await session.evidence.json('account-after', accountEvidence(charged))
  stage = 'retained restart'
  await session.close(); await session.launch()
  await expect(session.page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await session.attachLocal(false)
  await session.ready()
  const retained = await session.wait(read, value => value.phase === 'connected' && !value.busy)
  assert.equal(retained.accountId, charged.accountId); assert.equal(retained.enrollmentId, charged.enrollmentId)
  assert.equal(retained.machineId, before.machineId)
  await session.api.resource('account', session.signal, {action: 'refresh'})
  assert.deepEqual((await read()).credits, charged.credits)
  await expect(session.page.getByText(/Development supplier received:/).last()).toBeVisible()
  if (input.hosted) {
    stage = 'hosted entry'
    page = session.page
    for (const path of ['/__dev/status', '/api/services/account/v1']) {
      const refused = await fetch(input.origin + path, {headers: {origin: new URL(page.url()).origin, 'sec-fetch-site': 'cross-site'}, signal: session.signal})
      assert.equal(refused.status, 403, path)
    }
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await page.getByRole('menuitem', {name: 'Manage account', exact: true}).click()
    await page.getByRole('button', {name: 'Developer settings', exact: true}).click()
    await page.getByRole('button', {name: 'Manage machines', exact: true}).click()
    await page.getByRole('button', {name: 'Create hosted machine', exact: true}).click()
    const openHosted = page.getByRole('button', {name: 'Open machine', exact: true}), placementDeadline = Date.now() + 60000
    while (!await openHosted.isVisible() || !await openHosted.isEnabled()) {
      assert.ok(Date.now() < placementDeadline, 'Hosted placement did not become ready')
      await page.getByRole('button', {name: 'Refresh machines', exact: true}).click()
      await delay(500, undefined, {signal: session.signal})
    }
    await openHosted.click()
    await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
    await page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
    await page.getByLabel('Password', {exact: true}).fill(password)
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    await page.getByRole('button', {name: 'Home', exact: true}).click()
    const composer = page.getByRole('textbox', {name: 'Message', exact: true})
    await expect(composer).toBeEditable({timeout: 60000})
    const idleDeadline = Date.now() + 15000
    const sleeping = await session.wait(async () => {
      assert.ok(Date.now() < idleDeadline, 'The open desktop kept the idle hosted kernel resident')
      return (await (await fetch(input.origin + '/__dev/status', {signal: session.signal})).json()).hosting.residency
    },
      value => value.machines === 1 && value.resident === 0)
    await session.evidence.json('hosted-before-idle', sleeping)
    stage = 'hosted account after idle'
    const stableUntil = Date.now() + 10000
    while (Date.now() < stableUntil) {
      await delay(500, undefined, {signal: session.signal})
      const status = await (await fetch(input.origin + '/__dev/status', {signal: session.signal})).json()
      assert.equal(status.hosting.residency.resident, 0, 'An unchanged open workspace must not wake its kernel')
    }
    await delay(65000, undefined, {signal: session.signal})
    await session.wait(async () => (await (await fetch(input.origin + '/__dev/status', {signal: session.signal})).json()).hosting.residency,
      value => value.resident === 0)
    await session.evidence.json('hosted-after-idle', await (await fetch(input.origin + '/__dev/status', {signal: session.signal})).json())
    await expect(composer).toBeEditable()
    await composer.fill('Continue after the hosted machine slept.')
    await page.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(page.getByText(/Development supplier received/).last()).toBeVisible({timeout: 60000})
  }
  await session.evidence.json('result', {signup: true, verification: true, signIn: true, modelReply: true, quotaCharged: true, retained: true,
    ...(input.hosted ? {hostedIdle: true} : {})})
  await session.evidence.json('account-actions', actions)
  } catch (error) {throw new Error(`Local Cloud ${stage} (${actions.join(',')}): ${error instanceof Error ? error.message : String(error)}`)}
}
