import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {observePayment, testCard} from '../fixtures/commercial-journey.ts'

export default scenario({id: 'cloud-payment-frame', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 30000,
  evidenceBytes: 1048576, description: 'Controlled browser: an Express Checkout frame preceding the visible card form cannot capture the payment witness.',
  async run(context) {
    const browser = await chromium.launch({headless: true, channel: 'chromium'})
    context.defer('browser', () => browser.close())
    const page = await browser.newPage(), events = await observePayment(page)
    let confirmations = 0
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.hostname === 'api.stripe.com') {
        assert.equal(url.pathname, '/v1/payment_pages/cs_test_original/confirm')
        assert.equal(route.request().method(), 'POST'); confirmations++
        await route.fulfill({contentType: 'application/json', headers: {'access-control-allow-origin': '*'}, body: '{"status":"complete"}'})
      } else if (url.hostname === 'berry-payment.invalid') {
        await route.fulfill({contentType: 'text/html', body: '<iframe src="https://js.stripe.com/v3/express-checkout-test.html"></iframe><iframe src="https://js.stripe.com/v3/embedded-checkout-test.html" style="width:800px;height:700px"></iframe>'})
      } else {
        assert.equal(url.hostname, 'js.stripe.com')
        const express = url.pathname.includes('express-checkout')
        await route.fulfill({contentType: 'text/html', body: express ? '<p>Express Checkout</p>' : `<form>
          <input autocomplete="email"><input autocomplete="cc-number"><input autocomplete="cc-exp"><input autocomplete="cc-csc">
          <select name="billingCountry"><option value="US">United States</option></select>
          <button data-testid="hosted-payment-submit-button">Subscribe</button></form>
          <script>document.querySelector('form').addEventListener('submit',event=>{event.preventDefault();fetch('https://api.stripe.com/v1/payment_pages/cs_test_original/confirm',{method:'POST'})})</script>`})
      }
    })
    await page.goto('https://berry-payment.invalid/')
    const receipt = await testCard(page, 'acceptance@example.invalid')
    assert.equal(receipt.status, 'complete'); assert.equal(confirmations, 1)
    assert.equal(events.filter(event => {const e = event as {kind: string; testId?: string};
      return e.kind === 'click' && e.testId === 'hosted-payment-submit-button'}).length, 1)
    await context.evidence.json('result', {confirmations, receipt, events, externalRequests: 0})
  },
  graders: [{id: 'one-visible-form', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{confirmations: number; externalRequests: number}>('result')
    return {status: result.confirmations === 1 && result.externalRequests === 0 ? 'pass' : 'fail',
      explanation: 'One trusted click confirms one controlled original payment despite the preceding unrelated provider frame.', evidence: ['result']}
  }}],
})
