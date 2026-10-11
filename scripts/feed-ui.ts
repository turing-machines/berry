import {guardWorkload} from './workload.ts'
import {mkdtemp, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {clientUXFixture} from '../tests/fixtures/client-ux.ts'
import {conversationFeedJourney} from '../tests/fixtures/conversation-feed-ui.ts'
import {workspaceChromeUI} from '../tests/fixtures/workspace-chrome-ui.ts'
import {Api} from '../clients/shared/api.ts'
import {CloudAccount} from '../composition/cloud-account.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {accountService} from '../evals/fixtures/account-service.ts'

await guardWorkload()
const directory = await mkdtemp(join(tmpdir(), 'berry-feed-ui-'))
console.log(directory)
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0)
const peer = await accountService(), vault = new SecretVault('vault', join(directory, 'vault'))
Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-feed-password', name: 'Feed evaluator'})
let account: CloudAccount
const token = randomUUID() + randomUUID(), fixture = await clientUXFixture(async machine => {
  const clock = new SystemClock(), access = new ComponentAccess(machine, clock, 'feed-account')
  const secrets = new Secrets(machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'Feed evaluation vault', vault)
  account = new CloudAccount({clock, machineId: machine.id, state: access.state, content: access.content,
    stores: () => secrets.snapshot(), credentials: secrets.manage('Feed account', [{name: 'FEED_ACCOUNT', destination: 'cloud:feed-account'}])},
    {id: 'feed-account', origin: peer.origin, secret: 'FEED_ACCOUNT'})
  await account.start()
  await account.send({action: 'signin', email: peer.email, password: peer.state.password}, AbortSignal.timeout(15000))
  return account
}, assets.url, token)
const {chromium, expect} = createRequire(resolve('clients/app/package.json'))('@playwright/test') as typeof import('../clients/app/node_modules/@playwright/test/index.js')
const browser = await chromium.launch({headless: true})
const page = await browser.newPage({viewport: {width: 1180, height: 900}, colorScheme: 'dark'})
const save = async (name: string, value: unknown) => writeFile(join(directory, name + '.json'), JSON.stringify(value, null, 2))
const errors: string[] = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.addInitScript(connection => {if (window === window.top) sessionStorage.setItem('berry:connection', JSON.stringify(connection))}, {url: fixture.url, token})
  await page.goto(assets.url)
  await workspaceChromeUI(page, expect)
  const result = await conversationFeedJourney(page, expect, new Api({url: fixture.url, token}, fetch), fixture, save)
  await page.screenshot({path: join(directory, 'feed.png')})
  await save('result', {...result, errors})
  expect(errors).toEqual([])
} catch (error) {
  await page.screenshot({path: join(directory, 'failure.png')}).catch(() => {})
  await save('failure', {error: String(error), errors,
    geometry: await page.getByTestId('conversation-history').evaluate(node => ({top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight})).catch(() => null),
    text: await page.locator('body').innerText().catch(() => 'Browser closed before evidence capture')})
  throw error
} finally {await browser.close(); await fixture.server.close(); await assets.close(); await account!.close(); vault.close(); await peer.close()}
