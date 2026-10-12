import {mkdir, writeFile, readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {randomUUID, createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {destinationURL} from '../clients/shared/destination.ts'
import {guardWorkload} from './workload.ts'

// Interactive demonstration uses an isolated profile and a controlled host.
// --check qualifies the fixture without opening or changing the user's desktop.
const check = process.argv.includes('--check')
if (check) await guardWorkload()
else if (process.platform !== 'win32') throw new Error('Launch the interactive demonstration with native Windows Node')
const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer(); server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing port'); server.close(() => resolve(address.port))})
})
const existingPort = process.argv.find(arg => arg.startsWith('--debug-port='))?.slice(13)
if (existingPort && (!/^\d+$/.test(existingPort) || +existingPort < 1 || +existingPort > 65535)) throw new Error('Invalid demonstration debugging port')
const existingPages = existingPort ? await (await fetch(`http://127.0.0.1:${existingPort}/json/list`, {signal: AbortSignal.timeout(10000)})).json() as {type: string; url: string}[] : []
const existingURL = existingPages.find(page => page.type === 'page' && page.url.startsWith('http:'))?.url
if (existingPort && !existingURL) throw new Error('Expected an existing demonstration client page')
const clientPort = check ? 0 : existingURL ? Number(new URL(existingURL).port) : await freePort()
const clientOrigin = check ? undefined : `http://127.0.0.1:${clientPort}`
const source = resolve(process.argv.find(arg => arg.startsWith('--source='))?.slice(9) ?? '.')
const load = (path: string) => import(pathToFileURL(join(source, path)).href)
const {feedDemo} = await load('evals/fixtures/feed-demo.ts') as typeof import('../evals/fixtures/feed-demo.ts')
const {CloudAccount} = await load('composition/cloud-account.ts') as typeof import('../composition/cloud-account.ts')
const {ComponentAccess} = await load('composition/component-access.ts') as typeof import('../composition/component-access.ts')
const {SecretVault} = await load('components/secrets/vault.ts') as typeof import('../components/secrets/vault.ts')
const {Secrets} = await load('machine/secrets.ts') as typeof import('../machine/secrets.ts')
const {accountService} = await load('evals/fixtures/account-service.ts') as typeof import('../evals/fixtures/account-service.ts')
const {SystemClock} = await load('adapters/clock/system.ts') as typeof import('../adapters/clock/system.ts')
const directory = resolve(process.argv.find(arg => arg.startsWith('--output='))?.slice(9)
  ?? join(process.env.LOCALAPPDATA ?? '/tmp', 'BerryDemos', 'feed-' + Date.now()))
const installation = resolve(process.argv.find(arg => arg.startsWith('--installation='))?.slice(15) ?? 'C:/Berry')
await mkdir(directory, {recursive: true})
const peer = await accountService(), vault = new SecretVault('vault', join(directory, 'vault'))
Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-demo-password', name: 'UI Showcase'})
const token = randomUUID() + randomUUID()
let account!: import('../composition/cloud-account.ts').CloudAccount
const fixture = await feedDemo({token, ...(clientOrigin === undefined ? {} : {clientOrigin}), resource: async machine => {
  // Feed dates are synthetic; account leases are compared with the browser's
  // real wall clock and must use that same time domain.
  const clock = new SystemClock()
  const access = new ComponentAccess(machine, clock, 'demo-account'), secrets = new Secrets(machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'Isolated demonstration vault', vault)
  account = new CloudAccount({clock, machineId: machine.id, state: access.state, content: access.content,
    stores: () => secrets.snapshot(), credentials: secrets.manage('Demo account', [{name: 'DEMO_ACCOUNT', destination: 'cloud:demo-account'}])},
    {id: 'demo-account', origin: peer.origin, secret: 'DEMO_ACCOUNT'})
  await account.start()
  await account.send({action: 'signin', email: peer.email, password: peer.state.password}, AbortSignal.timeout(15000))
  return account
}})
const receipt = {at: new Date().toISOString(), directory, machineId: fixture.machine.id, generation: fixture.machine.generation,
  instanceId: fixture.id, catalogComponents: fixture.components, modelRequests: fixture.requests(), externalModelRequests: 0,
  publications: (await fixture.ui.surfaces.list()).length}
await writeFile(join(directory, 'fixture.json'), JSON.stringify(receipt, null, 2))
if (check) {
  console.log(JSON.stringify(receipt))
  await fixture.close(); await account.close(); vault.close(); await peer.close()
} else {
  const run = promisify(execFile)
  // Resolve automation dependencies before creating a user-visible window.
  const {chromium, expect} = createRequire(resolve('clients/app/package.json'))('@playwright/test') as typeof import('../clients/app/node_modules/@playwright/test/index.js')
  const port = existingPort ? Number(existingPort) : await freePort(), profile = join(directory, 'profile')
  const launcher = resolve('scripts/desktop-launch.ps1')
  // A cold destination does not start an unrelated local backend on port 17890.
  const target = destinationURL({kind: 'instance', machineId: fixture.machine.id, generation: fixture.machine.generation, id: fixture.id})
  const launch = existingPort ? {reused: true, pid: Number(process.argv.find(arg => arg.startsWith('--desktop-pid='))?.slice(14))}
    : JSON.parse((await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, '-Installation', installation,
      '-Arguments', `--user-data-dir="${profile}" --client-port=${clientPort} --remote-debugging-port=${port} "${target}"`])).stdout.trim())
  let endpoint: string | undefined
  for (let n = 0; n < 120; n++) {
    try {endpoint = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as {webSocketDebuggerUrl: string}).webSocketDebuggerUrl; break} catch {await delay(500)}
  }
  if (!endpoint) throw new Error('Demonstration desktop did not expose its debugging endpoint')
  const browser = await chromium.connectOverCDP(endpoint)
  const context = browser.contexts()[0]!
  let page = context.pages().find(page => page.url().startsWith('http:'))
  for (let n = 0; !page && n < 120; n++) {
    await delay(500)
    page = context.pages().find(page => page.url().startsWith('http:'))
  }
  if (!page) throw new Error('Demonstration desktop did not open its client document')
  // Desktop startup owns the initial navigation. Reloading while loadURL is
  // unresolved would abort its startup and open the native error dialog.
  await page.waitForLoadState('load', {timeout: 60000})
  await page.waitForFunction(() => !!(window as unknown as {berry?: unknown}).berry)
  await page.evaluate(async input => {
    const berry = (window as unknown as {berry: {saveConnection(connection: unknown, identity: unknown): Promise<void>}}).berry
    await berry.saveConnection(input.connection, input.identity)
  }, {connection: {url: fixture.url, token, sameHost: true}, identity: {machineId: fixture.machine.id, generation: fixture.machine.generation}})
  await page.reload({waitUntil: 'domcontentloaded', timeout: 60000})
  if (!await page.getByRole('textbox', {name: 'Message', exact: true}).isVisible()) {
    await expect.poll(async () => await page.getByRole('textbox', {name: 'Message', exact: true}).isVisible()
      || await page.getByRole('button', {name: 'Home', exact: true}).isVisible(), {timeout: 60000}).toBe(true)
    if (!await page.getByRole('textbox', {name: 'Message', exact: true}).isVisible())
      await page.getByRole('button', {name: 'Home', exact: true}).click()
  }
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeVisible({timeout: 60000})
  const feed = page.getByTestId('conversation-history')
  await expect(feed).toBeVisible()
  for (let n = 0; n < 4; n++) {await feed.hover(); await page.mouse.wheel(0, -100000); await delay(500)}
  await delay(500)
  await page.screenshot({path: join(directory, 'showcase.png')})
  await page.bringToFront()
  const artifact = 'sha256:' + createHash('sha256').update(await readFile(join(installation, '.berry-desktop-files.json'))).digest('hex')
  await writeFile(join(directory, 'ready.json'), JSON.stringify({...receipt, artifact, installation, profile, launch, debugPort: port,
    title: await page.title(), windowURL: page.url(), leftOpen: true}, null, 2))
  console.log(JSON.stringify({ready: join(directory, 'ready.json'), artifact, pid: launch.pid}))
  // Keep the local host and account alive for the user's interactive session.
  // The desktop is deliberately not closed by the launcher or a test finalizer.
  await new Promise<void>(resolve => page.once('close', () => resolve()))
  await fixture.close(); await account.close(); vault.close(); await peer.close()
}
