import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {get} from 'node:http'
import type {DesktopSession} from '../windows/session.ts'
import {settings, options} from '../../tests/fixtures/client-navigation.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

type Observation = {phase: string; busy: boolean; machineId: string; enrollmentId: string; message: string; accountId: string | null}

export default async function run(session: DesktopSession) {
  const service = session.account, {expect} = session
  await session.connectLocal(false)
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  assert.ok(!components.packages.some(item => item.id === 'berry-cloud'), 'Account is built in')
  // Preparing the shipped Home needs a configured model even though this
  // account-only journey never sends a message. Use ordinary isolated custody,
  // with an unusable fixture value and no borrowed provider credentials.
  const custody = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  const vault = custody.stores.find(item => item.id === 'vault')!
  const router = components.selections.find(item => item.id === 'openrouter')!
  await session.api.resource('secrets', session.signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'account-evaluation', value: 'unused-controlled-account-key', uses: ['model:openrouter'], hint: 'Unused isolated account witness'})
  await session.api.resource('components', session.signal, {id: router.id, version: router.version,
    selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'account-evaluation'}}})
  // The cloud cannot list its sign-in choices on the next launch.
  service.state.unavailable = '/api/auth/providers'
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal(false)
  const noInference = async (phase: string) => {
    const usage = await session.api.resource('usage', session.signal) as {completed: number; outstanding: number; unknown: number; pending: number}
    assert.deepEqual([usage.completed, usage.outstanding, usage.unknown, usage.pending], [0, 0, 0, 0], 'Account acceptance never performs model work')
    await session.evidence.json('inference/' + phase, usage)
  }
  const read = () => session.api.resource('account', session.signal) as Promise<Observation>
  const waitForServer = async (origin: string) => {
    await expect.poll(async () => {
      try {await session.attachLocal(false); return (await session.api.resource('account', session.signal) as {origin: string}).origin}
      catch {return null} // Reopen briefly removes the host's connection receipt.
    // A guarded native restart can spend more than 30 seconds loading its
    // captured runtime. Wait for the original owner; never submit another
    // reconnect merely because the endpoint is temporarily absent.
    }, {timeout: 120000}).toBe(origin)
  }
  const before = await read(), info = await session.api.info(session.signal)
  assert.equal(before.phase, 'signed-out')
  let page = session.page
  const resize = async (size: {width: number; height: number}) => {
    // Native titlebar-area variables follow BrowserWindow. CDP viewport
    // emulation leaves that native geometry stale, so resize the real window.
    const window = await session.app.browserWindow(page)
    await window.evaluate((window, size) => window.setContentSize(size.width, size.height), size)
    await expect.poll(() => window.evaluate(window => window.getContentSize())).toEqual([size.width, size.height])
    await expect.poll(() => page.evaluate(() => ({width: innerWidth, height: innerHeight}))).toEqual(size)
    await session.evidence.json(`window-size-${size.width}-${Date.now()}`, await page.evaluate(() => ({
      width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
      titlebarWidth: document.querySelector('#window-bar > div')?.getBoundingClientRect().width,
    })))
  }
  const clientOrigin = new URL(page.url()).origin
  const hidden = async (target = page) => {
    await expect(target.getByTestId('account-gate')).toBeVisible()
    await expect(target.getByTestId('workspace-content')).toBeVisible()
    if (target === page) await expect(target.getByTestId('shell-rail')).toBeVisible()
    else await expect(target.getByTestId('shell-rail')).toHaveCount(0)
    await expect(target.getByRole('textbox', {name: 'Message', exact: true})).toHaveCount(0)
    await expect(target.getByRole('button', {name: 'Continue to Home', exact: true})).toHaveCount(0)
  }
  const protectedRequests: string[] = []
  // The account's own observation shares the machine's observation stream.
  const observe = (request: {url(): string}) => {
    const url = new URL(request.url())
    if (request.url().startsWith(session.api.url + '/') && url.pathname !== '/resources/account'
      && !(url.pathname === '/observations' && url.searchParams.get('topics') === 'resources/account')) protectedRequests.push(url.pathname + url.search)
  }
  page.on('request', observe)
  await page.reload(); await expect(page.getByTestId('account-entry')).toBeVisible(); await hidden()
  assert.deepEqual(protectedRequests, [], 'Signed-out boot must not fetch machine contents')
  await resize({width: 1280, height: 900})
  const checkAvatar = async () => {
    await settings(page); await page.getByRole('button', {name: 'Light', exact: true}).click()
    for (const position of ['left', 'top', 'right', 'bottom'] as const) {
      await page.getByRole('button', {name: `Taskbar on the ${position}`, exact: true}).click()
      // The account closes the bar, after the destinations and open work.
      await expect.poll(async () => {
        const avatar = await page.getByTestId('account-control').boundingBox(), views = await page.getByTestId('taskbar-open-views').boundingBox()
        const rail = await page.getByTestId('shell-rail').boundingBox()
        if (!avatar || !views || !rail) return false
        return position === 'left' || position === 'right'
          ? avatar.y >= views.y + views.height && avatar.y + avatar.height <= rail.y + rail.height + 1
          : avatar.x >= views.x + views.width && avatar.x + avatar.width <= rail.x + rail.width + 1
      }).toBe(true)
    }
    const avatar = page.getByRole('button', {name: 'Account menu', exact: true})
    await avatar.focus(); await page.keyboard.press('Enter')
    await expect(page.getByRole('menu', {name: 'Your account', exact: true})).toBeVisible()
    await page.keyboard.press('Escape'); await expect(avatar).toBeFocused()
  }
  await expect(page.getByTestId('account-entry')).toBeVisible()
  // Sign-in choices are an optional observation: when the cloud cannot list
  // them, no failed action is reported and email sign-in stays available.
  await expect(page.getByRole('button', {name: 'Continue with Email', exact: true})).toBeEnabled()
  await expect(page.getByRole('button', {name: 'Continue with Google', exact: true})).toHaveCount(0)
  await expect(page.getByText('The action was not confirmed', {exact: false})).toHaveCount(0)
  service.state.unavailable = ''
  await session.evidence.save('welcome.png', await page.screenshot(), 'image/png')
  await resize({width: 390, height: 760})
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth > innerWidth), {timeout: 5000}).toBe(false)
  await expect(page.getByTestId('cloud-server')).toHaveCount(0)
  const developmentSettings = page.getByRole('button', {name: 'Developer settings', exact: true})
  await developmentSettings.click()
  await expect(page.getByRole('dialog', {name: 'Developer settings', exact: true})).toBeVisible()
  await expect(page.getByRole('textbox', {name: 'Cloud server address', exact: true})).toBeVisible()
  await page.keyboard.press('Escape'); await expect(developmentSettings).toBeFocused()
  await session.evidence.save('welcome-narrow.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
  await page.getByRole('button', {name: 'Create an account', exact: true}).click()
  await page.getByRole('textbox', {name: 'Name', exact: true}).fill('Fixture person')
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill('invalid-address')
  const password = 'controlled-fixture-password'
  await page.getByLabel('Password', {exact: true}).fill(password)
  await page.getByRole('button', {name: 'Show password', exact: true}).click()
  await expect(page.getByLabel('Password', {exact: true})).toHaveAttribute('type', 'text')
  await page.getByRole('button', {name: 'Hide password', exact: true}).click()
  await expect(page.getByLabel('Password', {exact: true})).toHaveAttribute('type', 'password')
  await expect(page.getByLabel('Password', {exact: true})).toHaveAttribute('autocomplete', 'new-password')
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await expect(page.getByText('Enter a valid email address.', {exact: true})).toBeVisible()
  assert.equal(service.state.signups, 0)
  await expect(page.getByLabel('Password', {exact: true})).toHaveValue(password)
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill(' ' + service.email + ' ')
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await expect(page.getByRole('button', {name: 'I have verified my email', exact: true})).toBeVisible()
  assert.equal(service.state.signups, 1); assert.equal(service.state.enrollment, null)
  await page.getByRole('button', {name: 'I have verified my email', exact: true}).click()
  const signIn = async (secret = password) => {
    await page.getByRole('textbox', {name: 'Email', exact: true}).fill(service.email)
    await page.getByLabel('Password', {exact: true}).fill(secret)
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  }
  await signIn()
  await expect(page.getByText('Verify your email before signing in. You can resend the verification email.', {exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Resend verification email', exact: true}).click()
  await expect(page.getByRole('button', {name: 'I have verified my email', exact: true})).toBeVisible()
  assert.equal((await fetch(service.origin + '/verify?token=' + service.state.verification)).status, 200)
  await page.getByRole('button', {name: 'I have verified my email', exact: true}).click()
  assert.deepEqual(protectedRequests, [], 'Signup and verification cannot load the workspace')
  page.off('request', observe)
  const releaseMachine = Promise.withResolvers<void>(), machineRequested = Promise.withResolvers<void>()
  await page.route(session.api.url + '/machine', async route => {
    machineRequested.resolve(); await releaseMachine.promise; await route.continue().catch(() => {})
  })
  try {
    await signIn()
    await machineRequested.promise
    await expect(page.getByTestId('shell-rail')).toBeVisible()
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveCount(0)
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await page.getByRole('menuitem', {name: 'Manage account', exact: true}).click()
    const profile = page.getByRole('textbox', {name: 'Profile name', exact: true})
    await expect(profile).toBeEditable()
    await profile.fill('Unsubmitted connection witness')
    await session.evidence.save('account-during-machine-load.png', await page.screenshot(), 'image/png')
    releaseMachine.resolve()
    await expect.poll(async () => page.evaluate(async () => (await (window as any).berry.savedConnection())?.url)).toBe(session.api.url)
    await expect(profile).toHaveValue('Unsubmitted connection witness')
    await profile.fill('Fixture person')
  } finally {releaseMachine.resolve(); await page.unroute(session.api.url + '/machine')}
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retained account gate draft')
  const authCounts = {signins: service.state.signins, rotations: service.state.rotations, logouts: service.state.logouts}
  service.state.unavailable = '/api/auth/get-session'
  await session.api.resource('account', session.signal, {action: 'session'})
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained account gate draft')
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  const accountMenu = page.getByRole('menu', {name: 'Your account', exact: true})
  await expect(accountMenu.getByText('Fixture person', {exact: true})).toBeVisible()
  await expect(accountMenu.getByText('Cloud is temporarily unavailable. Reconnecting automatically.', {exact: true})).toBeVisible()
  await expect(accountMenu.getByRole('menuitem', {name: 'Sign out', exact: true})).toBeVisible()
  await session.evidence.save('account-interrupted.png', await page.screenshot(), 'image/png')
  await page.keyboard.press('Escape')
  service.state.unavailable = ''
  await expect.poll(async () => (await read()).phase, {timeout: 20000}).toBe('connected')
  assert.deepEqual({signins: service.state.signins, rotations: service.state.rotations, logouts: service.state.logouts}, authCounts)
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained account gate draft')
  await page.context().setOffline(true)
  try {
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await expect(accountMenu.getByText('Refreshing account details…', {exact: true})).toBeVisible()
    await expect(accountMenu.getByText('Fixture person', {exact: true})).toBeVisible()
    await expect(page.getByTestId('account-gate')).toHaveCount(0)
    await page.keyboard.press('Escape')
  } finally {await page.context().setOffline(false)}
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained account gate draft')
  await resize({width: 1280, height: 900})
  const header = await page.locator('#window-bar').boundingBox()
  assert.ok(header && header.height <= 56, 'The window bar stays compact without shrinking touch targets')
  const more = page.getByRole('button', {name: 'Agent menu', exact: true})
  await more.focus(); await page.keyboard.press('ArrowDown')
  const menu = page.getByRole('menu', {name: 'Agent options', exact: true})
  await expect(menu.getByRole('menuitemcheckbox', {name: 'Activity', exact: true})).toBeFocused()
  await expect(menu.getByRole('menuitemcheckbox', {name: 'Activity', exact: true})).not.toBeChecked()
  const anchor = await more.boundingBox(), bounds = await menu.boundingBox()
  assert.ok(anchor && bounds && bounds.y >= anchor.y + anchor.height && Math.abs(bounds.x - Math.max(8, anchor.x)) <= 2)
  await expect(menu.getByRole('menuitem', {name: 'New conversation', exact: true})).toHaveCount(0)
  await page.keyboard.press('End'); await expect(menu.getByRole('menuitem').last()).toBeFocused()
  await page.keyboard.press('Home'); await expect(menu.getByRole('menuitemcheckbox', {name: 'Activity', exact: true})).toBeFocused()
  await page.keyboard.press('s'); await expect(menu.getByRole('menuitem', {name: 'Show files', exact: true})).toBeFocused()
  await session.evidence.save('agent-menu.png', await page.screenshot(), 'image/png')
  await page.keyboard.press('Escape'); await expect(more).toBeFocused()
  await resize({width: 390, height: 760}); await options(page)
  const narrowMenu = await menu.boundingBox()
  assert.ok(narrowMenu && narrowMenu.x >= 0 && narrowMenu.x + narrowMenu.width <= 390 && narrowMenu.y + narrowMenu.height <= 760)
  await session.evidence.save('agent-menu-narrow.png', await page.screenshot(), 'image/png')
  await page.keyboard.press('Escape'); await resize({width: 1280, height: 900})
  await options(page)
  const opened = session.app.waitForEvent('window')
  await page.getByRole('menuitem', {name: 'Open in new window', exact: true}).click()
  const child = await opened
  await expect(child.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await checkAvatar()
  const manage = async () => {
    await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await page.getByRole('menuitem', {name: 'Manage account', exact: true}).click()
  }
  await manage()
  await expect(page.getByRole('textbox', {name: 'Profile name', exact: true})).toHaveValue('Fixture person')
  const connected = await read()
  assert.equal(connected.enrollmentId, before.enrollmentId)
  assert.equal(connected.machineId, before.machineId)
  await page.getByRole('textbox', {name: 'Profile name', exact: true}).fill('Updated person')
  await page.getByRole('button', {name: 'Save profile', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Save profile', exact: true})).toBeDisabled()
  await session.wait(async () => service.state.name, value => value === 'Updated person')
  await resize({width: 1280, height: 900})
  await session.evidence.save('connected.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await expect(page.getByRole('menu', {name: 'Your account'}).getByText('Updated person', {exact: true})).toBeVisible()
  await session.evidence.save('account-menu.png', await page.screenshot(), 'image/png')
  service.state.dropLogout = true
  await page.getByRole('menu', {name: 'Your account'}).getByRole('menuitem', {name: 'Sign out', exact: true}).click()
  await hidden(); await hidden(child)
  await expect(page.getByRole('button', {name: 'Finish signing out', exact: true})).toBeVisible()
  assert.equal((await read()).phase, 'disconnecting'); assert.equal(service.state.session, '')
  await page.getByRole('button', {name: 'Finish signing out', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Continue with Email', exact: true})).toBeVisible()
  await child.reload(); await hidden(child)
  await expect(child.getByTestId('account-entry')).toBeVisible()
  await page.reload(); await hidden()
  await page.getByRole('button', {name: 'Continue with Email', exact: true}).click(); await signIn()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained account gate draft')
  await expect(child.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await child.close(); await manage()
  await expect(page.getByRole('textbox', {name: 'Profile name', exact: true})).toHaveValue('Updated person')
  assert.equal((await read()).enrollmentId, before.enrollmentId)
  service.state.session = ''
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('button', {name: 'Sign in', exact: true})).toBeVisible()
  await hidden()
  await page.getByRole('button', {name: 'Forgot password?', exact: true}).click()
  await page.getByRole('button', {name: 'Send reset link', exact: true}).click()
  await expect(page.getByText(/a reset link will arrive by email/)).toBeVisible()
  const newPassword = 'replacement-fixture-password'
  assert.equal((await fetch(service.origin + '/reset-password', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({token: service.state.reset, newPassword})})).status, 200)
  await page.getByRole('button', {name: 'Back to sign in', exact: true}).click()
  await signIn()
  await expect(page.getByText('The email or password is incorrect. Try again or reset your password.', {exact: true})).toBeVisible()
  await signIn(newPassword)
  await manage()
  await expect(page.getByRole('textbox', {name: 'Profile name', exact: true})).toHaveValue('Updated person')
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal(); page = session.page
  assert.equal(new URL(page.url()).origin, clientOrigin, 'A retained profile reopens the same renderer storage partition')
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained account gate draft')
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await page.getByRole('menuitem', {name: 'Manage account', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Profile name', exact: true})).toHaveValue('Updated person')
  const reopened = await read()
  assert.equal(reopened.accountId, connected.accountId); assert.equal(reopened.enrollmentId, before.enrollmentId)
  assert.equal((await session.api.info(session.signal)).machineId, info.machineId)
  assert.equal((await session.api.info(session.signal)).home?.sessionId, info.home?.sessionId)
  assert.deepEqual(service.state.errors, []); assert.equal(service.state.hosted, 0)
  const observed = JSON.stringify([reopened, await session.api.resource('secrets', session.signal)])
  for (const secret of [service.state.session, service.state.key, password, newPassword]) assert.ok(!observed.includes(secret))
  // Only the external provider UI is controlled. The packaged renderer, IPC,
  // runtime loopback proof, account custody and ordinary workspace are real.
  await session.api.resource('account', session.signal, {action: 'disconnect'})
  await expect(page.getByRole('button', {name: 'Continue with Google', exact: true})).toBeEnabled()
  await expect(page.getByRole('button', {name: 'Continue with Apple', exact: true})).toHaveCount(0)
  await session.app.evaluate(({shell}) => {
    ;(globalThis as any).berrySocialOriginal = shell.openExternal
    shell.openExternal = async (url: string) => {;(globalThis as any).berrySocialOpening = url}
  })
  try {
    await page.getByRole('button', {name: 'Continue with Google', exact: true}).click()
    await expect.poll(() => session.app.evaluate(() => typeof (globalThis as any).berrySocialOpening)).toBe('string')
    const url = new URL(await session.app.evaluate(() => (globalThis as any).berrySocialOpening as string))
    assert.equal(url.origin, 'https://app.example.test'); assert.equal(url.searchParams.get('provider'), 'google')
    service.state.socialProof = {state: url.searchParams.get('state')!, challenge: url.searchParams.get('code_challenge')!}
    const returned = await new Promise<number | undefined>((resolve, reject) => {
      const request = get(`http://127.0.0.1:${url.searchParams.get('port')}/account/callback?state=${service.state.socialProof!.state}&code=${'a'.repeat(32)}`,
        {headers: {'sec-fetch-mode': 'navigate'}}, response => {response.resume(); resolve(response.statusCode)})
      request.on('error', reject)
    })
    assert.equal(returned, 200)
    await expect(page.getByRole('textbox', {name: 'Profile name', exact: true})).toHaveValue('Updated person')
    await page.getByRole('button', {name: 'Home', exact: true}).click()
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
    assert.equal((await read()).accountId, reopened.accountId); assert.equal(service.state.socialExchanges, 1)
    await session.evidence.save('social-signin.png', await page.screenshot(), 'image/png')
    await manage()
  } finally {
    await session.app.evaluate(({shell}) => {shell.openExternal = (globalThis as any).berrySocialOriginal; delete (globalThis as any).berrySocialOriginal; delete (globalThis as any).berrySocialOpening})
  }
  await page.getByRole('button', {name: 'Developer settings', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Dev Cloud', exact: true})).toBeDisabled()
  await page.getByRole('button', {name: 'Close developer settings', exact: true}).click()
  await page.getByRole('button', {name: 'Sign out', exact: true}).click()
  await hidden(); await expect(page.getByTestId('account-entry')).toBeVisible()
  await page.getByRole('button', {name: 'Developer settings', exact: true}).click()
  await page.getByRole('button', {name: 'Dev Cloud', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Cloud server address', exact: true})).toHaveValue('http://127.0.0.1:8788')
  await page.getByRole('button', {name: 'Save and reconnect', exact: true}).click()
  await waitForServer('http://127.0.0.1:8788')
  await session.attachLocal(false)
  await expect(page.getByTestId('account-entry')).toBeVisible()
  const development = await session.api.resource('account', session.signal) as {origin: string; enrollmentId: string; access: unknown}
  assert.equal(development.origin, 'http://127.0.0.1:8788'); assert.equal(development.access, null)
  assert.notEqual(development.enrollmentId, before.enrollmentId)
  await hidden()
  await session.evidence.save('dev-cloud.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Developer settings', exact: true}).click()
  await page.getByRole('textbox', {name: 'Cloud server address', exact: true}).fill(service.origin)
  await page.getByRole('button', {name: 'Save and reconnect', exact: true}).click()
  await waitForServer(service.origin)
  await session.attachLocal(false)
  await expect(page.getByTestId('account-entry')).toBeVisible()
  await page.getByRole('button', {name: 'Continue with Email', exact: true}).click(); await signIn(newPassword)
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained account gate draft')
  assert.equal((await read()).enrollmentId, before.enrollmentId)
  assert.equal((await session.api.info(session.signal)).home?.sessionId, info.home?.sessionId)
  const beforeReset = await session.api.info(session.signal), accountBeforeReset = await read()
  const setupBeforeReset = await session.api.resource('components', session.signal) as ComponentSnapshot
  const secretsBeforeReset = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  await noInference('before-reset')
  await session.evidence.save('before-reset-history.bundle', Buffer.concat(await Array.fromAsync(session.api.export(undefined, session.signal))), 'application/octet-stream')
  const otherMachine = randomUUID()
  assert.equal((await fetch(service.origin + '/api/services/account/v1/machines', {method: 'POST', headers: {
    authorization: 'Bearer ' + service.state.session, 'content-type': 'application/json'}, body: JSON.stringify({id: otherMachine})})).status, 200)
  const mutations = {signups: service.state.signups, signins: service.state.signins, logouts: service.state.logouts, rotations: service.state.rotations}
  const machines = structuredClone(service.mail.machines)
  await settings(page)
  await page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  // Restart revalidates the account and refreshes machine access separately.
  // A refused machine credential must never become a request to sign in again.
  service.state.refuseMachine = true
  await page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  await expect.poll(async () => {
    try {return (await session.api.info(session.signal)).generation}
    catch {return beforeReset.generation}
  }, {timeout: 30000}).toBeGreaterThan(beforeReset.generation)
  await expect(page.getByTestId('shell-rail')).toBeVisible({timeout: 30000})
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  const setupAfterReset = await session.api.resource('components', session.signal) as ComponentSnapshot
  assert.deepEqual(setupAfterReset.selections.map(({id, selection}) => ({id, selection})),
    setupBeforeReset.selections.map(({id, selection}) => ({id, selection})))
  const secretsAfterReset = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  assert.deepEqual(secretsAfterReset.entries, secretsBeforeReset.entries)
  assert.deepEqual(secretsAfterReset.imports, secretsBeforeReset.imports)
  await expect.poll(() => page.evaluate(() => Object.values(localStorage).some(value => value.includes('Retained account gate draft')))).toBe(false)
  await expect(page.getByTestId('account-entry')).toHaveCount(0)
  // Observe the automatic post-Reset refresh. Dispatching another refresh
  // here races the client's admitted action and bypasses its disabled button.
  const refusedMachine = await session.wait(async () => await read() as Observation & {access: unknown},
    value => value.phase === 'pending' && !value.busy)
  assert.equal(refusedMachine.phase, 'pending'); assert.ok(refusedMachine.access)
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(page.getByTestId('account-gate')).toHaveCount(0)
  service.state.refuseMachine = false
  await session.api.resource('account', session.signal, {action: 'refresh'})
  const afterReset = await read()
  assert.equal(afterReset.accountId, accountBeforeReset.accountId)
  assert.equal(afterReset.machineId, accountBeforeReset.machineId)
  assert.equal(afterReset.enrollmentId, accountBeforeReset.enrollmentId)
  assert.deepEqual({signups: service.state.signups, signins: service.state.signins, logouts: service.state.logouts, rotations: service.state.rotations}, mutations)
  assert.deepEqual(service.mail.machines, machines)
  assert.equal((await session.api.info(session.signal)).machineId, beforeReset.machineId)
  assert.notEqual((await session.api.info(session.signal)).home?.sessionId, beforeReset.home?.sessionId)
  await session.evidence.save('after-machine-reset.png', await page.screenshot(), 'image/png')
  await noInference('after-reset')
  await session.evidence.json('reopened', {phase: reopened.phase, machineId: reopened.machineId,
    enrollmentId: reopened.enrollmentId, accountId: reopened.accountId, busy: reopened.busy})
  await session.evidence.json('result', {immediateShell: true, accountDuringMachineLoad: true, navigationRetainedDuringConnection: true, builtIn: true, nativeForms: true, avatar: true, keyboard: true, signup: true,
    verification: true, signIn: true, profile: true, uncertainLogout: true, repeatLogin: true, reset: true,
    retained: true, noHostedAllocation: true, socialAuthorization: true, loginRequired: true, noProtectedFetch: true,
    independentWindow: true, deepLinkLocked: true, logoutHides: true, revokedSession: true, draftRetained: true,
    serverSelection: true, devCloudPreset: true, originIsolation: true, returnToServer: true, developerSettings: true, machineRefusalKeepsSignIn: true,
    machineResetKeepsAccount: true, machineResetKeepsSession: true, machineResetKeepsEnrollment: true,
    machineResetKeepsConnections: true, homeReadyWithoutEnvironment: true, temporaryCloudLoss: true, automaticSessionRecovery: true,
    compactHeader: true, contextualMenu: true, menuKeyboard: true, narrowMenu: true, clientTransportLoss: true, noModelInference: true, service: 'controlled-http-fixture'})
}
