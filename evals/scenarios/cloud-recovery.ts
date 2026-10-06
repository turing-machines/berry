import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'

export default scenario({id: 'cloud-recovery', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 60000,
  description: 'Read-only acceptance of the deployed Cloud recovery page for missing and invalid reset links, with exact reviewed asset identity.', evidenceBytes: 2097152,
  async run(context) {
    const {origin, chromium: executablePath, scriptSha256} = context.input
    assert.equal(origin, 'https://billing.stage.strawberry.ai')
    assert.equal(typeof executablePath, 'string'); assert.equal(typeof scriptSha256, 'string')
    const response = await fetch(origin + '/account-assets/app.js', {signal: context.signal})
    assert.equal(response.status, 200)
    const observed = createHash('sha256').update(await response.text()).digest('hex')
    assert.equal(observed, scriptSha256)
    process.env.TMPDIR = context.directory
    const browser = await chromium.launch({headless: true, executablePath: executablePath as string})
    context.defer('browser', () => browser.close())
    const page = await browser.newPage(), observations: unknown[] = [], methods: string[] = []
    page.setDefaultTimeout(10000)
    page.on('request', request => methods.push(request.method()))
    const paths = ['/reset-password', '/reset-password?error=INVALID_TOKEN',
      '/api/auth/reset-password/isolated-invalid-token?callbackURL=' + encodeURIComponent(origin + '/reset-password')]
    for (const path of paths) {
      await page.goto(origin + path)
      await page.locator('#auth').waitFor({state: 'visible'})
      const observation = {path, resetVisible: await page.locator('#reset').isVisible(),
        feedback: await page.locator('#feedback').innerText(), requestEnabled: await page.locator('#forgot').isEnabled()}
      observations.push(observation)
      assert.equal(observation.resetVisible, false); assert.equal(observation.requestEnabled, true)
      assert.match(observation.feedback, /password reset link is missing, expired or already used/)
    }
    assert.ok(methods.every(method => method === 'GET'))
    await context.evidence.json('observations', {observations, methods, observed, expected: scriptSha256})
    await context.evidence.save('recovery.png', await page.screenshot(), 'image/png')
  },
  graders: [{id: 'read-only-recovery', version: '1', required: true, async assess(evidence) {
    const value = await evidence.json<any>('observations')
    const valid = value.observed === value.expected && value.observations.length === 3
      && value.observations.every((item: any) => !item.resetVisible && item.requestEnabled && item.feedback.includes('request a new link'))
      && value.methods.every((method: string) => method === 'GET')
    return {status: valid ? 'pass' : 'fail', explanation: 'The exact deployed asset exposes recovery for missing, rejected and invalid reset links without submitting email or credentials.', evidence: ['observations', 'recovery.png']}
  }}],
})
