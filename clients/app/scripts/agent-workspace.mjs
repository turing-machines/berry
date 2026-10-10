import {chromium, expect} from '@playwright/test'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {switchTo, startupView} from '../../../tests/fixtures/client-navigation.ts'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const browser = await chromium.launch({headless: true, channel: 'chromium'})
const page = await browser.newPage({viewport: {width: 1180, height: 900}}), errors = []
page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(20000)
try {
  await page.addInitScript(connection => {
    window.berry = {connection: async () => connection, savedConnection: async () => connection, saveConnection: async () => {},
      view: {id: 'workspace-fixture', dedicated: false}, onDestination: () => () => {}, onResume: () => () => {}, onStartup: () => () => {},
      notify: async () => false, browser: {present: async () => {}}}
  }, {url: config.machine, token: config.token, sameHost: true})
  await page.goto(config.client)
  const main = page.locator('#workspace-main').first(), dock = page.locator('#workspace-dock').first()
  const composer = main.getByRole('textbox', {name: 'Message', exact: true})
  await composer.fill('Delegate website'); await composer.press('Enter')
  const chip = main.getByTestId('agent-reference')
  await expect(chip).toContainText('Site workshop')
  await expect(chip).toContainText('Create the cinematic website')
  await chip.click()
  const peerComposer = dock.getByRole('textbox', {name: 'Message', exact: true})
  await expect(dock.getByText('Building section 12.', {exact: true})).toBeVisible()
  await expect(dock.locator('#workspace-header').getByText('Running', {exact: true})).toBeVisible()
  await composer.fill('Main draft remains here')
  await peerComposer.fill('Dock draft remains here')
  await page.screenshot({path: join(config.artifacts, 'working.png'), fullPage: true})
  await switchTo(page, 'Site workshop')
  await expect(main.getByText('Building section 12.', {exact: true})).toBeVisible()
  await expect(composer).toHaveValue('')
  await composer.fill('Recipient main draft')
  await startupView(page)
  await expect(composer).toHaveValue('Main draft remains here')
  await expect(peerComposer).toHaveValue('Dock draft remains here')
  await page.reload()
  await expect(composer).toHaveValue('Main draft remains here')
  await expect(peerComposer).toHaveValue('Dock draft remains here')
  await page.setViewportSize({width: 640, height: 900})
  await expect(peerComposer).toBeVisible()
  await dock.getByRole('button', {name: 'Close view', exact: true}).click()
  await expect(dock).toHaveCount(0)
  await expect(composer).toHaveValue('Main draft remains here')
  await page.setViewportSize({width: 1180, height: 900})
  await chip.click()
  await expect(peerComposer).toHaveValue('Dock draft remains here')
  await peerComposer.fill('Working?'); await peerComposer.press('Enter')
  await expect(dock.getByText('Received: Working?', {exact: true})).toBeVisible()
  await composer.fill('Show file'); await composer.press('Enter')
  await main.getByTestId('file-attachment').click()
  await expect(page.getByRole('button', {name: 'Download file', exact: true})).toBeVisible()
  await expect(page.getByText('workspace.txt', {exact: true}).last()).toBeVisible()
  await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
  await chip.click()
  process.send?.('finish-work')
  await expect(dock.getByText('Website ready and checked.', {exact: true})).toBeVisible()
  await expect(main.getByText('The delegated work has answered.', {exact: true})).toBeVisible()
  await expect(dock.locator('#workspace-header').getByText('Running', {exact: true})).toHaveCount(0)
  await page.screenshot({path: join(config.artifacts, 'finished.png'), fullPage: true})
  await dock.getByRole('button', {name: 'Close view', exact: true}).click()
  await page.reload()
  await expect(main.getByTestId('agent-reference')).toBeVisible()
  await expect(dock).toHaveCount(0)
  expect(errors).toEqual([])
} catch (error) {
  await page.screenshot({path: join(config.artifacts, 'failure.png'), fullPage: true}).catch(() => {})
  throw error
} finally {writeFileSync(join(config.artifacts, 'page-errors.json'), JSON.stringify(errors, null, 2)); await browser.close()}
