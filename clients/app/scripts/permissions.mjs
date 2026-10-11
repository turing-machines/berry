import {chromium, expect} from '@playwright/test'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {agentPermissionsUI} from '../../../tests/fixtures/agent-permissions-ui.ts'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const browser = await chromium.launch({headless: true, channel: 'chromium'})
const page = await browser.newPage({viewport: {width: 1180, height: 900}}), errors = []
page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(20000)
try {
  await page.addInitScript(connection => {
    window.berry = {connection: async () => connection, savedConnection: async () => connection, saveConnection: async () => {},
      view: {id: 'permissions-fixture', dedicated: false}, onDestination: () => () => {}, onResume: () => () => {}, onStartup: () => () => {},
      notify: async () => false, browser: {present: async () => {}}}
  }, {url: config.machine, token: config.token, sameHost: true})
  await page.goto(config.client)
  await agentPermissionsUI(page, expect, operation => new Promise(resolve => {
    process.once('message', resolve); process.send({operation})
  }), name => page.screenshot({path: join(config.artifacts, name), fullPage: true}))
  expect(errors).toEqual([])
} catch (error) {
  await page.screenshot({path: join(config.artifacts, 'failure.png'), fullPage: true}).catch(() => {})
  throw error
} finally {writeFileSync(join(config.artifacts, 'page-errors.json'), JSON.stringify(errors)); await browser.close()}
