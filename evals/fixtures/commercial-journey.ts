import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import type {Frame, Page, Request} from 'playwright-core'
import type {Api} from '../../clients/shared/api.ts'

export const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true})
export async function observePayment(page: Page) {
  const events: unknown[] = []
  // Provider traffic metadata and the trusted button event only: no headers,
  // query strings, card fields, client secrets or request/response bodies.
  const requestEvent = (kind: 'request' | 'requestfailed', request: Request) => {
    const url = new URL(request.url())
    if (url.hostname === 'api.stripe.com') events.push({kind, method: request.method(), path: url.pathname,
      ...(kind === 'requestfailed' ? {error: request.failure()?.errorText} : {}), at: Date.now()})
  }
  page.on('request', request => requestEvent('request', request))
  page.on('requestfailed', request => requestEvent('requestfailed', request))
  page.on('response', response => {
    const url = new URL(response.url())
    if (url.hostname === 'api.stripe.com') events.push({kind: 'response', path: url.pathname, status: response.status(), at: Date.now()})
  })
  await page.exposeBinding('__berryPaymentObservation', (_source, event: unknown) => {events.push(event)})
  await page.addInitScript(() => {
    for (const kind of ['pointerdown', 'click', 'submit']) document.addEventListener(kind, event => {
      const target = event.target instanceof Element ? event.target.closest('button') : null
      void (window as unknown as {__berryPaymentObservation(event: unknown): Promise<void>}).__berryPaymentObservation({kind,
        origin: location.origin, tag: event.target instanceof Element ? event.target.tagName : null,
        testId: target?.getAttribute('data-testid'), trusted: event.isTrusted, at: Date.now()})
    }, true)
  })
  return events
}
export async function signIn(page: Page, email: string, password: string) {
  await button(page, 'Continue with Email').click()
  await page.getByLabel('Email', {exact: true}).fill(email)
  await page.getByLabel('Password', {exact: true}).fill(password)
  await button(page, 'Sign in').click()
  await button(page, 'Account menu').waitFor({timeout: 120000})
}
export async function manage(page: Page) {
  await button(page, 'Account menu').click()
  await page.getByRole('menuitem', {name: 'Manage account', exact: true}).click()
}
export async function toolTurn(page: Page, api: Api, signal: AbortSignal, factor: number,
  record: (name: string, value: unknown) => Promise<void>, label: string) {
  await button(page, 'Home').click()
  const message = page.getByRole('textbox', {name: 'Message', exact: true})
  await message.waitFor({timeout: 90000})
  assert.ok(await message.isEditable(), 'The ordinary Home must be ready without setup')
  const machine = await api.info(signal), execution = machine.executionId
  assert.ok(execution && machine.agents.some(agent => agent.id === machine.home?.agentId && agent.available))
  const before = await api.calls(execution, signal)
  assert.equal(before.more, false, 'This isolated conversation must fit one observed page')
  const prompt = `Use exec once to run node -p "17 * ${factor}". Report the observed result. Do not read files, contact anyone, delegate, or perform other work.`
  await record(label + '-intent', {machineId: machine.machineId, execution, prompt, maximumSubmissions: 1})
  await message.fill(prompt)
  await button(page, 'Send').click()
  const deadline = Date.now() + 180000
  for (;;) {
    signal.throwIfAborted()
    const status = await api.status(execution, signal)
    assert.equal(status.outcome, null, 'Retain the original failed work; never resubmit it')
    if (status.waitingInput && await page.getByText(new RegExp(String(17 * factor))).count()) break
    assert.ok(Date.now() < deadline, 'Original turn did not finish; no automatic inference retry')
    await delay(1000, undefined, {signal})
  }
  const after = await api.calls(execution, signal)
  assert.equal(after.more, false)
  const calls = after.calls.slice(before.calls.length)
  await record(label + '-calls', calls)
  const commands = calls.filter(call => call.name !== null && /(?:^|\.)exec$/.test(call.name))
  assert.equal(commands.length, 1, 'Exactly one actual command must have run')
  assert.equal(commands[0]!.status, 'completed')
  assert.ok(calls.some(call => call.name === 'generate' && call.status === 'completed' && call.usage))
  return {machineId: machine.machineId, execution, answer: String(17 * factor), calls: after.calls.length}
}

export async function testCard(page: Page, email: string, beforeSubmit?: () => Promise<void>) {
  const deadline = Date.now() + 60000
  let checkout: Frame | undefined
  while (!checkout) {
    // Express Checkout and loading frames also contain "checkout" in their URL.
    // Bind the visible card form, never the first matching provider frame.
    const forms: Frame[] = []
    for (const frame of page.frames()) if (/^https:\/\/(?:checkout|js)\.stripe\.com\//.test(frame.url())
      && await frame.locator('input[autocomplete="email"]').isVisible().catch(() => false)
      && await frame.getByTestId('hosted-payment-submit-button').count()) forms.push(frame)
    assert.ok(forms.length <= 1, 'Exactly one visible original Stripe payment form')
    checkout = forms[0]
    if (checkout) break
    assert.ok(Date.now() < deadline, 'The actual Stripe payment frame did not open')
    await delay(250)
  }
  await checkout.locator('input[autocomplete="email"]').fill(email)
  await checkout.locator('input[autocomplete="cc-number"],input[name="cardNumber"]').first().fill('4242424242424242')
  await checkout.locator('input[autocomplete="cc-exp"],input[name="cardExpiry"]').first().fill('1234')
  await checkout.locator('input[autocomplete="cc-csc"],input[name="cardCvc"]').first().fill('123')
  await checkout.locator('select[name="billingCountry"]').selectOption('US')
  const manual = checkout.getByRole('button', {name: 'Enter address manually', exact: true})
  if (await manual.isVisible()) await manual.click()
  for (const [selector, value] of [['input[name="billingName"]', 'Berry sandbox'], ['input[name="billingAddressLine1"]', '1 Market St'], ['input[name="billingLocality"]', 'San Francisco'], ['input[name="billingPostalCode"]', '94105']] as const) {
    const field = checkout.locator(selector)
    if (await field.isVisible()) await field.fill(value)
  }
  const state = checkout.locator('select[name="billingAdministrativeArea"]')
  if (await state.isVisible()) await state.selectOption('CA')
  const submit = checkout.getByTestId('hosted-payment-submit-button')
  await submit.scrollIntoViewIfNeeded()
  await beforeSubmit?.()
  const confirmed = page.waitForResponse(response => new URL(response.url()).hostname === 'api.stripe.com'
    && /\/v1\/payment_pages\/cs_test_[^/]+\/confirm$/.test(new URL(response.url()).pathname)
    && response.request().method() === 'POST', {timeout: 60000})
  void confirmed.catch(() => {})
  await submit.click()
  const response = await confirmed
  assert.equal(response.status(), 200, 'Stripe must confirm the original sandbox payment')
  const receipt = await response.json()
  const phase = (value: unknown) => typeof value === 'string' && /^[a-z_]{1,64}$/.test(value) ? value : undefined
  // Retain outcome diagnostics without card data, client secrets or session URLs.
  return {httpStatus: response.status(), fields: Object.keys(receipt), status: phase(receipt.status),
    state: phase(receipt.state), paymentStatus: phase(receipt.payment_status), error: phase(receipt.error?.code),
    paymentIntentStatus: phase(receipt.payment_intent?.status), setupIntentStatus: phase(receipt.setup_intent?.status)}
}
