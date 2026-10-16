import assert from 'node:assert/strict'
import {dirname, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import {Api} from '../../clients/shared/api.ts'
import {builderWorkbenchServer} from '../../tests/fixtures/builder-workbench-server.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

// A turn whose message names a gate answers once the journey opens it, so the
// person can look elsewhere while it runs.
const gates = new Map([['Answer once the first gate opens.', Promise.withResolvers<void>()], ['Answer once the second gate opens.', Promise.withResolvers<void>()]])

export default async function run(session: DesktopSession) {
  assert.equal(process.platform, 'win32')
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const runtime = new packaged.JavaScript()
  const f = await builderWorkbenchServer(new URL(session.page.url()).origin, runtime, {conversation: text => {
    const gate = gates.get(text)
    return gate ? gate.promise.then(() => ({answer: `Answered: ${text}`})) : {answer: 'Noted.'}
  }})
  const errors: string[] = []
  session.page.on('pageerror', error => errors.push(error.message))
  const shot = async (name: string) => session.evidence.save(name, await session.page.screenshot(), 'image/png')
  try {
    await session.connectRemote(f.connection)
    const {page, expect} = session
    await page.setViewportSize({width: 1280, height: 860})
    const api = new Api(f.connection, fetch)
    const taskbar = page.getByTestId('taskbar'), composer = page.getByRole('textbox', {name: 'Message', exact: true})
    const home = taskbar.getByRole('button', {name: 'Home', exact: true}), other = taskbar.getByRole('button', {name: 'Switch to Agent Builder', exact: true})
    const dot = (entry: typeof home) => entry.getByTestId('attention')
    const turn = (id: string) => session.wait(() => api.instances(session.signal), items => items.some(item => item.id === id && item.status === 'running'))
    const instances = await api.instances(session.signal), homeId = (await api.info(session.signal)).home!.instanceId!
    assert.ok(instances.some(item => item.id === homeId))
    await expect(composer).toBeEditable()

    // A second conversation of the same agent, opened as its own taskbar entry.
    await allAgents(page)
    await page.getByRole('button', {name: 'Manage Agent Builder', exact: true}).click()
    await page.getByRole('button', {name: 'New conversation with Agent Builder', exact: true}).click()
    const opened = await session.wait(() => api.instances(session.signal), items => items.length === instances.length + 1)
    const otherId = opened.find(item => !instances.some(known => known.id === item.id))!.id
    await expect(other).toHaveAttribute('aria-current', 'page')
    await expect(composer).toBeEditable()

    // The other conversation works while the person looks at Home: nothing yet.
    await composer.fill('Answer once the first gate opens.'); await composer.press('Enter')
    await turn(otherId)
    await home.click()
    await expect(home).toHaveAttribute('aria-current', 'page')
    await expect(dot(other)).toHaveCount(0)
    await expect(dot(home)).toHaveCount(0)
    await shot('running.png')

    // It finishes unseen: its button says so; Home, in view, never does.
    gates.get('Answer once the first gate opens.')!.resolve()
    await expect(dot(other)).toBeVisible({timeout: 30000})
    await expect(other).toHaveAccessibleDescription('Finished')
    await expect(dot(home)).toHaveCount(0)
    const finished = await other.boundingBox(), mark = await dot(other).boundingBox()
    assert.ok(finished && mark && mark.width <= 10 && mark.height <= 10 && mark.x >= finished.x && mark.x + mark.width <= finished.x + finished.width,
      'A compact dot inside its own button')
    await shot('attention.png')
    await page.setViewportSize({width: 390, height: 760})
    await expect(dot(other)).toBeVisible()
    await shot('attention-narrow.png')
    await page.setViewportSize({width: 1280, height: 860})

    // What was seen survives a reload, which opens Home: the unseen answer still asks.
    await page.reload()
    await expect(home).toHaveAttribute('aria-current', 'page')
    await expect(dot(other)).toBeVisible()

    // Looking at it clears it, and it stays clear once the person looks away, across a reload too.
    await other.click()
    await expect(page.getByText('Answered: Answer once the first gate opens.', {exact: true})).toBeVisible()
    await expect(dot(other)).toHaveCount(0)
    await home.click()
    await expect(home).toHaveAttribute('aria-current', 'page')
    await expect(dot(other)).toHaveCount(0)
    await page.reload()
    await expect(home).toHaveAttribute('aria-current', 'page')
    await expect(taskbar.getByTestId('attention')).toHaveCount(0)

    // Home is an open agent too: it finishes while the other is in view.
    await composer.fill('Answer once the second gate opens.'); await composer.press('Enter')
    await turn(homeId)
    await other.click()
    await expect(other).toHaveAttribute('aria-current', 'page')
    gates.get('Answer once the second gate opens.')!.resolve()
    await expect(dot(home)).toBeVisible({timeout: 30000})
    await expect(home).toHaveAccessibleDescription('Finished')
    await expect(dot(other)).toHaveCount(0)
    await shot('attention-home.png')
    await home.click()
    await expect(page.getByText('Answered: Answer once the second gate opens.', {exact: true})).toBeVisible()
    await expect(dot(home)).toHaveCount(0)

    // The migrated menus, for review: the agent menu and the account menu.
    await page.getByRole('button', {name: 'Agent menu', exact: true}).click()
    const agentMenu = page.getByRole('menu', {name: 'Agent options', exact: true})
    await expect(agentMenu).toBeVisible()
    const labels = await agentMenu.locator('[role^="menuitem"]').evaluateAll(items => items.map(item => item.getAttribute('aria-label') ?? ''))
    assert.ok(labels.includes('Activity') && labels.includes('Agent settings'), labels.join(', '))
    for (const removed of ['Share agent link', 'Interface', 'Choose interface', 'Code', 'Browser']) assert.ok(!labels.includes(removed), removed)
    const box = (await agentMenu.boundingBox())!
    assert.ok(box.width <= 280 && box.height <= 320, `A compact menu: ${JSON.stringify(box)}`)
    await shot('agent-menu.png')
    await page.keyboard.press('Escape')
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    const accountMenu = page.getByRole('menu', {name: 'Your account', exact: true})
    await expect(accountMenu.getByRole('menuitem').first()).toBeFocused()
    await expect(accountMenu.getByRole('menuitem', {name: 'Settings', exact: true})).toBeVisible()
    await shot('account-menu.png')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', {name: 'Account menu', exact: true})).toBeFocused()
    await page.setViewportSize({width: 390, height: 760})
    await page.getByRole('button', {name: 'Agent menu', exact: true}).click()
    const narrow = (await agentMenu.boundingBox())!
    assert.ok(narrow.x >= 0 && narrow.x + narrow.width <= 390 && narrow.width <= 280, `No half-screen sheet: ${JSON.stringify(narrow)}`)
    await shot('agent-menu-narrow.png')
    await page.keyboard.press('Escape')
    const result = {labels, menu: box, narrow, errors}
    assert.deepEqual(errors, [])
    await session.evidence.json('result', result)
  } finally {
    try {
      for (const gate of gates.values()) gate.resolve()
      await session.evidence.save('attention-history.bundle', await f.machine.export(), 'application/json')
      await session.capture()
    } finally {await session.close(); await f.close(); await runtime.close()}
  }
}
