import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {signIn} from '../fixtures/commercial-journey.ts'

export default scenario({id: 'cloud-hosted-entry-live', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 180000,
  evidenceBytes: 8388608, description: 'Observe first hosted account entry on the retained test account without payments, inference or manual reconnect.',
  async run(context) {
    const {email, accountId} = context.input, password = process.env.BERRY_CLOUD_ACCEPTANCE_PASSWORD
    assert.ok(typeof email === 'string' && /^delivered\+berry-commercial-[a-f0-9-]+@resend\.dev$/.test(email)); assert.ok(password)
    const browser = await chromium.launch({headless: true, channel: 'chromium'}); context.defer('browser', () => browser.close())
    const profile = await browser.newContext(), page = await profile.newPage()
    const events: unknown[] = [], pending = new Set<Promise<void>>()
    page.on('response', response => {
      const path = new URL(response.url()).pathname
      if (!/^\/api\/machines\/[a-f0-9-]+\//.test(path)) return
      let action: string | undefined
      try {const value = JSON.parse(response.request().postData() ?? '{}').action; if (typeof value === 'string' && /^[a-z-]{1,32}$/.test(value)) action = value} catch {}
      const item: Record<string, unknown> = {at: Date.now(), path, status: response.status(), method: response.request().method(), action}
      events.push(item)
      if (!response.ok()) {
        const observation = response.json().then(value => {
          if (value.error && ['authority', 'state', 'capacity', 'invalid', 'absent', 'conflict'].includes(value.error.code)
            && typeof value.error.message === 'string' && value.error.message.length <= 512) item.refusal = value.error
        }).catch(() => {}).finally(() => pending.delete(observation))
        pending.add(observation)
      }
    })
    context.collect('entry', async () => {
      await Promise.all(pending); await context.evidence.json('requests', events)
      await context.evidence.text('visible', await page.locator('body').innerText())
      await context.evidence.save('application.png', await page.screenshot(), 'image/png')
    })
    await page.goto('https://app.stage.strawberry.ai', {waitUntil: 'domcontentloaded'})
    await signIn(page, email, password)
    const account = await profile.request.get('https://billing.stage.strawberry.ai/api/account')
    assert.equal(account.status(), 200); assert.equal((await account.json()).account.id, accountId)
    const message = page.getByRole('textbox', {name: 'Message', exact: true})
    await message.waitFor({timeout: 90000}); assert.ok(await message.isEditable())
    await context.evidence.json('result', {ready: true, manualReconnect: false, inference: false})
  },
  graders: [{id: 'original-account-ready', version: '1', required: true, async assess(evidence) {
    return {status: (await evidence.json<{ready: boolean}>('result')).ready ? 'pass' : 'fail',
      explanation: 'Public hosted entry with no new account, purchase, model call or manual reconnect.', evidence: ['result', 'requests']}
  }}],
})
