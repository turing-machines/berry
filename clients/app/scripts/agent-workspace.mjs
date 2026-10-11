import {chromium, expect} from '@playwright/test'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {agentWorkspaceUI} from '../../../tests/fixtures/agent-workspace-ui.ts'
import {genUIWorkUI} from '../../../tests/fixtures/gen-ui-work-ui.ts'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const browser = await chromium.launch({headless: true, channel: 'chromium'})
const page = await browser.newPage({viewport: {width: 1180, height: 900}}), errors = []
page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(20000)
page.on('console', message => {if (message.type() === 'error') errors.push(message.text())})
try {
  await page.addInitScript(connection => {
    window.berry = {connection: async () => connection, savedConnection: async () => connection, saveConnection: async () => {},
      view: {id: 'workspace-fixture', dedicated: false}, onDestination: () => () => {}, onResume: () => () => {}, onStartup: () => () => {},
      notify: async () => false, browser: {present: async () => {}}}
  }, {url: config.machine, token: config.token, sameHost: true})
  await page.goto(config.client)
  await (config.children?genUIWorkUI:agentWorkspaceUI)(page, expect, async () => {process.send?.('finish-work')},
    name => page.screenshot({path: join(config.artifacts, name), fullPage: true}))
  expect(errors).toEqual([])
} catch (error) {
  writeFileSync(join(config.artifacts, 'feed.json'), JSON.stringify(await page.getByTestId('conversation-message').evaluateAll(rows => rows.map(row => ({id: row.dataset.messageId, position: row.dataset.position, text: row.textContent}))), null, 2))
  await page.screenshot({path: join(config.artifacts, 'failure.png'), fullPage: true}).catch(() => {})
  throw error
} finally {writeFileSync(join(config.artifacts, 'page-errors.json'), JSON.stringify(errors, null, 2)); await browser.close()}
