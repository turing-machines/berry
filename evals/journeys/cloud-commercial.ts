import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {button, manage, signIn, toolTurn} from '../fixtures/commercial-journey.ts'
import type {Page} from 'playwright-core'

type Account = {origin: string; phase: string; busy: boolean; accountId: string; enrollmentId: string;
  quotas: {unit: string; available: string; charged: string; reserved: string}[]; billing: {mode: string; subscriptions: unknown[]}}
export default async function run(session: DesktopSession, input: {email: string; origin: string; accountId: string}) {
  const password = session.credential('BERRY_CLOUD_ACCEPTANCE_PASSWORD'), checks: string[] = []
  const save = (name: string, value: unknown) => session.evidence.json(name, value)
  // The two installed Playwright versions share the public locator operations used here.
  const page = () => session.page as unknown as Page
  try {
  assert.equal(await session.app.evaluate(() => ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'RESEND_API_KEY', 'STRIPE_SECRET_KEY',
    'BERRY_CLOUD_ACCEPTANCE_PASSWORD'].every(key => process.env[key] === undefined)), true)
  checks.push('provider-keys-absent')
  await signIn(page(), input.email, password)
  // First account model discovery reopens the empty local machine. Observe its
  // user-visible readiness before binding the inspector to that host lifetime.
  // No Reconnect, manual setup or replayed account/model operation is allowed.
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 90000})
  await session.attachLocal(false)
  const account = () => session.api.resource('account', session.signal) as Promise<Account>
  const before = await session.wait(account, value => value.phase === 'connected' && !value.busy && !!value.billing)
  assert.equal(before.origin, input.origin); assert.equal(before.accountId, input.accountId)
  assert.equal(before.billing.mode, 'test'); assert.equal(before.billing.subscriptions.length, 1)
  const publicAccount = (value: Account) => ({accountId: value.accountId, enrollmentId: value.enrollmentId,
    quotas: value.quotas, billing: value.billing, origin: value.origin})
  await save('account-before', publicAccount(before)); checks.push('same-paid-account')
  await button(page(), 'Home').click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 90000})
  checks.push('home-ready-without-setup')
  const original = await toolTurn(page(), session.api, session.signal, 31, save, 'paid')
  const charged = (value: Account) => value.quotas.filter(q => q.unit === 'token').reduce((sum, q) => sum + BigInt(q.charged), 0n)
  await session.api.resource('account', session.signal, {action: 'refresh'})
  const after = await session.wait(account, value => charged(value) > charged(before) && value.quotas.every(q => q.reserved === '0'))
  await save('account-after', publicAccount(after)); checks.push('real-tool-settled')
  await manage(page())
  await button(page(), 'Keep subscription').click(); await button(page(), 'Confirm subscription change').click()
  await button(page(), 'Cancel subscription').waitFor({timeout: 60000}); checks.push('undo-cancellation')
  await button(page(), 'Cancel subscription').click(); await button(page(), 'Confirm subscription change').click()
  await button(page(), 'Keep subscription').waitFor({timeout: 60000}); checks.push('cancel-renewal')
  await session.close(); await session.launch(undefined, {credentials: false})
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
  await session.attachLocal(false)
  const reopened = await session.api.info(session.signal)
  assert.equal(reopened.machineId, original.machineId); assert.equal(reopened.executionId, original.execution)
  await session.expect(session.page.getByText(/527/).last()).toBeVisible()
  checks.push('same-home-after-restart')
  // Startup already refreshes the saved account. Observe that original action;
  // a second POST while it is busy correctly refuses with conflict.
  const retained = await session.wait(account, value => value.phase === 'connected' && !value.busy && !!value.billing)
  assert.equal(retained.accountId, before.accountId); assert.equal(retained.enrollmentId, before.enrollmentId)
  assert.deepEqual(retained.quotas, after.quotas); checks.push('balance-retained')
  await session.evidence.save('restarted.png', await session.page.screenshot(), 'image/png')
  await manage(page()); await button(page(), 'Keep subscription').waitFor()
  await button(page(), 'Sign out').click()
  await signIn(page(), input.email, password); await session.attachLocal(false)
  const signedIn = await session.wait(account, value => value.phase === 'connected' && !value.busy && !!value.billing)
  assert.equal(signedIn.accountId, before.accountId); assert.equal(signedIn.enrollmentId, before.enrollmentId)
  await button(page(), 'Home').click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
  assert.equal((await session.api.info(session.signal)).machineId, original.machineId)
  await save('account-signed-in-again', publicAccount(signedIn))
  checks.push('signout-signin')
  const continued = await toolTurn(page(), session.api, session.signal, 37, save, 'continued')
  assert.equal(continued.execution, original.execution)
  await session.api.resource('account', session.signal, {action: 'refresh'})
  const settled = await session.wait(account, value => charged(value) > charged(signedIn) && value.quotas.every(q => q.reserved === '0'))
  await save('account-continued', publicAccount(settled))
  checks.push('continued-tool-after-restart-and-signin')
  } finally {await save('result', {checks, accountId: input.accountId})}
}
