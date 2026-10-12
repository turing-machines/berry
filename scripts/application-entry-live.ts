import {guardWorkload} from './workload.ts'
import assert from 'node:assert/strict'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'

// Public acceptance on a pre-existing synthetic account. Delays affect this
// browser alone; no server is stopped and no conversation input is submitted.
await guardWorkload()
const [appOrigin, cloudOrigin, credentialsFile, output, ...extra] = process.argv.slice(2)
assert.ok(appOrigin && cloudOrigin && credentialsFile && output && !extra.length,
  'Usage: application-entry-live.ts <https-app-origin> <https-cloud-origin> <private-account.json> <new-output-directory>')
for (const origin of [appOrigin, cloudOrigin]) assert.equal(new URL(origin).protocol, 'https:')
const credentials = JSON.parse(await readFile(credentialsFile, 'utf8'))
assert.ok(typeof credentials.password === 'string' && credentials.email.endsWith('@example.test'), 'Use an existing synthetic account')
await mkdir(output, {mode: 0o700})
const browser = await chromium.launch({channel: 'chromium', headless: true})
const page = await browser.newPage({viewport: {width: 1180, height: 820}, colorScheme: null})
page.setDefaultTimeout(60000)
const held = Promise.withResolvers<void>(), errors: string[] = [], requests: {path: string; method: string; status: number}[] = []
const machines: {machineId: string; generation: number; home: unknown}[] = []
const observed: Promise<void>[] = []
let started = 0, shellMs = 0, accountMs = 0, machineMs = 0, passed = false
page.on('pageerror', error => errors.push(error.message))
page.on('response', response => {
  const path = new URL(response.url()).pathname
  if (!path.startsWith('/api/')) return
  requests.push({path, method: response.request().method(), status: response.status()})
  if (/^\/api\/machines\/[^/]+\/machine$/.test(path) && response.status() === 200) observed.push((async () => {
    const value = await response.json()
    machines.push({machineId: value.machineId, generation: value.generation, home: value.home})
  })())
})
await page.route(cloudOrigin + '/api/catalog', async route => {await held.promise; await route.continue().catch(() => {})})
await page.route(cloudOrigin + '/api/billing', async route => {await held.promise; await route.continue().catch(() => {})})
await page.route(cloudOrigin + '/api/application', async route => {await held.promise; await route.continue().catch(() => {})})
try {
  await page.goto(appOrigin, {waitUntil: 'networkidle', timeout: 60000})
  await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
  await page.getByLabel('Email', {exact: true}).fill(credentials.email)
  await page.getByLabel('Password', {exact: true}).fill(credentials.password)
  started = performance.now()
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await page.getByRole('button', {name: 'Account menu', exact: true}).waitFor()
  shellMs = performance.now() - started
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await page.getByRole('button', {name: 'Manage account', exact: true}).click()
  const name = page.getByRole('textbox', {name: 'Profile name', exact: true})
  await name.waitFor(); assert.ok(await name.isEditable())
  await name.fill('Unsubmitted public connection witness')
  accountMs = performance.now() - started
  // An empty account could create its first machine. This witness requires the
  // previously nominated account and therefore refuses before releasing entry.
  const hosted = await page.evaluate(async origin => {
    const sessionResponse = await fetch(origin + '/api/auth/get-session?disableRefresh=true&disableCookieCache=true', {credentials: 'include'})
    if (!sessionResponse.ok) throw Error('Synthetic account session unavailable')
    const {session} = await sessionResponse.json()
    if (!session?.id) throw Error('Synthetic account is signed out')
    const response = await fetch(origin + '/api/machines', {credentials: 'include', headers: {'x-berry-session-id': session.id}})
    if (!response.ok) throw Error('Existing machine inventory unavailable')
    return response.json()
  }, cloudOrigin)
  const entries = Array.isArray(hosted) ? hosted : hosted.items ?? hosted.machines
  assert.ok(Array.isArray(entries) && entries.some(item => item.kind === 'hosted' && item.desired === 'running'), 'The synthetic account needs its existing running machine')
  await page.screenshot({path: join(output, 'account-before-machine.png')})
  const ready = page.waitForResponse(response => /^\/api\/machines\/[^/]+\/machine$/.test(new URL(response.url()).pathname) && response.status() === 200)
  held.resolve()
  await ready
  await page.waitForFunction(() => !!sessionStorage.getItem('berry:connection'))
  assert.equal(await name.inputValue(), 'Unsubmitted public connection witness')
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await page.getByRole('textbox', {name: 'Message', exact: true}).waitFor({timeout: 90000})
  machineMs = performance.now() - started
  assert.ok(await page.getByRole('textbox', {name: 'Message', exact: true}).isEditable())
  await page.screenshot({path: join(output, 'original-home.png')})
  await page.reload({waitUntil: 'domcontentloaded'})
  await page.getByRole('textbox', {name: 'Message', exact: true}).waitFor({timeout: 90000})
  await Promise.all(observed)
  assert.ok(machines.length >= 2)
  assert.ok(machines.every(item => JSON.stringify(item) === JSON.stringify(machines[0])), 'Reload retains the original machine, generation and Home')
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await page.getByRole('button', {name: 'Sign out', exact: true}).click()
  await page.getByTestId('account-entry').waitFor()
  assert.equal(requests.some(item => item.method === 'POST' && /\/(?:agents|executions)\//.test(item.path)), false)
  assert.deepEqual(errors, [])
  assert.deepEqual(requests.filter(item => item.status >= 400), [])
  passed = true
} finally {
  held.resolve()
  await writeFile(join(output, 'report.json'), JSON.stringify({passed, shellMs, accountMs, machineMs, machines, errors, requests,
    visible: await page.locator('body').innerText().catch(() => 'Unavailable'),
    scope: 'Public synthetic account; delayed catalog, billing and entry in this browser, existing machine, no inference or saved profile edit.'}, null, 2), {mode: 0o600})
  await browser.close()
}
console.log(JSON.stringify({passed, shellMs, accountMs, machineMs}))
