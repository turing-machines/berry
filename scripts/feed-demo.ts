import {mkdir, writeFile, readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {randomUUID, createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {feedDemo} from '../evals/fixtures/feed-demo.ts'
import {CloudAccount} from '../composition/cloud-account.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {accountService} from '../evals/fixtures/account-service.ts'
import {guardWorkload} from './workload.ts'

// Interactive demonstration uses an isolated profile and a controlled host.
// --check qualifies the fixture without opening or changing the user's desktop.
const check = process.argv.includes('--check')
if (check) await guardWorkload()
else if (process.platform !== 'win32') throw new Error('Launch the interactive demonstration with native Windows Node')
const directory = resolve(process.argv.find(arg => arg.startsWith('--output='))?.slice(9)
  ?? join(process.env.LOCALAPPDATA ?? '/tmp', 'BerryDemos', 'feed-' + Date.now()))
await mkdir(directory, {recursive: true})
const peer = await accountService(), vault = new SecretVault('vault', join(directory, 'vault'))
Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-demo-password', name: 'UI Showcase'})
const token = randomUUID() + randomUUID()
let account!: CloudAccount
const fixture = await feedDemo({token, resource: async (machine, clock) => {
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
  const freePort = () => new Promise<number>((resolve, reject) => {
    const server = createServer(); server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing port'); server.close(() => resolve(address.port))})
  })
  const port = await freePort(), profile = join(directory, 'profile')
  const launcher = resolve('scripts/desktop-launch.ps1')
  const {stdout} = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, '-Installation', 'C:\\Berry',
    '-Arguments', `--user-data-dir="${profile}" --client-port=0 --remote-debugging-port=${port}`])
  const launch = JSON.parse(stdout.trim())
  const {chromium, expect} = createRequire(resolve('clients/app/package.json'))('@playwright/test') as typeof import('../clients/app/node_modules/@playwright/test/index.js')
  let endpoint: string | undefined
  for (let n = 0; n < 120; n++) {
    try {endpoint = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as {webSocketDebuggerUrl: string}).webSocketDebuggerUrl; break} catch {await delay(500)}
  }
  if (!endpoint) throw new Error('Demonstration desktop did not expose its debugging endpoint')
  const browser = await chromium.connectOverCDP(endpoint)
  const context = browser.contexts()[0]!
  const page = context.pages()[0] ?? await context.waitForEvent('page', {timeout: 60000})
  await page.waitForURL(url => url.protocol === 'http:', {timeout: 60000})
  await page.waitForFunction(() => !!(window as unknown as {berry?: unknown}).berry)
  await page.evaluate(async input => {
    const berry = (window as unknown as {berry: {saveConnection(connection: unknown, identity: unknown): Promise<void>}}).berry
    await berry.saveConnection(input.connection, input.identity)
  }, {connection: {url: fixture.url, token, sameHost: true}, identity: {machineId: fixture.machine.id, generation: fixture.machine.generation}})
  await page.reload()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeVisible({timeout: 60000})
  const feed = page.getByTestId('conversation-history')
  await expect(feed).toBeVisible()
  for (let n = 0; n < 4; n++) {await feed.hover(); await page.mouse.wheel(0, -100000); await delay(500)}
  await delay(500)
  await page.screenshot({path: join(directory, 'showcase.png')})
  await page.bringToFront()
  const artifact = 'sha256:' + createHash('sha256').update(await readFile('C:/Berry/.berry-desktop-files.json')).digest('hex')
  await writeFile(join(directory, 'ready.json'), JSON.stringify({...receipt, artifact, profile, launch, debugPort: port,
    title: await page.title(), windowURL: page.url(), leftOpen: true}, null, 2))
  console.log(JSON.stringify({ready: join(directory, 'ready.json'), artifact, pid: launch.pid}))
  // Keep the local host and account alive for the user's interactive session.
  // The desktop is deliberately not closed by the launcher or a test finalizer.
  await new Promise<void>(resolve => page.once('close', () => resolve()))
  await fixture.close(); await account.close(); vault.close(); await peer.close()
}
