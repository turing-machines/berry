import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {Api} from '../../clients/shared/api.ts'
import {hostedConnection, type Connection} from '../../clients/shared/connection.ts'
import {scenario} from '../scenario.ts'
import {button, manage, observePayment, signIn, testCard, toolTurn} from '../fixtures/commercial-journey.ts'

type Account = {account: {id: string}; quotas: {unit: string; charged: string; reserved: string; available: string}[]}
export default scenario({id: 'cloud-commercial-live', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 900000,
  evidenceBytes: 67108864, description: 'One new public account uses Free, real hosted Tools, actual sandbox Checkout, paid consumption and subscription management through the deployed shared application.',
  async run(context) {
    const {email, origin, apiOrigin, resume} = context.input
    assert.ok(resume === undefined || resume === true)
    assert.equal(origin, 'https://app.stage.strawberry.ai')
    assert.equal(apiOrigin, 'https://billing.stage.strawberry.ai')
    assert.ok(typeof email === 'string' && /^delivered\+berry-commercial-[a-f0-9-]+@resend\.dev$/.test(email))
    const password = process.env.BERRY_CLOUD_ACCEPTANCE_PASSWORD, mailKey = process.env.RESEND_API_KEY
    assert.ok(password && (resume || mailKey))
    const checks: string[] = [], requests: {path: string; method: string; status: number}[] = [], errors: string[] = []
    const refusals: {path: string; status: number; code: string; message: string}[] = []
    const observations = new Set<Promise<void>>()
    const browser = await chromium.launch({headless: true, channel: 'chromium'})
    context.defer('browser', () => browser.close())
    const profile = await browser.newContext({viewport: {width: 1365, height: 1000}}), page = await profile.newPage()
    const paymentEvents = await observePayment(page)
    page.setDefaultTimeout(30000)
    let connection: Connection | undefined, api: Api | undefined, accountId: string | undefined = resume ? String(context.input.accountId) : undefined
    let connecting: Promise<void> | undefined
    let captured = false
    page.on('pageerror', error => errors.push(error.message))
    page.on('response', response => {
      const path = new URL(response.url()).pathname
      if (path.startsWith('/api/')) requests.push({path, method: response.request().method(), status: response.status()})
      if (!response.ok() && /^\/api\/machines\/[a-f0-9-]+\//.test(path)) {
        const observation = response.json().then(value => {
          const error = value.error
          if (error && ['authority', 'state', 'capacity', 'invalid', 'absent', 'conflict'].includes(error.code)
            && typeof error.message === 'string' && error.message.length <= 512)
            refusals.push({path, status: response.status(), code: error.code, message: error.message})
        }).catch(() => {}).finally(() => observations.delete(observation))
        observations.add(observation)
      }
      const match = path.match(/^\/api\/hosted-machines\/([a-f0-9-]+)\/access$/)
      if (match && response.ok() && !api) {
        connecting = response.json().then(value => {
          assert.ok(accountId)
          connection = hostedConnection(value, {origin: apiOrigin, accountId, machineId: match[1]!})
          api = new Api(connection, fetch, 'poll', context.log)
        })
        void connecting.catch(error => errors.push(error.message))
      }
    })
    const account = async () => {
      const response = await profile.request.get(apiOrigin + '/api/account', {timeout: 15000, maxRetries: 0})
      assert.equal(response.status(), 200)
      const value = await response.json() as Account
      accountId = value.account.id
      return value
    }
    const tokens = (value: Account) => value.quotas.filter(q => q.unit === 'token')
    const charged = (value: Account) => tokens(value).reduce((sum, q) => sum + BigInt(q.charged), 0n)
    const billing = async () => {
      const response = await profile.request.get(apiOrigin + '/api/billing', {timeout: 15000, maxRetries: 0})
      assert.equal(response.status(), 200)
      const value = await response.json()
      assert.equal(value.mode, 'test', 'Refuse live payments before opening Checkout')
      return value
    }
    const until = async (observe: () => Promise<boolean>, description: string, milliseconds = 90000) => {
      const deadline = Date.now() + milliseconds
      while (!await observe()) {assert.ok(Date.now() < deadline, description); await delay(750, undefined, {signal: context.signal})}
    }
    const save = (name: string, value: unknown) => context.evidence.json(name, value)
    context.collect('public-commercial', async () => {
      await Promise.all(observations)
      await save('machine-refusals', refusals)
      await save('payment-events', paymentEvents)
      await save('payment-observation', await Promise.all(page.frames().filter(frame => URL.canParse(frame.url()) && new URL(frame.url()).hostname === 'js.stripe.com').map(async frame => ({text: (await frame.locator('body').innerText({timeout: 2000}).catch(() => '')).slice(0,10000)}))))
      await save('result', {checks, requests, errors, accountId, email, origin, apiOrigin, resumed: !!resume})
      await context.evidence.text('visible', await page.locator('body').innerText({timeout: 5000}))
      await context.evidence.save('application.png', await page.screenshot({timeout: 5000}), 'image/png')
      if (accountId && !captured) {await save('account-final', await account()); await save('billing-final', await billing())}
      if (api && !captured) {
        await save('machine-final', await api.info(context.signal))
        await context.evidence.save('history.bundle', api.export(undefined, context.signal, {bytes: 33554432, values: 200000}), 'application/json')
      }
    })
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 60000})
    if (!resume) {
    await button(page, 'Continue with Email').click(); await button(page, 'Create an account').click()
    await page.getByLabel('Name', {exact: true}).fill('Commercial acceptance')
    await page.getByLabel('Email', {exact: true}).fill(email)
    await page.getByLabel('Password', {exact: true}).fill(password)
    await button(page, 'Create account').click()
    await button(page, 'I have verified my email').waitFor()
    checks.push('public-signup')
    const receive = async (path: string) => {
      const response = await fetch('https://api.resend.com' + path, {headers: {authorization: 'Bearer ' + mailKey},
        redirect: 'error', signal: AbortSignal.any([context.signal, AbortSignal.timeout(15000)])})
      assert.equal(response.status, 200, 'Read the original requested notification; never resend it automatically')
      return response.json()
    }
    let verification: string | undefined
    await until(async () => {
      const messages = await receive('/emails?limit=100')
      const selected = messages.data?.filter((message: {to: string[]}) => message.to?.includes(email))
      assert.ok(Array.isArray(selected)); assert.ok(selected.length <= 1, 'No duplicate verification notification')
      if (!selected.length) return false
      const letter = await receive('/emails/' + selected[0].id)
      assert.equal(letter.subject, 'Verify your Berry account')
      const text = letter.text || letter.html
      const links = String(text).match(/https:\/\/[^\s<>"']+/g) ?? []
      const link = links.find(value => value.includes('/api/auth/verify-email?'))
      assert.ok(link)
      const url = new URL(link.replaceAll('&amp;', '&'))
      assert.equal(url.origin, origin); verification = url.href
      await save('mail', {id: letter.id, to: letter.to, subject: letter.subject, event: letter.last_event,
        scope: 'Real notification transport to a vendor test recipient; not human inbox delivery'})
      return true
    }, 'The original verification notification was not observable')
    const verificationPage = await profile.newPage()
    await verificationPage.goto(verification!, {waitUntil: 'domcontentloaded'}); await verificationPage.close()
    checks.push('public-verification')
    await button(page, 'I have verified my email').click()
    await page.getByLabel('Email', {exact: true}).fill(email)
    await page.getByLabel('Password', {exact: true}).fill(password)
    // Capture the account before automatic hosted entry returns access.
    const admission = page.waitForResponse(response => new URL(response.url()).pathname === '/api/account' && response.ok())
    await button(page, 'Sign in').click()
    const admitted = await admission
    const value = await admitted.json(); accountId = value.account?.id ?? value.id
    await button(page, 'Account menu').waitFor({timeout: 120000})
    const free = await account(); assert.equal(tokens(free).length, 1)
    assert.equal(tokens(free)[0]!.available, '100000'); assert.equal(charged(free), 0n)
    await save('account-free', free); checks.push('free-funded-once')
    await until(async () => {await connecting; return !!api}, 'Fresh hosted machine did not become accessible', 150000)
    await toolTurn(page, api!, context.signal, 23, save, 'free')
    await until(async () => charged(await account()) > 0n && tokens(await account()).every(q => q.reserved === '0'), 'Free usage did not settle')
    await save('account-free-used', await account()); checks.push('free-real-tool-and-settlement')
    } else {
      await signIn(page, email, password)
      assert.equal((await account()).account.id, context.input.accountId)
      await until(async () => {await connecting; return !!api}, 'Original hosted machine did not reopen', 90000)
      checks.push('original-account-continuation')
    }
    const first = await api!.info(context.signal)
    await manage(page); await billing()
    if (!resume) await page.getByText('Personal', {exact: true}).locator('..').getByRole('button', {name: 'Choose plan', exact: true}).click()
    if (!(await billing()).subscriptions.length) {
      await button(page, 'Continue payment').click(); await save('checkout-confirmation', await testCard(page, email, async () => {
        await context.evidence.save('checkout-before-submit.png', await page.screenshot({timeout: 5000}), 'image/png')
      }))
    }
    await until(async () => tokens(await account()).some(q => q.available === '1000000'), 'Original sandbox payment did not fund Personal')
    await save('billing-paid', await billing()); checks.push('actual-checkout-funded')
    const paidBefore = await account()
    await toolTurn(page, api!, context.signal, 29, save, 'paid')
    await until(async () => charged(await account()) > charged(paidBefore) && tokens(await account()).every(q => q.reserved === '0'), 'Paid usage did not settle')
    const paid = await account(); await save('account-paid-used', paid); checks.push('paid-real-tool-and-settlement')
    await manage(page)
    for (const name of ['Plus', 'Power', 'Personal']) {
      await button(page, `Switch to ${name} at renewal`).click(); await button(page, 'Confirm subscription change').click()
      await page.getByText(new RegExp(`^${name} renews `)).waitFor({timeout: 60000})
      assert.deepEqual(tokens(await account()), tokens(paid), 'A future plan selection cannot refill current tokens')
      checks.push('select-' + name.toLowerCase())
    }
    await button(page, 'Cancel subscription').click(); await button(page, 'Confirm subscription change').click()
    await button(page, 'Keep subscription').waitFor({timeout: 60000}); checks.push('cancel-renewal')
    await page.reload({waitUntil: 'domcontentloaded'}); await manage(page)
    await button(page, 'Keep subscription').waitFor(); assert.deepEqual(tokens(await account()), tokens(paid))
    checks.push('reload-retains-paid-access-and-cancellation')
    await button(page, 'Keep subscription').click(); await button(page, 'Confirm subscription change').click()
    await button(page, 'Cancel subscription').waitFor({timeout: 60000}); checks.push('undo-cancellation')
    // Leave this disposable subscription non-renewing; keep its funded period for the native continuation.
    await button(page, 'Cancel subscription').click(); await button(page, 'Confirm subscription change').click()
    await button(page, 'Keep subscription').waitFor({timeout: 60000})
    await button(page, 'Home').click()
    await page.reload({waitUntil: 'domcontentloaded'})
    await page.getByRole('textbox', {name: 'Message', exact: true}).waitFor({timeout: 60000})
    const reopened = await api!.info(context.signal)
    assert.equal(reopened.machineId, first.machineId); assert.equal(reopened.executionId, first.executionId)
    assert.ok(await page.getByText(/493/).count()); checks.push('original-home-and-answer-after-reload')
    assert.deepEqual(errors, [])
    await save('account-before-logout', await account())
    await save('billing-final', await billing()); await save('machine-final', reopened)
    await context.evidence.save('history.bundle', api!.export(undefined, context.signal, {bytes: 33554432, values: 200000}), 'application/json')
    captured = true
    await manage(page); await button(page, 'Sign out').click(); await button(page, 'Continue with Email').waitFor()
    checks.push('logout')
  },
  graders: [{id: 'commercial-cycle', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{checks: string[]; errors: string[]; resumed: boolean}>('result')
    const expected = ['public-signup', 'public-verification', 'free-funded-once', 'free-real-tool-and-settlement', 'actual-checkout-funded',
      'paid-real-tool-and-settlement', 'select-plus', 'select-power', 'select-personal', 'cancel-renewal',
      'reload-retains-paid-access-and-cancellation', 'undo-cancellation', 'original-home-and-answer-after-reload', 'logout']
    const required = result.resumed ? ['original-account-continuation', ...expected.slice(4)] : expected
    return {status: required.every(name => result.checks.includes(name)) && !result.errors.length ? 'pass' : 'fail',
      explanation: (result.resumed ? 'Explicit continuation: signup and Free evidence remain in the original failed cohort. ' : '') + 'Public shared-web, actual sandbox Checkout and real provider work on one new account. Independent supplier-cost and native-desktop evidence remain required. Test-recipient transport is not human inbox acceptance.',
      evidence: ['result']}
  }}],
})
