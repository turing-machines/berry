import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium, expect} from '@playwright/test'

export async function journey(config, record) {
  const browser = await chromium.launch({headless: true, channel: 'chromium'})
  const page = await browser.newPage({viewport: {width: 1180, height: 960}}), errors = []
  page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(30000)
  await page.addInitScript(connection => {
    window.berry = {connection: async () => connection, savedConnection: async () => connection, saveConnection: async () => {},
      view: {id: 'billing-fixture', dedicated: false}, onDestination: () => () => {}, onResume: () => () => {}, onStartup: () => () => {},
      notify: async () => false, openExternal: url => {window.open(url, '_blank', 'noopener,noreferrer')}, browser: {present: async () => {}}}
  }, {url: config.machine, token: config.token, sameHost: true})
  const button = name => page.getByRole('button', {name, exact: true})
  const signIn = async () => {
    await page.getByRole('textbox', {name: 'Email', exact: true}).fill(config.email)
    await page.getByRole('textbox', {name: 'Password', exact: true}).fill(config.password)
    await button('Sign in').click(); await expect(button('Account menu')).toBeVisible()
  }
  const manage = async () => {await button('Account menu').click(); await button('Manage account').click()}
  try {
    await page.goto(config.client)
    await button('Continue with Email').click(); await button('Create an account').click()
    await page.getByRole('textbox', {name: 'Name', exact: true}).fill('Sandbox lifecycle')
    await page.getByRole('textbox', {name: 'Email', exact: true}).fill(config.email)
    await page.getByRole('textbox', {name: 'Password', exact: true}).fill(config.password)
    await button('Create account').click(); await expect(button('I have verified my email')).toBeVisible()
    const emails = await (await fetch(config.origin + '/__dev/mail')).json(), message = emails.find(m => m.to === config.email && m.purpose === 'verify')
    assert.ok(message); const verified = await fetch(message.url, {redirect: 'manual'}); assert.ok(verified.status < 400)
    await button('I have verified my email').click(); await signIn(); await manage()
    await expect(page.getByText(/100,000 token available/)).toBeVisible(); await record('signup-verification-signin-free')
    await page.getByRole('textbox', {name: 'Profile name'}).fill('Billing acceptance')
    await button('Save profile').click(); await expect(button('Save profile')).toBeDisabled()
    const personal = page.getByText('Personal', {exact: true}).locator('..')
    await personal.getByRole('button', {name: 'Choose plan', exact: true}).click()
    await button('Continue payment').click(); await record('checkout-open')
    let checkout
    await expect.poll(() => {
      checkout = page.frames().find(frame => /https:\/\/(?:checkout|js)\.stripe\.com\/.*(?:embedded-checkout|checkout)/.test(frame.url()))
      return !!checkout
    }, {timeout: 45000}).toBe(true)
    await checkout.locator('input[autocomplete="email"]').fill(config.email)
    // Stripe owns the card form; the Berry app never receives card data.
    await checkout.locator('input[autocomplete="cc-number"],input[name="cardNumber"]').first().fill(config.authentication ? '4000000000003220' : '4242424242424242')
    await checkout.locator('input[autocomplete="cc-exp"],input[name="cardExpiry"]').first().fill('1230')
    await checkout.locator('input[autocomplete="cc-csc"],input[name="cardCvc"]').first().fill('123')
    const country = checkout.locator('select[name="billingCountry"]'); await country.selectOption('US')
    const manual = checkout.getByRole('button', {name: 'Enter address manually', exact: true}); if (await manual.isVisible()) await manual.click()
    for (const [selector, value] of [['input[name="billingName"]', 'Berry sandbox'], ['input[name="billingAddressLine1"]', '1 Market St'], ['input[name="billingLocality"]', 'San Francisco'], ['input[name="billingPostalCode"]', '94105']]) {
      const input = checkout.locator(selector); if (await input.isVisible()) await input.fill(value)
    }
    const state = checkout.locator('select[name="billingAdministrativeArea"]'); if (await state.isVisible()) await state.selectOption('CA')
    await expect(checkout.locator('input[name="enableStripePass"]')).toHaveCount(0)
    await record('card-form-ready')
    await checkout.getByRole('button', {name: /Subscribe|Pay|Start/}).last().click(); await record('card-submitted')
    if (config.authentication) {
      let challenge
      await expect.poll(async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('https://testmode-acs.stripe.com/')) continue
          const button = frame.getByRole('button', {name: 'Complete', exact: true})
          if (await button.isVisible().catch(() => false)) {challenge = button; return true}
        }
        return false
      }, {timeout: 45000}).toBe(true)
      // Keyboard submission does not race the outer account scroll while the
      // issuer frame enters. A submitted gesture is not proof of completion.
      await challenge.focus(); await page.keyboard.press('Enter')
      await expect.poll(async () => await challenge.isVisible().catch(() => false), {timeout: 45000}).toBe(false)
      await record('sandbox-3ds-authenticated')
    }
    await expect(page.getByText(/1,000,000 token available/)).toBeVisible({timeout: 90000}); await record('paid')
    for (const name of ['Plus', 'Power', 'Personal']) {
      const choice = button(`Switch to ${name} at renewal`)
      // Returning from Stripe can refresh the human session during the click.
      // This must not consume a local selection before its confirmation appears.
      if (name === 'Plus') await choice.evaluate(node => node.addEventListener('mousedown', () => window.dispatchEvent(new Event('focus')), {once: true}))
      await choice.click()
      assert.deepEqual(errors, [], 'Selecting a plan must not throw in the shared renderer')
      await expect(button('Confirm subscription change')).toBeVisible()
      if (name === 'Plus') await record('focus-refresh-keeps-confirmation')
      await button('Confirm subscription change').click()
      await expect(page.getByText(new RegExp(`^${name} renews `))).toBeVisible({timeout: 60000})
      await expect(page.getByText(/1,000,000 token available/)).toBeVisible()
      await record(`select-${name.toLowerCase()}`)
    }
    await button('Cancel subscription').click(); await button('Confirm subscription change').click()
    await expect(button('Keep subscription')).toBeVisible({timeout: 60000}); await record('cancel')
    await page.reload(); await manage(); await expect(button('Keep subscription')).toBeVisible(); await record('reload-retains-cancellation')
    await button('Keep subscription').click(); await button('Confirm subscription change').click()
    await expect(button('Cancel subscription')).toBeVisible({timeout: 60000}); await record('keep')
    await button('Payment methods and invoices').click(); await expect(button('Open secure payment management')).toBeVisible()
    const popup = page.waitForEvent('popup')
    await button('Open secure payment management').click()
    const portal = await popup; await portal.waitForLoadState('domcontentloaded')
    assert.equal(new URL(portal.url()).origin, 'https://billing.stripe.com')
    await expect(portal.getByText(/Payment method/i).first()).toBeVisible(); await portal.close()
    await record('payment-management-portal')
    const downloading = page.waitForEvent('download')
    await button('Export account records').click()
    const downloaded = await downloading
    assert.equal(downloaded.suggestedFilename(), 'berry-account.json')
    const chunks = []; for await (const chunk of await downloaded.createReadStream()) chunks.push(chunk)
    const exported = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    assert.equal(exported.format, 'berry-account-export-v1')
    assert.deepEqual(exported.pages.map(p => p.section), ['profile','machines','enrollments','periods','usage'])
    assert.ok(!JSON.stringify(exported).includes(config.password)); await record('account-export')
    await button('Close account').click()
    await page.getByLabel('Current password', {exact: true}).fill(config.password)
    await button('Confirm account closure').click()
    await expect(page.getByText(/^Account closes on /)).toBeVisible()
    await expect(button('Keep subscription')).toBeVisible({timeout: 60000}); await record('closure-cancels-renewals')
    await page.reload(); await manage()
    await expect(page.getByText(/^Account closes on /)).toBeVisible(); await record('closure-survives-reload')
    await button('Keep my account').click(); await expect(button('Close account')).toBeVisible()
    await expect(button('Keep subscription')).toBeVisible(); await record('withdrawal-keeps-renewal-cancelled')
    await button('Keep subscription').click(); await button('Confirm subscription change').click()
    await expect(button('Cancel subscription')).toBeVisible({timeout: 60000})
    await page.screenshot({path: join(config.directory, 'account.png'), fullPage: true})
    await button('Sign out').click(); await button('Continue with Email').click(); await signIn(); await manage()
    await expect(page.getByRole('textbox', {name: 'Profile name'})).toHaveValue('Billing acceptance')
    await expect(page.getByText(/1,000,000 token available/)).toBeVisible(); await record('signout-signin-preserves-profile-and-plan')
    assert.deepEqual(errors, [])
  } catch (error) {
    await page.screenshot({path: join(config.directory, 'failure.png'), fullPage: true})
    await writeFile(join(config.directory, 'frames.json'), JSON.stringify(await Promise.all(page.frames().map(async f => ({url: (() => {try {const u = new URL(f.url()); return u.origin + u.pathname} catch {return 'blank'}})(), inputs: await f.locator('input,select,button').evaluateAll(nodes => nodes.map(n => ({tag: n.tagName, name: n.getAttribute('name'), type: n.getAttribute('type'), autocomplete: n.getAttribute('autocomplete'), text: n.tagName === 'BUTTON' ? n.textContent : null}))).catch(() => [])})))), {mode: 0o600})
    await writeFile(join(config.directory, 'failure.txt'), `${error}\nRenderer errors: ${JSON.stringify(errors)}\n${await page.locator('body').innerText()}`, {mode: 0o600})
    throw error
  } finally {await browser.close()}
}
