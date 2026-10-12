import {guardWorkload} from './workload.ts'
import {mkdtemp, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {resolve, join, dirname} from 'node:path'
import {tmpdir} from 'node:os'

await guardWorkload()
const directory = await mkdtemp(join(tmpdir(), 'berry-settings-ui-'))
console.log(directory)
const kit = createRequire(resolve('clients/ui-kit/package.json')), app = createRequire(resolve('clients/app/package.json'))
const {build} = kit('esbuild') as typeof import('../clients/ui-kit/node_modules/esbuild/lib/main.js')
const {chromium, expect} = app('@playwright/test') as typeof import('../clients/app/node_modules/@playwright/test/index.js')
await build({entryPoints: ['tests/fixtures/settings-ui.jsx'], outfile: join(directory, 'fixture.js'), bundle: true, jsx: 'automatic',
  resolveExtensions: ['.web.tsx', '.tsx', '.web.ts', '.ts', '.web.js', '.js', '.jsx', '.json'],
  // Metro excludes the server-only font context from browser exports. This
  // component witness uses Expo's non-server context while loading real fonts.
  plugins: [{name: 'browser-font-context', setup(builder) {
    builder.onResolve({filter: /^\.\/serverContext$/}, () => ({path: resolve('clients/app/node_modules/expo-font/build/serverContext.js')}))
  }}],
  loader: {'.ttf': 'file', '.js': 'jsx'}, define: {'process.env.NODE_ENV': '"development"', 'process.env.EXPO_OS': '"web"', __DEV__: 'true', global: 'globalThis'}, alias: {'react-native': app.resolve('react-native-web'),
    react: dirname(app.resolve('react/package.json')), 'react-dom': dirname(app.resolve('react-dom/package.json'))}})
await writeFile(join(directory, 'index.html'), '<!doctype html><html><head><style>html,body,#root{margin:0;height:100%}*{box-sizing:border-box}</style></head><body><div id="root"></div><script src="fixture.js"></script></body></html>')
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(directory, 0), browser = await chromium.launch({headless: true})
const page = await browser.newPage({viewport: {width: 1440, height: 1100}}), errors: string[] = []
page.setDefaultTimeout(10000)
page.on('pageerror', error => {errors.push(error.message); console.error(error.message)})
const results: {name: string; status: string; error?: string}[] = []
try {
  await page.goto(assets.url)
  await page.waitForFunction(() => document.querySelector('nav') !== null, undefined, {timeout: 10000})
  if (errors.length) throw new Error(errors.join('\n'))
  for (const [name, run] of Object.entries({
    async layout() {
      const field = page.getByRole('textbox', {name: 'Display name', exact: true})
      const row = page.getByTestId('setting-row').filter({has: field})
      const label = row.getByText('Display name', {exact: true})
      await expect(field).toBeVisible()
      expect((await field.boundingBox())!.x).toBeGreaterThan((await label.boundingBox())!.x + 200)
      const heading = (await page.getByRole('heading', {name: 'Settings', exact: true}).boundingBox())!
      expect(heading.x).toBeGreaterThan(300)
      expect((await field.boundingBox())!.height).toBeLessThanOrEqual(40)
      await page.screenshot({path: join(directory, 'settings-wide.png')})
      await page.getByRole('button', {name: 'Resize pane'}).click()
      await expect.poll(async () => (await field.boundingBox())!.y > (await label.boundingBox())!.y + 20).toBe(true)
      expect(await page.getByTestId('settings-pane').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await page.screenshot({path: join(directory, 'settings-pane.png')})
      await page.getByRole('button', {name: 'Resize pane'}).click()
    },
    async drafts() {
      const toggle = page.getByRole('switch', {name: 'Connection enabled: On', exact: true})
      await toggle.focus(); await page.keyboard.press('Space')
      expect(await page.evaluate('window.settingsAudit.configuration.enabled')).toBe(false)
      await page.keyboard.press('Space')
      expect(await page.evaluate('window.settingsAudit.configuration.enabled')).toBe(true)
      const number = page.getByRole('textbox', {name: 'Connection calls', exact: true})
      await number.fill('-')
      await expect(number).toHaveAttribute('aria-invalid', 'true')
      await number.fill('12')
      expect(await page.evaluate('window.settingsAudit.configuration.calls')).toBe(12)
      await expect(page.getByRole('textbox', {name: 'Connection timeout', exact: true})).toHaveValue('30000')
      await page.getByRole('button', {name: 'Set endpoint', exact: true}).click()
      await page.getByRole('textbox', {name: 'Connection endpoint', exact: true}).fill('https://example.com')
      await page.getByRole('button', {name: 'Unset endpoint', exact: true}).click()
      expect(await page.evaluate('Object.hasOwn(window.settingsAudit.configuration, "endpoint")')).toBe(false)
      await expect(page.getByRole('textbox', {name: 'Connection options region', exact: true})).toHaveValue('Europe')
    },
    async permissions() {
      const search = page.getByRole('textbox', {name: 'Search permissions', exact: true})
      await search.fill('overwritten')
      await expect(page.getByRole('checkbox', {name: 'Write files', exact: true})).toBeVisible()
      await expect(page.getByRole('checkbox')).toHaveCount(1)
      await page.getByRole('checkbox').focus(); await page.keyboard.press('Space')
      expect(await page.evaluate('window.settingsAudit.selection')).toEqual(['files.read', 'files.write'])
      await search.fill('missing permission')
      await expect(page.getByText('No matching permissions. Try a tool name or description.')).toBeVisible()
      await search.fill('')
      await expect(page.getByRole('checkbox', {name: 'Read files', exact: true})).toBeChecked()
      await expect(page.getByRole('checkbox', {name: 'Create images', exact: true})).toBeDisabled()
      await page.getByRole('button', {name: 'Read description for Run commands'}).click()
      await expect(page.getByRole('button', {name: 'Hide description for Run commands'})).toBeVisible()
      await page.getByRole('button', {name: 'Read access details for Prepare agents'}).click()
      await expect(page.getByText('Can delegate 2 capabilities independently of the caller')).toBeVisible()
      await expect(page.getByText('Current preparation choice', {exact: true})).toBeVisible()
      await expect(page.getByText('Preparation defaults: files.read', {exact: true})).toBeVisible()
      expect(await page.evaluate('window.settingsAudit.selection')).toEqual(['files.read', 'files.write'])
      await page.screenshot({path: join(directory, 'permissions-wide.png')})
    },
    async profile() {
      await page.getByRole('button', {name: 'Example account'}).click()
      await expect(page.getByRole('button', {name: 'Save profile'})).toBeDisabled()
      await page.getByRole('textbox', {name: 'Profile name', exact: true}).fill('Alex Updated')
      await page.getByRole('button', {name: 'Save profile'}).click()
      expect(await page.evaluate('window.settingsAudit.writes')).toEqual([{action: 'profile', name: 'Alex Updated'}])
      await expect(page.getByRole('button', {name: 'Save profile'})).toBeDisabled()
      await page.screenshot({path: join(directory, 'account-wide.png')})
      await page.getByRole('button', {name: 'Toggle theme'}).click()
      await page.screenshot({path: join(directory, 'account-dark.png')})
      await page.setViewportSize({width: 390, height: 844})
      await page.screenshot({path: join(directory, 'account-narrow.png')})
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    },
  })) {
    try {await run(); results.push({name, status: 'passed'})}
    catch (error) {results.push({name, status: 'failed', error: String(error)})}
  }
  await writeFile(join(directory, 'report.json'), JSON.stringify({results, errors}, null, 2))
  if (errors.length || results.some(result => result.status !== 'passed')) throw new Error('Settings witness failed; see ' + directory)
  console.log('Settings layout, drafts, permission filtering, keyboard and profile checks passed')
} finally {await browser.close(); await assets.close()}
