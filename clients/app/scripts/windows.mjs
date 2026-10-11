import {options, switchTo} from '../../../tests/fixtures/client-navigation.ts'
import {_electron, chromium, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync, mkdtempSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const errors = [], windows = [], samples = []
let app, browser, main, profile, savedLink
const connection = async page => {
  const remote = page.getByRole('button', {name: 'Connect to a remote machine', exact: true})
  await expect.poll(async () => await remote.isVisible() || await page.getByRole('textbox', {name: 'Machine address', exact: true}).isVisible()).toBe(true)
  if (config.executable && await remote.isVisible()) await remote.click()
  await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(config.machine)
  await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(config.token)
  await page.getByRole('button', {name: 'Connect', exact: true}).click()
}
const observe = page => {page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(15000)}
const open = async () => {
  const pending = config.executable ? app.waitForEvent('window') : main.waitForEvent('popup')
  await options(main)
  await main.getByRole('menuitem', {name: 'Open in new window', exact: true}).click()
  const page = await pending
  observe(page)
  if (!config.executable) await connection(page)
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toHaveCount(0)
  await expect(page.getByRole('button', {name: /^Switch to /})).toHaveCount(0)
  return page
}
try {
  if (config.executable) {
    profile = mkdtempSync(join(tmpdir(), 'berry-windows-profile-'))
    app = await _electron.launch({executablePath: config.executable,
      args: [`--user-data-dir=${profile}`, `--client-port=${new URL(config.client).port}`], timeout: 60000})
    main = await app.firstWindow()
  } else {browser = await chromium.launch({headless: true}); main = await browser.newPage(); await main.goto(config.client)}
  observe(main)
  await connection(main)
  for (let index = 0; index < 10; index++) {
    await switchTo(main, `tutor ${index + 1}`)
    const composer = main.getByRole('textbox', {name: 'Message', exact: true})
    await expect(composer).toBeEditable()
    await composer.fill(`Main draft ${index}`)
    const page = await open(); windows.push(page)
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
    await page.getByRole('textbox', {name: 'Message', exact: true}).fill(`View message ${index}`)
    await page.getByRole('textbox', {name: 'Message', exact: true}).press('Enter')
    await expect(page.getByText(`tutor: View message ${index}`, {exact: true})).toBeVisible()
    await expect(composer).toHaveValue(`Main draft ${index}`)
    await options(page)
    await page.getByRole('menuitemcheckbox', {name: 'Activity', exact: true}).click()
    if ([2, 5, 10].includes(windows.length)) samples.push({views: windows.length, status: 'passed'})
  }
  const page = windows[0], composer = page.getByRole('textbox', {name: 'Message', exact: true})
  const held = []
  await page.route('**/messages', route => {held.push(route)})
  await composer.fill('Delayed message'); await composer.press('Enter')
  await expect(page.getByText('Sending…', {exact: true})).toBeVisible()
  await switchTo(main, 'tutor 2')
  await expect(main.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Main draft 1')
  const other = windows[1].getByRole('textbox', {name: 'Message', exact: true})
  await other.fill('Independent delivery'); await other.press('Enter')
  await expect(windows[1].getByText('tutor: Independent delivery', {exact: true})).toBeVisible()
  await expect.poll(() => held.length).toBe(1)
  await held[0].continue()
  await expect(page.getByText('tutor: Delayed message', {exact: true})).toBeVisible()
  await page.unroute('**/messages')
  await composer.fill('Retained window draft')
  await page.reload()
  await expect(composer).toHaveValue('Retained window draft')
  await page.screenshot({path: join(config.artifacts, 'dedicated.png')})
  if (config.executable) {
    await page.getByRole('button', {name: 'Agent menu', exact: true}).click()
  await page.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
    await expect.poll(() => page.isClosed()).toBe(true)
    await switchTo(main, 'tutor 1')
    const reopened = await open(); windows.push(reopened)
    await expect(reopened.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained window draft')
    await expect(main.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Main draft 0')
    const shortcut = join(config.artifacts, 'agent.lnk')
    await app.evaluate(({dialog}, filePath) => {dialog.showSaveDialog = async () => ({canceled: false, filePath})}, shortcut)
    await options(reopened)
    await reopened.getByRole('menuitem', {name: 'Save agent shortcut', exact: true}).click()
    await expect.poll(async () => app.evaluate(({shell}, filePath) => {
      try {return shell.readShortcutLink(filePath).args} catch {return ''}
    }, shortcut)).toContain('berry://open/instance')
    const link = (await app.evaluate(({shell}, filePath) => shell.readShortcutLink(filePath).args, shortcut)).slice(1, -1)
    savedLink = link
    assert.ok(!link.includes(config.token), 'Shortcuts cannot contain authentication')
    const before = app.windows().length
    const second = spawn(config.executable, [`--user-data-dir=${profile}`, link], {stdio: 'ignore'})
    assert.equal(await new Promise((resolve, reject) => {second.once('error', reject); second.once('exit', resolve)}), 0)
    assert.equal(app.windows().length, before, 'Warm destination activation reuses the dedicated view')
    await expect(reopened.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained window draft')
    samples.push({scenario: 'shortcut and warm destination activation', status: 'passed'})
  }
  for (const page of windows) if (!page.isClosed()) await page.close()
  await switchTo(main, 'tutor 10')
  await expect(main.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Main draft 9')
  if (config.executable) {
    await app.close()
    app = await _electron.launch({executablePath: config.executable,
      args: [`--user-data-dir=${profile}`, `--client-port=${new URL(config.client).port}`, savedLink], timeout: 60000})
    await expect.poll(() => app.windows().filter(page => page.url().startsWith(config.client)).length).toBe(1)
    main = app.windows().find(page => page.url().startsWith(config.client))
    observe(main)
    await expect(main.getByRole('textbox', {name: 'Machine address', exact: true})).toBeVisible()
    assert.equal(existsSync(join(profile, 'machine', 'connection.json')), false, 'Remote links cannot start a local machine')
    // A remote destination cannot launch the unrelated local backend or render
    // a global workspace before connection to its verified machine identity.
    assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().filter(window => window.isVisible()).length), 1)
    await connection(main)
    await expect(main.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained window draft')
    await expect(main.getByRole('button', {name: 'Home', exact: true})).toHaveCount(0)
    await expect(main.getByText('tutor: Delayed message', {exact: true})).toBeVisible()
    samples.push({scenario: 'cold destination activation preserves instance and draft', status: 'passed'})
  }
  assert.deepEqual(errors, [])
  writeFileSync(join(config.artifacts, 'report.json'), JSON.stringify({status: 'passed', samples, errors}, null, 2))
} catch (error) {
  if (main && !main.isClosed()) {
    await main.screenshot({path: join(config.artifacts, 'failure.png')}).catch(() => {})
    writeFileSync(join(config.artifacts, 'failure.json'), JSON.stringify({message: error.message, text: await main.locator('body').innerText(), errors}, null, 2))
  }
  throw error
} finally {await app?.close(); await browser?.close()}
