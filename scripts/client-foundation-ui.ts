import {guardWorkload} from './workload.ts'
import {mkdtemp, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {resolve, join, dirname} from 'node:path'
import {tmpdir} from 'node:os'

await guardWorkload()
const directory = await mkdtemp(join(tmpdir(), 'berry-client-foundation-'))
console.log(directory)
const kit = createRequire(resolve('clients/ui-kit/package.json')), app = createRequire(resolve('clients/app/package.json'))
const {build} = kit('esbuild') as typeof import('../clients/ui-kit/node_modules/esbuild/lib/main.js')
const {chromium, expect} = app('@playwright/test') as typeof import('../clients/app/node_modules/@playwright/test/index.js')
await build({entryPoints: ['tests/fixtures/client-foundation.jsx'], outfile: join(directory, 'fixture.js'), bundle: true, jsx: 'automatic',
  define: {'process.env.NODE_ENV': '"development"'}, alias: {'react-native': app.resolve('react-native-web'),
    react: dirname(app.resolve('react/package.json')), 'react-dom': dirname(app.resolve('react-dom/package.json'))}})
await writeFile(join(directory, 'index.html'), '<!doctype html><html><body><div id="root"></div><script src="fixture.js"></script></body></html>')
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(directory, 0), browser = await chromium.launch({headless: true})
const page = await browser.newPage({viewport: {width: 390, height: 800}}), errors: string[] = []
page.on('pageerror', error => errors.push(error.message))
const results: {name: string; status: string; error?: string}[] = []
try {
  await page.goto(assets.url)
  for (const [name, run] of Object.entries({
    async fields() {
      const code = page.getByLabel('Access code', {exact: true})
      await expect(code).toHaveAttribute('type', 'password')
      await code.fill('x')
      await expect(code).toHaveAttribute('aria-invalid', 'true')
      await expect(code).toHaveAccessibleDescription('Enter three characters. Use exactly three characters.')
      await expect(page.getByRole('alert')).toHaveText('Use exactly three characters.')
      await code.fill('abc')
      await expect(code).toHaveAttribute('aria-invalid', 'false')
      await expect(code).toHaveAccessibleDescription('Enter three characters.')
      await page.getByRole('button', {name: 'Focus code'}).click()
      await expect(code).toBeFocused()
      await page.getByRole('button', {name: 'Toggle editing'}).click()
      await expect(code).not.toBeEditable()
      await expect(code).toHaveValue('abc')
      await expect(page.getByLabel('Comment')).toHaveAccessibleDescription('Optional note.')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    },
    async reader() {
      await page.evaluate('window.audit.streams.at(-1).push("accepted")')
      await expect(page.getByTestId('observed')).toHaveText('{"first":"accepted"}')
      await page.getByRole('button', {name: 'Replace reader'}).click()
      await expect(page.getByTestId('observed')).toHaveText('null', {timeout: 1000})
      await page.evaluate('window.audit.streams.at(-1).push("replacement")')
      await expect(page.getByTestId('observed')).toHaveText('{"second":"replacement"}')
    },
    async appearance() {
      await page.getByRole('button', {name: 'Dark', exact: true}).click()
      await page.getByRole('button', {name: 'Light', exact: true}).click()
      await expect(page.getByTestId('mode')).toHaveText('light')
      const initial = await page.evaluate('window.audit.writes.splice(0).reverse().map(item => {item.finish(); return item.value})')
      // A serial owner admits its second write after the first settles.
      await page.evaluate('window.audit.writes.splice(0).forEach(item => item.finish())')
      expect(initial).toEqual(['dark'])
      expect(await page.evaluate('window.audit.stored')).toBe('light')
    },
  })) {
    try {await run(); results.push({name, status: 'passed'})}
    catch (error) {results.push({name, status: 'failed', error: String(error)})}
  }
  await page.screenshot({path: join(directory, 'fields.png')})
  await writeFile(join(directory, 'report.json'), JSON.stringify({results, errors}, null, 2))
  if (errors.length || results.some(result => result.status !== 'passed')) throw new Error('Client foundation witness failed; see ' + directory)
} finally {await browser.close(); await assets.close()}
