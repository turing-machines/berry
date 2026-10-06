import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'

// An explicit live witness: one new test identity, one operator-owned recipient,
// three requested notifications. No activation, enrollment, quota or inference.
export default scenario({id: 'cloud-auth-mail', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 240000,
  description: 'Verify real Cloud signup, explicit verification resend and password reset through delivered mail and an isolated browser. Never use an existing human account.',
  evidenceBytes: 4194304,
  async run(context) {
    const {origin, address, webhook, chromium: executablePath} = context.input
    assert.equal(origin, 'https://billing.stage.strawberry.ai', 'Select the designated public staging service explicitly')
    assert.ok(typeof address === 'string' && /^dev-(witness-|berry-)[a-z0-9]+@strawberry\.ai$/.test(address), 'Use an already reserved isolated mailbox address')
    assert.ok(typeof webhook === 'string' && /^[0-9a-f-]{36}$/.test(webhook))
    assert.equal(typeof executablePath, 'string')
    const key = process.env.RESEND_API_KEY
    if (!key) throw new Error('The explicit live witness requires its designated receiving credential')
    const requests: {operation: string; status: number; code?: string}[] = [], checks: string[] = []
    const sessions = new Set<string>(), letters: {purpose: string; event: string; email: string}[] = []
    context.collect('observations', async () => {
      await context.evidence.json('requests', requests)
      await context.evidence.json('result', {origin, address, checks, letters})
    })
    const call = async (path: string, input?: unknown, bearer?: string) => {
      const response = await fetch(origin + path, {method: input === undefined ? 'GET' : 'POST', redirect: 'manual',
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(15000)]),
        headers: {origin, 'content-type': 'application/json', ...(bearer ? {authorization: 'Bearer ' + bearer} : {})},
        ...(input === undefined ? {} : {body: JSON.stringify(input)})})
      const body = await response.json()
      requests.push({operation: path, status: response.status, ...(typeof body?.code === 'string' ? {code: body.code} : {})})
      const token = response.headers.get('set-auth-token')
      if (token) sessions.add(token)
      return {status: response.status, body, token}
    }
    context.defer('test sessions', async () => {
      for (const session of sessions) {
        const response = await fetch(origin + '/api/auth/sign-out', {method: 'POST', redirect: 'error',
          signal: AbortSignal.timeout(10000), headers: {origin, 'content-type': 'application/json', authorization: 'Bearer ' + session}, body: '{}'})
        await response.body?.cancel()
        assert.ok(response.ok || response.status === 401, 'Could not close an isolated test session')
      }
    })
    const receive = async (path: string) => {
      const response = await fetch('https://api.resend.com' + path, {redirect: 'error',
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(15000)]), headers: {authorization: 'Bearer ' + key}})
      requests.push({operation: 'receiving ' + path, status: response.status})
      // A newly listed event can precede readable payload/content at the vendor.
      // Poll observation only; never repeat signup, resend or reset requests.
      if (response.status === 404) { await response.body?.cancel(); return null }
      assert.equal(response.status, 200, 'Receiving observation failed; no mail request is retried')
      return response.json()
    }
    const eventsPath = `/webhooks/${webhook}/events`
    const initial = await receive(eventsPath + '?limit=100')
    assert.ok(Array.isArray(initial.data))
    const seen = new Set<string>(initial.data.map((item: {id: string}) => item.id))
    const delivered = async (purpose: 'verify' | 'reset') => {
      const deadline = Date.now() + 60000
      while (Date.now() < deadline) {
        const page = await receive(eventsPath + '?limit=100')
        assert.ok(Array.isArray(page.data))
        for (const item of [...page.data].reverse()) {
          if (seen.has(item.id)) continue
          if (item.type !== 'email.received') { seen.add(item.id); continue }
          const event = await receive(eventsPath + '/' + encodeURIComponent(item.id))
          if (!event) continue
          const payload = event.payload
          if (payload?.type !== 'email.received' || !Array.isArray(payload.data?.to) || !payload.data.to.includes(address)) { seen.add(item.id); continue }
          assert.ok(typeof payload.data.email_id === 'string' && /^[a-z0-9-]+$/i.test(payload.data.email_id))
          const letter = await receive('/emails/receiving/' + payload.data.email_id)
          if (!letter) continue
          seen.add(item.id)
          await context.evidence.json('delivery-' + letters.length, {event, letter})
          assert.equal(letter.subject, purpose === 'verify' ? 'Verify your Berry account' : 'Reset your Berry password')
          assert.equal(typeof letter.text, 'string')
          const links = letter.text.match(/https:\/\/[^\s]+/g) ?? []
          assert.equal(links.length, 1)
          const url = new URL(links[0])
          assert.equal(url.origin, origin)
          assert.ok(purpose === 'verify' ? url.pathname === '/api/auth/verify-email' : url.pathname.startsWith('/api/auth/reset-password/'))
          letters.push({purpose, event: item.id, email: payload.data.email_id})
          return url
        }
        await delay(1500, undefined, {signal: context.signal})
      }
      throw new Error('The requested notification did not reach the designated inbox before its deadline')
    }
    const previousTemporary = process.env.TMPDIR
    process.env.TMPDIR = context.directory
    context.defer('temporary directory', async () => { if (previousTemporary === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTemporary })
    const browser = await chromium.launch({headless: true, executablePath: executablePath as string})
    context.defer('browser', () => browser.close())
    const profile = await browser.newContext(), page = await profile.newPage()
    page.setDefaultTimeout(15000)
    const errors: string[] = []
    page.on('pageerror', () => errors.push('Browser script failed'))
    context.collect('browser', async () => {
      await context.evidence.json('page-errors', errors)
      await context.evidence.save('final-page.png', await page.screenshot(), 'image/png')
    })
    const password = randomBytes(24).toString('base64url'), replacement = randomBytes(24).toString('base64url')
    const registered = await call('/api/auth/sign-up/email', {email: address, password, name: 'Isolated notification acceptance', callbackURL: origin + '/sign-in'})
    assert.equal(registered.status, 200); assert.equal(registered.body.user.emailVerified, false); assert.equal(registered.token, null)
    const first = await delivered('verify')
    checks.push('signup-delivered-without-session')
    await page.goto(origin + '/sign-in')
    await page.locator('#email').fill(address)
    const resend = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/send-verification-email')
    await page.locator('#resend').click(); assert.equal((await resend).status(), 200)
    const verification = await delivered('verify')
    checks.push('explicit-resend-delivered')
    await page.goto(verification.href)
    await page.waitForURL(origin + '/sign-in')
    assert.equal((await profile.cookies()).some(cookie => cookie.name.includes('session_token')), false)
    await page.goto(first.href); await page.waitForURL(origin + '/sign-in')
    assert.equal((await profile.cookies()).some(cookie => cookie.name.includes('session_token')), false)
    checks.push('verification-repeat-does-not-sign-in')
    const signed = await call('/api/auth/sign-in/email', {email: address, password})
    assert.equal(signed.status, 200); assert.ok(signed.token); assert.equal(signed.body.user.emailVerified, true)
    checks.push('verified-sign-in')
    await page.locator('#email').fill(address)
    const requested = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/request-password-reset')
    await page.locator('#forgot').click(); assert.equal((await requested).status(), 200)
    const reset = await delivered('reset'), resetToken = reset.pathname.split('/').at(-1)!
    checks.push('reset-delivered')
    await page.goto(reset.href)
    await page.locator('#new-password').fill(replacement)
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/reset-password')
    await page.locator('#reset-form button').click(); assert.equal((await saved).status(), 200)
    await page.waitForURL(origin + '/sign-in')
    checks.push('browser-reset-completed')
    const expired = await call('/api/auth/get-session', undefined, signed.token)
    assert.equal(expired.body, null)
    const replay = await call('/api/auth/reset-password', {token: resetToken, newPassword: password})
    assert.ok(replay.status >= 400 && replay.status < 500)
    const old = await call('/api/auth/sign-in/email', {email: address, password})
    assert.equal(old.status, 401)
    const current = await call('/api/auth/sign-in/email', {email: address, password: replacement})
    assert.equal(current.status, 200); assert.equal(current.body.user.id, signed.body.user.id)
    checks.push('old-session-revoked', 'reset-token-single-use', 'old-password-refused', 'new-password-same-identity')
    assert.deepEqual(errors, [])
  },
  graders: [{id: 'delivered-authentication', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result'), errors = await evidence.json<string[]>('page-errors')
    const expected = ['signup-delivered-without-session', 'explicit-resend-delivered', 'verification-repeat-does-not-sign-in',
      'verified-sign-in', 'reset-delivered', 'browser-reset-completed', 'old-session-revoked', 'reset-token-single-use', 'old-password-refused', 'new-password-same-identity']
    const checks = expected.every(check => result.checks.includes(check)) && errors.length === 0 && result.letters.length === 3
    let delivered = true
    for (let index = 0; index < result.letters.length; index++) {
      const {event, letter} = await evidence.json<any>('delivery-' + index)
      delivered &&= event.payload?.data?.to?.includes(result.address) && event.payload.data.email_id === letter.id
        && letter.id === result.letters[index].email && typeof letter.text === 'string'
    }
    return {status: checks && delivered ? 'pass' : 'fail', explanation: 'Three actual notifications reached the designated inbox; browser link completion, session revocation and password replacement are observed separately. This does not certify every recipient domain or development email sinks.', evidence: ['result', 'requests', 'page-errors', 'delivery-0', 'delivery-1', 'delivery-2']}
  }}],
})
