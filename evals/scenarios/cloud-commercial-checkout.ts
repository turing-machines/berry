import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {button, manage, observePayment, signIn, testCard} from '../fixtures/commercial-journey.ts'

export default scenario({id: 'cloud-commercial-checkout', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 240000,
  evidenceBytes: 16777216, description: 'Observe or complete one retained sandbox purchase without creating a second checkout or submitting inference.',
  async run(context) {
    const {email, accountId, purchaseId, submit} = context.input
    assert.ok(typeof email === 'string' && /^delivered\+berry-commercial-[a-f0-9-]+@resend\.dev$/.test(email))
    assert.ok(typeof accountId === 'string' && typeof purchaseId === 'string' && typeof submit === 'boolean')
    const password = process.env.BERRY_CLOUD_ACCEPTANCE_PASSWORD; assert.ok(password)
    const browser = await chromium.launch({headless: true, channel: 'chromium'})
    context.defer('browser', () => browser.close())
    const profile = await browser.newContext({viewport: {width: 1365, height: 1000}}), page = await profile.newPage()
    const paymentEvents = await observePayment(page)
    const errors: string[] = [], events: unknown[] = []
    const origin = (url: string) => URL.canParse(url) ? new URL(url).origin : 'unavailable'
    page.on('pageerror', error => errors.push(error.message))
    page.on('framedetached', frame => events.push({event: 'detached', origin: origin(frame.url()), at: Date.now()}))
    page.on('response', response => {
      const url = new URL(response.url())
      if (url.pathname.startsWith('/api/') || url.hostname === 'api.stripe.com') events.push({method: response.request().method(), path: url.pathname, status: response.status(), at: Date.now()})
    })
    const read = async (path: string) => {
      const response = await profile.request.get('https://billing.stage.strawberry.ai/api/' + path)
      assert.equal(response.status(), 200); return response.json()
    }
    const capture = async (name: string) => {
      await context.evidence.json(name, {account: await read('account'), billing: await read('billing'), errors, events, paymentEvents,
        frames: await Promise.all(page.frames().map(async frame => ({origin: origin(frame.url()),
          text: /(?:app.stage.strawberry.ai|js.stripe.com|checkout.stripe.com)$/.test(origin(frame.url())) ? (await frame.locator('body').innerText().catch(() => '')).slice(0,12000) : '',
          buttons: await frame.locator('button').evaluateAll(nodes => nodes.map(node => ({text: node.textContent, type: node.getAttribute('type'), id: node.id, testid: node.dataset.testid}))).catch(() => [])})))})
      await context.evidence.save(name + '.png', await page.screenshot(), 'image/png')
    }
    context.collect('retained-checkout', () => capture('final'))
    await page.goto('https://app.stage.strawberry.ai', {waitUntil: 'domcontentloaded'})
    await signIn(page, email, password)
    assert.equal((await read('account')).account.id, accountId)
    await manage(page)
    const initial = await read('billing'); assert.equal(initial.mode, 'test')
    assert.equal(initial.purchases.filter((p: {id: string}) => p.id === purchaseId).length, 1)
    assert.equal(initial.subscriptions.length, 0)
    await button(page, 'Continue payment').click()
    await page.frameLocator('iframe[title="Secure payment"]').locator('iframe').first().waitFor({timeout: 60000})
    await delay(10000, undefined, {signal: context.signal})
    await capture('opened')
    if (submit) {
      await testCard(page, email, () => capture('filled-before-original-submit'))
      await delay(60000, undefined, {signal: context.signal})
    }
  },
  graders: [{id: 'retained-purchase', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{billing: {mode: string}; errors: string[]}>('final')
    return {status: result.billing.mode === 'test' && !result.errors.length ? 'pass' : 'fail',
      explanation: 'Original purchase observation only; funding and full commercial lifecycle are graded independently.', evidence: ['opened', 'final']}
  }}],
})
