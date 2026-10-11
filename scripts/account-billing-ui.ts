import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {randomBytes, randomUUID} from 'node:crypto'
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {guardWorkload} from './workload.ts'

// Explicit real sandbox acceptance. No user profile, default dev instance or staging.
await guardWorkload()
assert.ok(process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_') && process.env.STRIPE_PUBLISHABLE_KEY?.startsWith('pk_test_'))
const client = resolve(process.env.BERRY_ACCOUNT_TEST_CLIENT ?? 'clients/app/dist')
assert.equal(spawnSync('npm', ['run', process.env.BERRY_ACCOUNT_TEST_CLIENT ? 'ui:build' : 'client:build'], {stdio: 'inherit', timeout: 600000}).status, 0,
  'Prepare the generated resources and, unless supplied from a qualified package, the shared application')
await readFile(join(client, 'index.html'))
// Runtime imports consume the generated UI catalog, which a fresh checkout lacks.
const {instanceUIFixture} = await import('../tests/fixtures/instance-ui.ts')
const {Host} = await import('../composition/host.ts')
const {CloudAccount} = await import('../composition/cloud-account.ts')
const {ComponentAccess} = await import('../composition/component-access.ts')
const {SecretVault} = await import('../components/secrets/vault.ts')
const {Secrets} = await import('../machine/secrets.ts')
const {readAccount} = await import('../server/account.ts')
const {isObject} = await import('../utils/object.ts')
const source = resolve(process.env.BERRY_ACCOUNT_TEST_CLOUD ?? 'cloud'), run = randomUUID(), instance = `billing-${run.slice(0, 12)}`
const directory = resolve('artifacts/subscription-lifecycle', run), port = '8794', origin = `http://127.0.0.1:${port}`
await mkdir(directory, {recursive: true, mode: 0o700})
await cp(client, join(directory, 'client'), {recursive: true, errorOnExist: true, force: false})
// Operator configuration belongs to its retained deployment. The acceptance
// child uses only its own loopback composition and the explicit sandbox keys.
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(BERRY_CLOUD_|MAIL_|RESEND_)/.test(name)))
const cloud = spawn(process.execPath, ['scripts/dev.ts', instance], {cwd: source, stdio: ['ignore', 'pipe', 'pipe'],
  env: {...environment, BERRY_CLOUD_DEV_PORT: port, BERRY_CLOUD_DEV_STRIPE: 'test', BERRY_CLOUD_DEV_EMAIL_VERIFICATION: 'manual'}})
let log = ''; cloud.stdout!.on('data', bytes => {log += bytes}); cloud.stderr!.on('data', bytes => {log += bytes})
const exited = new Promise<number | null>(resolve => cloud.once('exit', resolve))
const f = await instanceUIFixture(), vault = new SecretVault('vault', join(directory, 'vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
secrets.admit('vault', 'Isolated billing acceptance', vault)
const access = new ComponentAccess(f.machine, f.clock, 'billing-account')
const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
  stores: () => secrets.snapshot(), credentials: secrets.manage('Billing acceptance', [{name: 'BILLING_ACCOUNT', destination: 'cloud:billing-account'}])},
{id: 'billing-account', origin, secret: 'BILLING_ACCOUNT'})
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(join(directory, 'client'), 0), token = randomBytes(32).toString('hex')
const host = new Host(f.machine, {token, entry: f.entry, clientOrigin: assets.url,
  limits: {calls: 32, steps: 96, concurrency: 2, timeout: 180000}}, f.clock, [f.ui.resource, f.hosting.resource, account])
const email = `${run}@example.test`, password = `sandbox-${randomUUID()}`, completed: string[] = []
let customer: string | undefined
let failure: unknown
const stripe = async (path: string, method = 'GET', fields?: Record<string, string>) => {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {method, signal: AbortSignal.timeout(15000),
    headers: {authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, ...(fields ? {'content-type': 'application/x-www-form-urlencoded'} : {})},
    ...(fields ? {body: new URLSearchParams(fields)} : {})})
  assert.ok(response.ok, `Sandbox cleanup/observation HTTP ${response.status}`)
  return await response.json() as Record<string, any>
}
try {
  const deadline = Date.now() + 90000
  for (;;) {
    assert.ok(cloud.exitCode === null && Date.now() < deadline, 'Isolated Cloud readiness deadline')
    try {
      const ready = JSON.parse(await readFile(join(source, '.state/development', instance, 'ready.json'), 'utf8'))
      assert.equal(ready.stripe, 'test'); assert.equal(ready.emailVerification, 'manual'); break
    } catch {await delay(300)}
  }
  await account.start()
  const machine = await host.listen()
  const {journey} = await import(new URL('../clients/app/scripts/account-billing.mjs', import.meta.url).href)
  await journey({client: assets.url, machine, token, origin, directory, email, password, authentication: process.env.BERRY_ACCOUNT_TEST_3DS === '1'}, async (step: string) => {
    completed.push(step)
    if (step === 'paid') {
      const view = readAccount(await account.read(AbortSignal.timeout(10000))), sub = view.billing?.subscriptions?.[0]
      assert.ok(sub); const original = await stripe(`subscriptions/${sub.id}`)
      customer = original.customer
      assert.equal(original.livemode, false)
      assert.equal((await stripe(`customers/${customer}`)).email, email)
      assert.equal(view.quotas?.find(q => q.unit === 'token')?.available, '1000000')
    }
    await writeFile(join(directory, 'progress.json'), JSON.stringify({run, instance, completed, customer}), {mode: 0o600})
    console.log(`Billing UI: ${step}`)
  })
  assert.equal(f.requests.length, 0, 'Account management never performs model inference')
  await writeFile(join(directory, 'verified.json'), JSON.stringify({run, instance, completed, scope: 'shared Expo renderer + local machine + real sandbox Cloud; controlled model unused'}, null, 2), {mode: 0o600})
} catch (error) {
  failure = error
  throw error
} finally {
  try {
  try {
    const view = readAccount(await account.read(AbortSignal.timeout(10000)))
    for (const purchase of view.billing?.purchases ?? []) if (purchase.phase === 'open') {
      const payment = await account.send({action: 'payment', id: purchase.id}, AbortSignal.timeout(20000))
      assert.ok(isObject(payment) && typeof payment.clientSecret === 'string', 'Retain an uncertain purchase for inspection')
      const session = await stripe(`checkout/sessions/${payment.clientSecret.split('_secret_')[0]}`)
      assert.equal(session.client_reference_id, purchase.id); assert.equal(session.metadata.berry_checkout, purchase.id)
      if (session.status === 'open') await stripe(`checkout/sessions/${session.id}/expire`, 'POST', {})
    }
    // Recover cleanup identity by the original fixture purchase, never by email alone.
    if (!customer) {
      const purchases = new Set(view.billing?.purchases.map(p => p.id))
      if (purchases.size) {
        const candidates = await stripe(`customers?email=${encodeURIComponent(email)}&limit=10`)
        assert.equal(candidates.has_more, false)
        for (const candidate of candidates.data) {
          const subscriptions = await stripe(`subscriptions?customer=${candidate.id}&status=all&limit=10`)
          assert.equal(subscriptions.has_more, false)
          if (subscriptions.data.some((sub: any) => purchases.has(sub.metadata.berry_checkout))) {
            assert.equal(customer, undefined); customer = candidate.id
          }
        }
      }
    }
    if (customer) {
      assert.equal((await stripe(`customers/${customer}`)).email, email)
      await stripe(`customers/${customer}`, 'DELETE')
    }
  } finally {
    await host.close(); await account.close(); await f.close(); await assets.close()
    cloud.kill('SIGTERM'); await exited
    await writeFile(join(directory, 'cloud.log'), log, {mode: 0o600})
    console.log(`Billing UI evidence: ${directory}`)
  }
  const state = JSON.parse(await readFile(join(source, '.state/development', instance, 'state.json'), 'utf8'))
  for (const price of Object.values(state.prices ?? {}) as string[]) {
    const item = await stripe(`prices/${price}`)
    assert.equal(item.metadata.berry_development, state.id)
    await stripe(`prices/${price}`, 'POST', {active: 'false'})
    const product = await stripe(`products/${item.product}`)
    assert.equal(product.metadata.berry_development, state.id)
    await stripe(`products/${item.product}`, 'POST', {active: 'false'})
  }
  if (state.portal) {
    assert.equal((await stripe(`billing_portal/configurations/${state.portal}`)).metadata.berry_development, state.id)
    await stripe(`billing_portal/configurations/${state.portal}`, 'POST', {active: 'false'})
  }
  await writeFile(join(directory, 'cleanup.json'), JSON.stringify({customer, objects: 'owned prices/products/portal archived', database: 'retained isolated development volume'}), {mode: 0o600})
  } catch (error) {
    await writeFile(join(directory, 'cleanup-error.json'), JSON.stringify({customer, needsInspection: true,
      error: error instanceof Error ? error.name : 'unknown', originalFailureRetained: failure !== undefined}), {mode: 0o600})
    if (failure === undefined) throw error
  }
}
