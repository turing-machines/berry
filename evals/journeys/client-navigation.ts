import {allAgents, history, switchTo, options, settings} from '../../tests/fixtures/client-navigation.ts'
import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import {buildComposition} from '../../native/build.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await session.connectLocal()
  await page.setViewportSize({width: 1280, height: 900})
  await settings(page)
  await page.getByRole('button', {name: 'General', exact: true}).click()
  await page.getByRole('button', {name: 'Light', exact: true}).click()
  const initial = await session.api.info(session.signal)
  assert.equal(initial.agents.length, 2, 'Use the fixture provider credential to prepare both defaults without inference')
  await session.evidence.json('initial', initial)
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  const home = initial.home!.sessionId!
  assert.ok(home, 'The machine opens its configured startup before the client connects')
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(page.getByRole('button', {name: 'Close view', exact: true})).toHaveCount(0)
  await options(page)
  await expect(page.getByRole('menuitem', {name: 'New conversation', exact: true})).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retained Home draft')
  await expect(page.getByText('My work', {exact: true})).toHaveCount(0)
  await session.evidence.save('home-light.png', await page.screenshot(), 'image/png')
  await allAgents(page)
  await expect(page.getByRole('button', {name: 'Open Agent Builder', exact: true})).toBeVisible()
  await expect(page.getByRole('button', {name: /^Review resource update/})).toHaveCount(0)
  await expect(page.getByRole('button', {name: /^Remove /})).toHaveCount(0)
  await expect(page.getByRole('button', {name: /^New conversation/})).toHaveCount(0)
  await session.evidence.save('agents-light.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Open Agent Builder', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  const first = await session.wait(() => session.api.sessions(session.signal), items => items.length === 2)
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retained navigation draft')
  await allAgents(page)
  await page.getByRole('button', {name: 'Manage Agent Builder', exact: true}).click()
  await page.getByRole('button', {name: 'Review resource update for Agent Builder', exact: true}).click()
  await expect(page.getByText('This agent is already up to date.', {exact: true})).toBeVisible()
  assert.deepEqual((await session.api.info(session.signal)).agents.map(item => item.selection), initial.agents.map(item => item.selection), 'Checking an update never selects it')
  await page.getByRole('button', {name: 'Cancel agent update', exact: true}).click()
  await page.getByRole('button', {name: 'New conversation with Agent Builder', exact: true}).click()
  const opened = await session.wait(() => session.api.sessions(session.signal), items => items.length === 3)
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
  await page.getByRole('button', {name: 'Agent menu', exact: true}).click()
    await page.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained Home draft')
  await expect(page.getByRole('button', {name: 'Close view', exact: true})).toHaveCount(0)
  await history(page)
  await expect(page.getByText(/\/execution\/|sha256:/)).toHaveCount(0)
  await expect(page.getByRole('button', {name: /in new window$/})).toHaveCount(0)
  const existing = first.find(item => item.name === 'agent-builder')!
  await page.getByTestId('session-' + existing.id).getByRole('button', {name: 'Open Agent Builder', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained navigation draft')
  await page.reload()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained Home draft')
  assert.equal((await session.api.info(session.signal)).home!.sessionId, home)
  await switchTo(page, 'Agent Builder 1')
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained navigation draft')
  const positions = ['left', 'top', 'right', 'bottom'] as const
  const checkPosition = async (position: typeof positions[number]) => {
    await expect.poll(async () => {
      const bar = await page.getByTestId('shell-rail').boundingBox(), content = await page.getByTestId('workspace-content').boundingBox()
      if (!bar || !content || content.width <= 0 || content.height <= 0) return false
      const near = (a: number, b: number) => Math.abs(a - b) < 2
      const joined = position === 'left' ? near(bar.x + bar.width, content.x) && near(bar.height, content.height)
        : position === 'right' ? near(content.x + content.width, bar.x) && near(bar.height, content.height)
        : position === 'top' ? near(bar.y + bar.height, content.y) && near(bar.width, content.width)
        : near(content.y + content.height, bar.y) && near(bar.width, content.width)
      if (!joined) return false
      for (const button of await page.getByTestId('taskbar-utilities').getByRole('button').all()) {
        const bounds = await button.boundingBox()
        if (!bounds || bounds.x < bar.x || bounds.y < bar.y || bounds.x + bounds.width > bar.x + bar.width + 1 || bounds.y + bounds.height > bar.y + bar.height + 1) return false
      }
      const views = await page.getByTestId('taskbar-open-views').boundingBox(), utilities = await page.getByTestId('taskbar-utilities').boundingBox()
      if (!views || !utilities || views.width < 44 || views.height < 44) return false
      // Destinations lead and open work follows them.
      if (position === 'left' || position === 'right') {
        if (utilities.y + utilities.height > views.y + 1) return false
      } else if (utilities.x + utilities.width > views.x + 1) return false
      return true
    }).toBe(true)
    const layout = await page.evaluate(() => ({width: window.innerWidth, scroll: document.documentElement.scrollWidth,
      overflow: [...document.querySelectorAll('*')].flatMap(node => {
        const bounds = node.getBoundingClientRect()
        return bounds.width && bounds.right > window.innerWidth + 0.5 ? [{tag: node.tagName, testId: node.getAttribute('data-testid'),
          width: bounds.width, right: bounds.right, text: node.textContent?.slice(0, 80)}] : []
      }).slice(0, 16)}))
    assert.ok(layout.scroll <= layout.width, JSON.stringify({position, ...layout}))
  }
  const moveTaskbar = async (position: typeof positions[number]) => {
    await settings(page)
    await page.getByRole('button', {name: 'General', exact: true}).click()
    await page.getByRole('button', {name: `Taskbar on the ${position}`, exact: true}).click()
    await checkPosition(position)
  }
  for (const position of positions) {
    await moveTaskbar(position)
    await page.reload()
    await checkPosition(position)
    await switchTo(page, 'Agent Builder 1')
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained navigation draft')
    await session.evidence.save(`taskbar-${position}.png`, await page.screenshot(), 'image/png')
  }
  await options(page)
  await expect(page.getByRole('menu', {name: 'Agent options', exact: true})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', {name: 'Agent menu', exact: true})).toBeFocused()
  await expect(page.getByRole('button', {name: /^(All open|Open)$/})).toHaveCount(0)
  await expect(page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Assistant', exact: true})).toHaveCount(0)
  // The bell is part of the taskbar only while something is unread.
  const bell = page.getByTestId('taskbar').getByRole('button', {name: 'Notifications', exact: true})
  await expect(bell).toHaveCount(0)
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained navigation draft')
  const source = "---\nname: reminder\ndescription: Publish one literal reminder for the notification UI witness.\nlanguage: javascript\ntools: [machine.notification.publish]\n---\nexport default (_, tools) => tools[\"machine.notification.publish\"]({title: \"Navigation reminder\", text: \"A retained notification.\"})"
  const preparation = await session.api.prepare(await session.api.admit(buildComposition([{path: 'reminder.md', content: source}], 'reminder', [], ["machine.notification.publish"]), session.signal), ["machine.notification.publish"], session.signal)
  const {executionId: noticeExecution} = await session.api.invoke(preparation.root, 'reminder', 'navigation-reminder', session.signal)
  const noticeResult = await session.wait(() => session.api.inspect(noticeExecution, session.signal), item => !!item.outcome)
  assert.equal(noticeResult.outcome!.status, 'completed')
  const retained = [...opened.map(item => item.id), noticeExecution]
  await expect(bell).toBeVisible()
  await expect(page.getByTestId('taskbar').getByText('1 new', {exact: true})).toBeVisible()
  await session.evidence.save('notification-unread.png', await page.screenshot(), 'image/png')
  await bell.click()
  await expect(page.getByText('A retained notification.', {exact: true})).toBeVisible()
  await session.evidence.save('notifications.png', await page.screenshot(), 'image/png')
  await page.keyboard.press('Escape')
  await expect(bell).toBeFocused()
  await page.reload()
  await expect(bell).toBeVisible()
  await bell.click()
  await page.getByRole('button', {name: 'Dismiss Navigation reminder', exact: true}).click()
  await expect(page.getByText('No unread notifications.', {exact: true})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(bell).toHaveCount(0)
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained Home draft')
  await session.evidence.json('notifications', await session.api.resource('notifications', session.signal))
  assert.deepEqual((await session.api.sessions(session.signal)).map(item => item.id), retained, 'Navigation adds no session beyond the explicit notification witness')
  await history(page)
  // History offers search once it holds more than four items; a fifth,
  // explicit witness brings it.
  await expect(page.getByTestId('session-' + noticeExecution)).toBeVisible()
  await expect(page.getByRole('textbox', {name: 'Search history', exact: true})).toHaveCount(0)
  const note = "---\nname: note\ndescription: Finish one literal note for the History search witness.\nlanguage: javascript\ntools: []\n---\nexport default () => \"Navigation note\""
  const notePreparation = await session.api.prepare(await session.api.admit(buildComposition([{path: 'note.md', content: note}], 'note', [], []), session.signal), [], session.signal)
  const {executionId: noteExecution} = await session.api.invoke(notePreparation.root, 'note', 'navigation-note', session.signal)
  assert.equal((await session.wait(() => session.api.inspect(noteExecution, session.signal), item => !!item.outcome)).outcome!.status, 'completed')
  retained.push(noteExecution)
  await expect(page.getByTestId('session-' + noteExecution)).toBeVisible()
  await page.getByRole('textbox', {name: 'Search history', exact: true}).fill('not a saved conversation')
  await expect(page.getByText('No matching history', {exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Show all history', exact: true}).click()
  await moveTaskbar('right')
  await history(page)
  await page.getByRole('button', {name: 'Tools', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Open Browser', exact: true})).toBeVisible()
  await expect(page.locator('[data-testid^="session-"]')).toHaveCount(0)
  await page.evaluate(() => {
    const Original = window.ResizeObserver, pending: (() => void)[] = []
    window.ResizeObserver = class extends Original {
      readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {super(callback); this.callback = callback}
      override observe(target: Element, options?: ResizeObserverOptions) {
        if (target.matches('[data-testid="embedded-browser"]')) pending.push(() => this.callback([], this))
        super.observe(target, options)
      }
    }
    Object.assign(window, {flushRetiredBrowserResize() {
      window.ResizeObserver = Original
      const errors: string[] = []
      for (const callback of pending) try {callback()} catch (error) {errors.push(String(error))}
      return {callbacks: pending.length, errors}
    }})
  })
  await page.getByRole('button', {name: 'Open Browser', exact: true}).click()
  await page.getByRole('button', {name: 'New browser tab', exact: true}).click()
  // Browser pages are tabs of the dock's one tab workspace.
  await expect(page.getByRole('tablist', {name: 'Browser tabs', exact: true}).getByRole('tab', {selected: true})).toHaveCount(1)
  await session.evidence.save('browser-tabs.png', await page.screenshot(), 'image/png')
  const browserVisible = () => session.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().some((window: {
    isVisible(): boolean; webContents: unknown; contentView: {children: {webContents?: unknown; getVisible(): boolean}[]}
  }) =>
    window.isVisible() && window.contentView.children.some(view => 'webContents' in view && view.webContents !== window.webContents && view.getVisible())))
  await expect.poll(browserVisible).toBe(true)
  // Any modal dialog hides the native browser view; the account menu is always present.
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await expect.poll(browserVisible).toBe(false)
  await page.keyboard.press('Escape')
  await expect.poll(browserVisible).toBe(true)
  await page.getByRole('button', {name: 'Close browser dock', exact: true}).click()
  await expect(page.getByTestId('embedded-browser')).toHaveCount(0)
  const lateLayout = await page.evaluate(() => (window as unknown as {flushRetiredBrowserResize(): {callbacks: number; errors: string[]}}).flushRetiredBrowserResize())
  assert.ok(lateLayout.callbacks > 0)
  assert.deepEqual(lateLayout.errors, [], 'A queued native-browser callback cannot read an unmounted ref')
  await session.evidence.json('retired-browser-layout', lateLayout)
  // History offers a section only once it has something to show.
  await expect(page.getByRole('button', {name: 'Scheduled', exact: true})).toHaveCount(0)
  await settings(page)
  await page.getByRole('button', {name: 'Dark', exact: true}).click()
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await session.evidence.save('home-dark.png', await page.screenshot(), 'image/png')
  await allAgents(page)
  await session.evidence.save('agents-dark.png', await page.screenshot(), 'image/png')
  const second = opened.find(item => item.id !== home && item.id !== existing.id)!
  await history(page)
  await page.getByTestId('session-' + second.id).getByRole('button', {name: 'Open Agent Builder', exact: true}).click()
  // Destinations, two open conversations and the account do not fit 360 pixels.
  await page.setViewportSize({width: 360, height: 800})
  for (const position of positions) {
    await moveTaskbar(position)
    await page.getByRole('button', {name: 'Home', exact: true}).click()
    await checkPosition(position)
    await switchTo(page, 'Agent Builder 2')
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
    await switchTo(page, 'Agent Builder 1')
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained navigation draft')
    if (position === 'top' || position === 'bottom') {
      assert.ok(await page.getByTestId('taskbar-open-views').evaluate(node => node.scrollWidth > node.clientWidth), 'Open views scroll inside the bar when space is limited')
    }
    await session.evidence.save(`taskbar-narrow-${position}.png`, await page.screenshot(), 'image/png')
  }
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(page.getByRole('button', {name: /^(All open|Open)$/})).toHaveCount(0)
  await switchTo(page, 'Agent Builder 1')
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained navigation draft')
  await allAgents(page)
  await expect(page.getByRole('button', {name: 'Manage Agent Builder', exact: true})).toBeVisible()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
  await session.evidence.save('narrow.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Manage Agent Builder', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Back to agents', exact: true})).toBeVisible()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
  await page.setViewportSize({width: 900, height: 340})
  await moveTaskbar('right')
  await switchTo(page, 'Agent Builder 1')
  await checkPosition('right')
  await expect(page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Agent Builder 1', exact: true})).toBeVisible()
  await session.evidence.save('taskbar-short.png', await page.screenshot(), 'image/png')
  await moveTaskbar('bottom')
  await page.setViewportSize({width: 1280, height: 900})

  // Remove only this trial's provider. The original sessions keep their exact
  // accepted resources; the client must explain the unavailable state truthfully.
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  const provider = components.selections.find(item => item.id === 'openrouter')!, selected = provider.selection!
  await session.api.resource('components', session.signal, {id: provider.id, version: provider.version,
    selection: {package: selected.package.id, revision: selected.package.revision, enabled: false,
      ...(selected.configuration === undefined ? {} : {configuration: selected.configuration})}})
  await session.close(); await session.launch(); await session.attachLocal()
  const reopened = await session.api.sessions(session.signal)
  assert.equal((await session.api.info(session.signal)).home!.sessionId, home, 'An unavailable provider does not replace Home')
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeVisible()
  await expect(session.page.getByRole('button', {name: 'Close view', exact: true})).toHaveCount(0)
  assert.deepEqual(reopened.map(item => item.id), retained)
  const unavailable = reopened.find(item => item.id === existing.id)!
  assert.equal(unavailable.available, false)
  assert.ok(unavailable.reason)
  await session.evidence.json('unavailable', unavailable)
  await history(session.page)
  const row = session.page.getByTestId('session-' + existing.id)
  await expect(row.getByText('Needs attention', {exact: true})).toBeVisible()
  await expect(session.page.getByText(unavailable.reason!, {exact: true})).toHaveCount(0)
  await expect(session.page.getByText(/\/execution\/|sha256:/)).toHaveCount(0)
  await session.evidence.save('work.png', await session.page.screenshot(), 'image/png')
  await row.getByRole('button', {name: 'Details for Agent Builder', exact: true}).click()
  await expect(row.getByRole('button', {name: 'Open Agent Builder in new window', exact: true})).toBeVisible()
  await row.getByRole('button', {name: 'Technical details', exact: true}).click()
  await expect(row.getByText(unavailable.reason!, {exact: true})).toBeVisible()
  await session.evidence.save('diagnostics.png', await session.page.screenshot(), 'image/png')
  await row.getByRole('button', {name: 'Open Agent Builder', exact: true}).click()
  // The draft survives the restart with its conversation; it cannot be sent
  // while the agent is unavailable.
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained navigation draft')
  await expect(session.page.getByRole('button', {name: 'Send', exact: true})).toBeDisabled()
  await expect(session.page.getByText(unavailable.reason!, {exact: true})).toHaveCount(0)
  // The conversation says plainly that its agent is unavailable; the reason is
  // one disclosure away.
  const notice = session.page.getByText('This agent is unavailable right now. Your conversation is saved and continues when the agent is available again.', {exact: true})
  await expect(notice).toBeVisible()
  const details = notice.locator('..').getByRole('button', {name: 'Technical details', exact: true})
  await details.click()
  await expect(session.page.getByText(unavailable.reason!, {exact: true})).toBeVisible()
  await details.click()
  await allAgents(session.page)
  await session.page.getByRole('button', {name: 'Manage Agent Builder', exact: true}).click()
  await session.page.getByRole('button', {name: 'Remove Agent Builder', exact: true}).click()
  assert.equal((await session.api.info(session.signal)).agents.length, 2, 'Removal is not admitted before confirmation')
  await session.page.getByRole('button', {name: 'Keep agent', exact: true}).click()
  await session.page.getByRole('button', {name: 'Remove Agent Builder', exact: true}).click()
  await session.page.getByRole('button', {name: 'Confirm removal', exact: true}).click()
  await session.wait(() => session.api.info(session.signal), info => info.agents.length === 1)
  assert.deepEqual((await session.api.sessions(session.signal)).map(item => item.id), retained)
  assert.equal((await session.api.info(session.signal)).machineId, initial.machineId)
  let inferenceCalls = 0
  for (const {executionId} of opened) inferenceCalls += (await session.api.inspect(executionId, session.signal)).calls.length
  await session.evidence.json('result', {home: true, homeSession: home, taskbar: true, utilitiesAfterViews: true, directSwitching: true, overflow: true, notificationOverlay: true, taskbarPositions: positions, taskbarPreferenceRetained: true, keyboardDialogs: true, nativeBrowserModal: true, disclosure: true, exactSessions: true, removalConfirmed: true, historyRetained: true, historySearch: true, narrowLayout: true, inferenceCalls})
}
