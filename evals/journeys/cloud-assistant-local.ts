import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

function accountEvidence(value: any) {
  const {secret, ...observation} = value
  assert.ok(typeof secret === 'string' && secret.length > 0)
  return {...observation, secretReference: secret}
}

// This journey uses only the shipped application. Supplier and fixture observer
// credentials remain in their Linux owners, outside the packaged application.
export default async function run(session: DesktopSession, input: {origin: string}) {
  const {page, expect} = session
  await page.getByRole('button', {name: 'Developer settings', exact: true}).waitFor({timeout: 60000})
  await session.connectLocal(false)
  const absent = await session.app.evaluate(() => ['BERRY_CLOUD_ENROLLMENT_KEY', 'OPENROUTER_API_KEY',
    'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY'].every(name => process.env[name] === undefined))
  assert.equal(absent, true)
  await page.getByRole('button', {name: 'Developer settings', exact: true}).click()
  await page.getByRole('textbox', {name: 'Cloud server address', exact: true}).fill(input.origin)
  await page.getByRole('button', {name: 'Save and reconnect', exact: true}).click()
  await expect.poll(async () => {
    try {await session.attachLocal(false); return (await session.api.resource('account', session.signal) as any).origin}
    catch {return null}
  }).toBe(input.origin)
  const email = `local-assistant-${randomUUID()}@example.test`, password = randomUUID()
  await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
  await page.getByRole('button', {name: 'Create an account', exact: true}).click()
  await page.getByRole('textbox', {name: 'Name', exact: true}).fill('Local Assistant acceptance')
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  // Only this isolated loopback Auth composition accepts synthetic verified
  // identities. This is deliberately not mailbox ownership acceptance.
  await page.getByRole('button', {name: 'I have verified my email', exact: true}).click()
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill(email)
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await session.attachLocal(false)
  const account = () => session.api.resource('account', session.signal) as Promise<any>
  const before = await session.wait(account, value => value.phase === 'connected' && !value.busy)
  await session.evidence.json('account-before', accountEvidence(before))
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await page.getByRole('button', {name: 'Manage account', exact: true}).click()
  await page.getByRole('button', {name: 'Connection details', exact: true}).click()
  await page.getByRole('button', {name: 'Apply Cloud models', exact: true}).click()
  await expect.poll(async () => {
    try {await session.attachLocal(false); return (await account()).models?.reopenRequired}
    catch {return true}
  }, {timeout: 30000}).toBe(false)
  const pending = (await session.api.info(session.signal)).pending ?? []
  for (const item of pending.filter(item => item.id === 'assistant')) {
    const title = item.agents[0]!.title
    await allAgents(page)
    await page.getByRole('button', {name: `Review setup for ${title}`, exact: true}).click()
    await page.getByRole('button', {name: `Review required access for ${title}`, exact: true}).click()
    await expect(page.getByRole('button', {name: `Confirm setup for ${title}`, exact: true})).toBeEnabled()
    await session.evidence.save('review.png', await page.screenshot(), 'image/png')
    await page.getByRole('button', {name: `Confirm setup for ${title}`, exact: true}).click()
    await session.wait(() => session.api.info(session.signal), value => !value.pending?.some(item => item.id === 'assistant'))
  }
  // Explicit first opening uses the agent's ordinary action. Reviewing setup
  // alone does not start work, including on published clients predating Open Home.
  await allAgents(page)
  await page.getByRole('button', {name: 'Open Assistant', exact: true}).click()
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  const message = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(message).toBeEditable()
  const original = await session.api.info(session.signal), executionId = original.executionId
  assert.ok(executionId)
  const prompt = 'Use exec once to run node -p "17 * 23". Report its observed result. Do not read files, contact anyone, or perform other work.'
  await session.evidence.json('submission-intent', {machineId: original.machineId, executionId, prompt})
  await message.fill(prompt)
  await page.getByRole('button', {name: 'Send', exact: true}).click()
  // There is exactly one UI submission. An uncertain response fails this trial;
  // no retry, alternate task or replacement execution can make it pass.
  await session.wait(() => session.api.status(executionId, session.signal), value => value.waitingInput && value.outcome === null)
  await expect(page.getByText(/391/).last()).toBeVisible({timeout: 120000})
  const calls = await session.api.calls(executionId, session.signal)
  assert.equal(calls.more, false)
  const executed = calls.calls.filter(call => call.name === "computer.exec")
  assert.equal(executed.length, 1); assert.equal(executed[0]!.status, 'completed')
  const generated = calls.calls.filter(call => call.name === 'generate')
  assert.equal(generated.length, 2)
  let native = 0n
  for (const call of generated) {
    assert.equal(call.status, 'completed'); assert.ok(call.usage)
    native += BigInt(call.usage.input_tokens!) + BigInt(call.usage.output_tokens!)
  }
  await session.api.resource('account', session.signal, {action: 'refresh'})
  const after = await session.wait(account, value => value.quotas?.some((quota: any) => BigInt(quota.charged) > 0n))
  const charged = (value: any) => value.quotas.reduce((sum: bigint, quota: any) => sum + BigInt(quota.charged), 0n)
  assert.equal(charged(before), 0n); assert.equal(charged(after), native)
  assert.ok(after.quotas.every((quota: any) => quota.reserved === '0'))
  await session.evidence.json('calls', calls)
  await session.evidence.json('account-after', accountEvidence(after))
  await session.evidence.save('reply.png', await page.screenshot(), 'image/png')
  await session.close(); await session.launch(undefined, {credentials: false})
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await session.attachLocal(false)
  const reopened = await session.api.info(session.signal)
  assert.equal(reopened.machineId, original.machineId); assert.equal(reopened.executionId, executionId)
  await expect(session.page.getByText(/391/).last()).toBeVisible()
  const retained = await session.wait(account, value => value.phase === 'connected' && !value.busy)
  assert.equal(retained.accountId, after.accountId); assert.equal(retained.enrollmentId, after.enrollmentId)
  assert.equal(retained.secret, after.secret, 'Preserve the original account-origin custody reference')
  assert.equal(retained.origin, input.origin)
  await session.api.resource('account', session.signal, {action: 'refresh'})
  assert.deepEqual((await account()).quotas, after.quotas)
  await session.evidence.json('result', {passed: true, providerCredentialsAbsent: absent, email,
    accountId: after.accountId, enrollmentId: after.enrollmentId, machineId: original.machineId,
    executionId, generated: generated.length, executed: executed.length, nativeTokens: String(native), retained: true})
}
