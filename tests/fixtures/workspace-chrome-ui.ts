import type {Page, expect as Expect} from '../../clients/app/node_modules/@playwright/test/index.js'

// Shared browser/packaged acceptance: real layout and keyboard behavior.
export async function workspaceChromeUI(page: Page, expect: typeof Expect) {
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  await expect(page.locator('#workspace-header:visible')).toHaveCount(0)
  await expect(page.getByTestId('window-title')).toHaveText('chat')
  expect(await page.locator('#window-bar').evaluate(node => {
    const style = getComputedStyle(node)
    let workspace: Element | null = document.querySelector('#workspace-main')
    while (workspace && getComputedStyle(workspace).backgroundColor === 'rgba(0, 0, 0, 0)') workspace = workspace.parentElement
    return style.borderBottomWidth === '0px' && workspace !== null && style.backgroundColor === getComputedStyle(workspace).backgroundColor
  })).toBe(true)
  await expect(page).toHaveTitle('chat · Berry')
  await expect(page.getByTestId('taskbar-open-views').getByText('chat 2', {exact: true})).toHaveCount(0)
  // An empty conversation has nothing in its side panel and offers no way to open it.
  await expect(page.getByTestId('auxiliary-toggle')).toHaveCount(0)
  for (const width of [1180, 640, 390]) {
    await page.setViewportSize({width, height: 900})
    const content = page.getByTestId('conversation-welcome-content')
    await expect(content).toBeVisible()
    await expect.poll(async () => {
      const inner = await content.boundingBox(), outer = await page.getByTestId('conversation-history').boundingBox()
      return inner && outer ? Math.abs(inner.x + inner.width / 2 - outer.x - outer.width / 2) : 999
    }).toBeLessThanOrEqual(5)
    const bar = await page.locator('#window-bar').boundingBox(), trigger = await page.getByRole('button', {name: 'Agent menu'}).boundingBox()
    // The agent's options follow its title at the end of the bar; the taskbar already shows its icon.
    expect(trigger!.y).toBeGreaterThanOrEqual(bar!.y)
    expect(trigger!.x).toBeGreaterThan(width / 2)
    expect(trigger!.x + trigger!.width).toBeLessThanOrEqual(width)
  }
  await page.setViewportSize({width: 1180, height: 900})
  const menu = page.getByRole('button', {name: 'Agent menu', exact: true})
  await menu.focus(); await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemcheckbox', {name: 'Activity', exact: true})).toBeFocused()
  await expect(page.getByRole('menuitemcheckbox', {name: 'Activity', exact: true})).not.toBeChecked()
  await expect(page.getByRole('menuitem', {name: 'Close agent', exact: true})).toHaveCount(0)
  await page.keyboard.press('Escape'); await expect(menu).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('menu', {name: 'Agent options', exact: true})).toHaveCount(0)
  await expect(menu).not.toBeFocused()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false)
  if (await page.evaluate(() => !!(window as unknown as {berry?: {chrome?: unknown}}).berry?.chrome)) {
    await page.setViewportSize({width: 390, height: 320})
    await menu.click()
    const bounds = await page.getByRole('menu', {name: 'Agent options', exact: true}).boundingBox()
    const bar = await page.locator('#window-bar').boundingBox()
    expect(bounds!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(320)
    await page.keyboard.press('End')
    await expect(page.getByRole('menuitem').last()).toBeFocused()
    await page.keyboard.press('Escape')
    await page.setViewportSize({width: 1180, height: 900})
  }
  // A closed Activity panel is offered again from the side of the conversation.
  await menu.click()
  await page.getByRole('menuitemcheckbox',{name:'Activity',exact:true}).click()
  await page.getByRole('button',{name:'Close activity',exact:true}).click()
  for (const width of [1180,640,390]) {
    await page.setViewportSize({width,height:900})
    const toggle = await page.getByTestId('auxiliary-toggle').boundingBox()
    expect(toggle!.x + toggle!.width).toBeLessThanOrEqual(width)
    expect(toggle!.x).toBeGreaterThan(width / 2)
    await page.getByRole('button', {name: 'Show side panel', exact: true}).click()
    const dock=page.locator('#workspace-dock:visible')
    await expect(dock).toBeVisible()
    await expect(page.getByTestId('auxiliary-toggle')).toHaveCount(0)
    await expect(dock.getByTestId('panel-header').getByRole('button')).toHaveCount(1)
    await dock.getByRole('button', {name: 'Close activity', exact: true}).click()
    await expect(dock).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Show side panel',exact:true})).toBeVisible()
  }
  await page.setViewportSize({width:1180,height:900})
  await menu.click()
  await page.getByRole('menuitemcheckbox',{name:'Activity',exact:true}).click()
  await expect(page.getByTestId('auxiliary-toggle')).toHaveCount(0)
  await page.getByRole('button',{name:'Close activity',exact:true}).click()
}
