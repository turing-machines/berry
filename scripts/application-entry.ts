import {guardWorkload} from './workload.ts'
import assert from 'node:assert/strict'
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {chromium, type Route} from 'playwright-core'

// Controlled protocol delays against the actual RN export. No live account,
// machine allocation, payment or inference is used by this witness.
await guardWorkload()
const directory = resolve(process.argv[2] ?? join(tmpdir(), 'berry-application-entry'))
await mkdir(directory, {recursive: true})
const cloud = process.argv[3] ?? 'https://account.example.test'
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0)
const browser = await chromium.launch({channel: 'chromium', headless: true})
const results: unknown[] = []
try {
  for (const fail of [false, true]) {
    const page = await browser.newPage({viewport: {width: 1180, height: 820}})
    page.setDefaultTimeout(15000)
    const accountId = randomUUID(), machineId = randomUUID(), sessionId = randomUUID()
    const catalog = Promise.withResolvers<void>(), billing = Promise.withResolvers<void>(), opening = Promise.withResolvers<void>(), machine = Promise.withResolvers<void>()
    const requests: {path: string; method: string; at: number}[] = [], errors: string[] = []
    let signedIn = true, profile = 'Entry witness', started = 0
    const ticket = () => ({contract: 'berry-hosted-connection-v1', origin: cloud, accountId, machineId,
      expiresAt: Date.now() + 240000, token: 'bha1.controlled-transport-ticket'})
    const detail = {id: machineId, accountId, kind: 'hosted', region: 'us-test', desired: 'running', revision: '1', epoch: '1', refusal: null,
      hosting: {profileRevision: null, storageMiB: 1024, resources: {memoryMiB: 512, cpuMillis: 100, cpuLimitMillis: 1000},
        observed: {phase: 'running', expiresAt: new Date(Date.now() + 120000).toISOString()}}}
    page.on('pageerror', error => errors.push(error.message))
    await page.route(cloud + '/**', async (route: Route) => {
      const request = route.request(), path = new URL(request.url()).pathname, method = request.method()
      requests.push({path, method, at: performance.now() - started})
      const send = async (body: unknown, status = 200) => {await route.fulfill({status, contentType: 'application/json',
        headers: {'access-control-allow-origin': assets.url, 'access-control-allow-credentials': 'true'}, body: JSON.stringify(body)}).catch(() => {})}
      if (path === '/api/auth/get-session') return send(signedIn ? {user: {id: accountId, email: 'entry@example.test', name: profile, emailVerified: true},
        session: {id: sessionId, expiresAt: new Date(Date.now() + 3600000).toISOString()}} : null)
      if (path === '/api/auth/providers') return send({providers: []})
      if (path === '/api/auth/sign-out') {signedIn = false; return send({success: true})}
      if (path === '/api/auth/update-user') {profile = request.postDataJSON().name; return send({success: true})}
      if (path === '/api/services/account/v1') return send({account: {id: accountId}, credits: {available: '0', reserved: '0', charged: '0'}, periods: []})
      if (path === '/api/services/account/v1/offers') {await catalog.promise; return send({offers: [], checkout: [], next: null})}
      if (path === '/api/services/account/v1/billing') {await billing.promise; return send(fail ? {error: 'controlled outage'} : {purchases: [], mode: 'test', embedded: true}, fail ? 503 : 200)}
      if (path === '/api/services/account/v1/application') {await opening.promise; return send(fail ? {error: 'controlled unavailable'} : detail, fail ? 503 : 200)}
      if (path === `/api/services/account/v1/machines/${machineId}/hosting`) return send(detail)
      if (path === `/api/services/account/v1/machines/${machineId}/access`) return send(ticket())
      const prefix = `/api/services/machines/v1/machines/${machineId}/proxy`
      if (path === prefix + '/resources/account') return send(method === 'POST' && request.postDataJSON().action === 'machine-access' ? ticket() : {
        contract: 'berry-cloud-account-v1', origin: cloud, phase: 'connected', message: 'Connected', busy: false, accountId, machineId,
        hosted: {contract: 'berry-hosted-account-v1', origin: cloud, accountId, machineId}, access: {until: Date.now() + 240000}})
      if (path === prefix + '/machine') {await machine.promise; return send({machineId, generation: 1, resettable: false, agents: [], resources: []})}
      if (path === prefix + '/instances') return send({items: [], cursor: 0, more: false})
      errors.push('Unexpected protocol request: ' + method + ' ' + path)
      return send({error: 'unexpected fixture route'}, 404)
    })
    try {
      started = performance.now()
      const projectionsStarted = Promise.all(['/api/services/account/v1/offers', '/api/services/account/v1/billing'].map(path => page.waitForRequest(request => new URL(request.url()).pathname === path)))
      await page.goto(assets.url)
      await projectionsStarted
      await page.getByRole('button', {name: 'Account menu', exact: true}).waitFor()
      const shellMs = performance.now() - started
      assert.ok(requests.some(item => item.path === '/api/services/account/v1/offers') && requests.some(item => item.path === '/api/services/account/v1/billing'))
      assert.equal(await page.getByRole('textbox', {name: 'Message', exact: true}).count(), 0)
      await page.getByRole('button', {name: 'Account menu', exact: true}).click()
      await page.getByRole('button', {name: 'Manage account', exact: true}).click()
      const name = page.getByRole('textbox', {name: 'Profile name', exact: true})
      await name.waitFor(); assert.equal(await name.isEditable(), true)
      await name.fill('Unsubmitted account edit')
      assert.equal(await page.getByRole('button', {name: 'Save profile', exact: true}).isEnabled(), true)
      const accountMs = performance.now() - started
      // Holding these responses is the negative control: the predecessor never
      // exposes the account menu until both are released.
      await page.screenshot({path: join(directory, fail ? 'failure-before.png' : 'delayed-account.png')})
      const machineRequested = fail ? undefined : page.waitForRequest(request => new URL(request.url()).pathname === `/api/services/machines/v1/machines/${machineId}/proxy/machine`)
      catalog.resolve(); billing.resolve(); opening.resolve()
      if (fail) {
        await page.getByText('Some plan or billing details could not be refreshed. Your account is still open.', {exact: true}).waitFor()
      } else {
        await machineRequested
        assert.equal(await name.inputValue(), 'Unsubmitted account edit')
        machine.resolve()
        await page.waitForFunction(() => !!sessionStorage.getItem('berry:connection'))
      }
      assert.equal(await name.inputValue(), 'Unsubmitted account edit', 'Machine readiness must not remount the account form')
      await page.getByRole('button', {name: 'Account menu', exact: true}).click()
      await page.getByRole('button', {name: 'Settings', exact: true}).click()
      await page.getByRole('button', {name: 'Dark', exact: true}).click()
      await page.getByRole('button', {name: 'Home', exact: true}).click()
      if (fail) await page.getByRole('button', {name: 'Reconnect workspace', exact: true}).waitFor()
      else await page.getByText('Your Home agent is unavailable', {exact: true}).waitFor()
      await page.getByRole('button', {name: 'Account menu', exact: true}).click()
      await page.getByRole('button', {name: 'Sign out', exact: true}).click()
      await page.getByTestId('account-entry').waitFor()
      assert.equal(await page.getByRole('textbox', {name: 'Profile name', exact: true}).count(), 0)
      assert.equal(requests.filter(item => item.path === '/api/services/account/v1/application').length, 1, 'Recovery must not create another destination')
      assert.equal(requests.some(item => item.method === 'POST' && item.path.includes('/agents/')), false)
      assert.deepEqual(errors, [])
      results.push({case: fail ? 'unavailable-machine-and-billing' : 'delayed-machine-and-details', shellMs, accountMs, requests})
    } catch (error) {
      await writeFile(join(directory, 'case-failure.json'), JSON.stringify({fail, error: String(error), errors, requests, text: await page.locator('body').innerText()}, null, 2))
      await page.screenshot({path: join(directory, 'case-failure.png')}); throw error
    } finally {catalog.resolve(); billing.resolve(); opening.resolve(); machine.resolve(); await page.close()}
  }
  await writeFile(join(directory, 'report.json'), JSON.stringify({status: 'passed', scope: 'Actual shared web export with controlled protocol responses; no live machine/provider acceptance.', results}, null, 2))
  console.log(JSON.stringify({status: 'passed', directory, cases: results.length}))
} catch (error) {
  await writeFile(join(directory, 'failure.json'), JSON.stringify({error: String(error), results}, null, 2))
  throw error
} finally {await browser.close(); await assets.close()}
