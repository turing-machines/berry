import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium, request as playwrightRequest} from 'playwright-core'
import {Api} from '../../clients/shared/api.ts'
import {hostedConnection, type Connection} from '../../clients/shared/connection.ts'
import {scenario} from '../scenario.ts'

// The operator supplies a verified synthetic account and an already admitted
// hosted machine. No signup mail, supplier key or payment enters this witness.
export default scenario({id: 'cloud-application-live', version: '2', boundary: 'api', modelMode: 'live', timeoutMs: 300000,
  description: 'Submit one ordinary Assistant turn through the deployed shared application and retain its original hosted History, account quota and reload observations.',
  evidenceBytes: 67108864,
  async run(context) {
    const {origin, email, machineId, directoryId, accountId, proxy, submit, originalExecutionId} = context.input
    assert.equal(origin, 'https://app.stage.strawberry.ai')
    assert.ok(typeof email === 'string' && /^hosted-acceptance-[a-f0-9-]+@example\.test$/.test(email))
    assert.ok(typeof machineId === 'string' && typeof directoryId === 'string' && typeof accountId === 'string')
    assert.ok(proxy === undefined || typeof proxy === 'string' && /^socks5:\/\/127\.0\.0\.1:\d+$/.test(proxy))
    assert.equal(typeof submit, 'boolean', 'Select submission or read-only inspection explicitly')
    const password = process.env.BERRY_CLOUD_ACCEPTANCE_PASSWORD
    assert.ok(password, 'Supply only the isolated account password through the evaluation environment')
    const browser = await chromium.launch({headless: true, channel: 'chromium', ...(proxy ? {proxy: {server: proxy}} : {})})
    context.defer('browser', () => browser.close())
    const browserContext = await browser.newContext({viewport: {width: 1365, height: 900}})
    const transport = await playwrightRequest.newContext({...proxy ? {proxy: {server: proxy}} : {}})
    context.defer('machine-observer', () => transport.dispose())
    const page = await browserContext.newPage()
    page.setDefaultTimeout(15000)
    const requests: {path: string; method: string; status: number}[] = [], errors: string[] = []
    const checks: string[] = [], mutations: {path: string; body: unknown}[] = []
    let connection: Connection | undefined, api: Api | undefined, executionId: string | undefined
    let access: Promise<void> | undefined
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname.startsWith(`/api/machines/${directoryId}/`) && request.headers().authorization?.startsWith('Bearer ')) {
        if (request.method() === 'POST' && /\/(messages|executions|agents\/[^/]+\/start)$/.test(url.pathname)) {
          mutations.push({path: url.pathname, body: request.postDataJSON()})
        }
      }
    })
    page.on('response', response => {
      const path = new URL(response.url()).pathname
      if (path.startsWith('/api/')) requests.push({path, method: response.request().method(), status: response.status()})
      if (!connection && path === `/api/hosted-machines/${directoryId}/access` && response.ok()) {
        access = response.json().then(value => {connection = hostedConnection(value,
          {origin: new URL(response.url()).origin, accountId, machineId: directoryId})})
        void access.catch(() => errors.push('Original hosted connection response was invalid'))
      }
    })
    context.collect('application', async signal => {
      await context.evidence.json('result', {origin, machineId, directoryId, submit, checks, errors, mutations, requests})
      await context.evidence.text('visible', await page.locator('body').innerText({timeout: 5000}))
      await context.evidence.save('application.png', await page.screenshot({timeout: 5000}), 'image/png')
      if (api) {
        if (executionId) await context.evidence.json('calls', await api.calls(executionId, signal))
        await context.evidence.save('history.bundle', api.export(undefined, signal, {bytes: 33554432, values: 200000}), 'application/json')
      }
    })
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 60000})
    await page.getByTestId('account-entry').waitFor({timeout: 30000})
    await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
    await page.getByLabel('Email', {exact: true}).fill(email)
    await page.getByLabel('Password', {exact: true}).fill(password)
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    await page.getByTestId('shell-rail').waitFor({timeout: 120000})
    const message = page.getByRole('textbox', {name: 'Message', exact: true})
    await message.waitFor({timeout: 30000})
    assert.ok(await message.isEditable())
    await access
    assert.ok(connection, 'Observe the original application connection; never create a second hosted machine')
    // Borrow only the UI's short-lived machine transport capability in memory.
    // Playwright's request context keeps the same explicit proxy and TLS checks.
    api = new Api(connection, async (target, init) => {
      const response = await transport.fetch(String(target), {method: init?.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init?.headers)), ...(init?.body ? {data: String(init.body)} : {}),
        timeout: 15000, maxRedirects: 0, maxRetries: 0})
      requests.push({path: new URL(String(target)).pathname, method: init?.method ?? 'GET', status: response.status()})
      try {return new Response(new Uint8Array(await response.body()), {status: response.status(), headers: response.headers()})}
      finally {await response.dispose()}
    }, 'poll', context.log)
    const machine = await api.info(context.signal)
    assert.equal(machine.machineId, machineId)
    executionId = machine.executionId ?? undefined
    assert.ok(executionId, 'Home must be an actual retained execution')
    assert.ok(machine.agents.some(agent => agent.id === machine.home?.agentId && agent.available), 'The retained Home setup must be available')
    if (!submit) assert.equal(executionId, originalExecutionId, 'Inspect only the original execution; never create a substitute')
    await context.evidence.json('machine', machine)
    checks.push('ordinary-shared-signin', 'same-hosted-machine', 'editable-home')
    const account = async () => {
      // Observe the authoritative account with the browser's existing cookie.
      // Do not mutate the machine's account connection to refresh a test probe.
      const response = await browserContext.request.get(new URL('/api/account', connection!.url).href,
        {timeout: 15000, maxRedirects: 0, maxRetries: 0})
      try {
        assert.equal(response.status(), 200)
        const value = await response.json() as {account: {id: string}; quotas: {unit: string; charged: string; reserved: string; available: string}[]}
        assert.equal(value.account.id, accountId)
        return {accountId: value.account.id, quotas: value.quotas}
      } finally {await response.dispose()}
    }
    const before = await account()
    await context.evidence.json('account-before', before)
    const tokens = (value: typeof before) => value.quotas.filter(quota => quota.unit === 'token')
    const charged = (value: typeof before) => tokens(value).reduce((sum, quota) => sum + BigInt(quota.charged), 0n)
    if (submit) {
      assert.equal(charged(before), 0n, 'This synthetic account already has work; inspect it without repeating inference')
      assert.equal(tokens(before).length, 1)
      assert.equal(tokens(before)[0]!.available, '100000', 'Use the reviewed staging allowance')
      await context.evidence.json('submission-intent', {machineId, executionId,
        message: 'Use exec once to run node -p "17 * 23". Report its observed result. Do not read files, contact anyone, or perform other work.'})
      await message.fill('Use exec once to run node -p "17 * 23". Report its observed result. Do not read files, contact anyone, or perform other work.')
      await page.getByRole('button', {name: 'Send', exact: true}).click()
      checks.push('submitted-once')
      const deadline = Math.min(context.deadline - 45000, Date.now() + 120000)
      for (;;) {
        const status = await api.status(executionId, context.signal)
        if (status.waitingInput && status.outcome === null && await page.getByText(/391/).count()) break
        assert.equal(status.outcome, null, 'Inspect the original failed response; do not repeat the work')
        assert.ok(Date.now() < deadline, 'Original Assistant response was not observed; do not submit it again')
        await delay(1000, undefined, {signal: context.signal})
      }
      checks.push('observed-result')
    }
    const after = await account()
    await context.evidence.json('account-after', after)
    if (submit) {assert.ok(charged(after) > charged(before)); checks.push('account-charged')}
    else {assert.deepEqual(after, before); assert.ok(charged(after) > 0n); checks.push('unchanged-account')}
    const calls = await api.calls(executionId, context.signal)
    assert.equal(calls.more, false)
    const executed = calls.calls.filter(call => call.name === "computer.exec")
    assert.equal(executed.length, 1); assert.equal(executed[0]!.status, 'completed')
    const generated = calls.calls.filter(call => call.name === 'generate')
    assert.equal(generated.length, 2)
    let usage = 0n
    for (const call of generated) {
      assert.equal(call.status, 'completed'); assert.ok(call.usage)
      usage += BigInt(call.usage.input_tokens!) + BigInt(call.usage.output_tokens!)
    }
    assert.equal(usage, charged(after)); checks.push('original-tool-and-usage')
    await page.reload({waitUntil: 'domcontentloaded', timeout: 60000})
    await page.getByRole('textbox', {name: 'Message', exact: true}).waitFor({timeout: 45000})
    const reopened = await api.info(context.signal)
    assert.equal(reopened.machineId, machineId); assert.equal(reopened.executionId, executionId)
    assert.ok(await page.getByText(/391/).count())
    checks.push('same-home-after-reload')
    if (!submit) {assert.deepEqual(mutations, []); checks.push('no-work-resubmitted')}
    assert.deepEqual(errors, [])
  },
  graders: [{id: 'funded-application', version: '2', required: true, async assess(evidence) {
    const value = await evidence.json<{submit: boolean; checks: string[]; errors: string[]}>('result')
    return {status: ['ordinary-shared-signin', 'same-hosted-machine', 'editable-home', 'original-tool-and-usage', 'same-home-after-reload',
      ...(value.submit ? ['submitted-once', 'observed-result', 'account-charged'] : ['unchanged-account', 'no-work-resubmitted'])]
      .every(check => value.checks.includes(check)) && !value.errors.length ? 'pass' : 'fail',
      explanation: (value.submit ? 'One deployed shared-application turn.' : 'Read-only reopening of the original retained turn; no new inference and no replacement of its original trial outcome.')
        + ' Independent Cloud/provider evidence must qualify exact cost and dispatch uniqueness. This does not qualify payments, local desktop, exhaustion or general quality.',
      evidence: ['result', 'machine', 'account-before', 'account-after', 'calls', 'history.bundle', 'application.png']
        .filter(name => evidence.index.entries.some(entry => entry.name === name))}
  }}],
})
