import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {writeFile, cp, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomBytes, createHash} from 'node:crypto'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {HostComponents} from '../../composition/components.ts'
import {Host} from '../../composition/host.ts'
import {buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Api} from '../../clients/shared/api.ts'
import {Memory} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import {packageBundle} from '../../machine/package.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'

export default scenario({id: 'component-settings', version: '1', boundary: 'contract', modelMode: 'none', timeoutMs: 180000,
  description: 'The web client renders independent package metadata and nested settings, installs, edits, applies and removes an exact component in an isolated machine.',
  evidenceBytes: 33554432,
  async run(context) {
    const buildRoot = join(context.directory, 'client-source')
    await cp(process.cwd(), buildRoot, {recursive: true, verbatimSymlinks: true})
    const build = await ProcessDriver.start(context, 'client-build', 'npm', ['--prefix', buildRoot, 'run', 'client:build'])
    assert.equal((await build.wait(context.signal)).code, 0)
    const {serveAssets} = await import(new URL('../../clients/desktop/assets.mjs', import.meta.url).href)
    const assets = await serveAssets(join(buildRoot, 'clients/app/dist'), 0)
    context.defer('assets', () => assets.close())
    if (typeof context.input.chromium === 'string') await context.evidence.json('browser-identity', {digest: createHash('sha256').update(await readFile(context.input.chromium)).digest('hex')})
    const browser = await chromium.launch({headless: true, ...(typeof context.input.chromium === 'string' ? {executablePath: context.input.chromium} : {})})
    context.defer('browser', () => browser.close())
    const profile = await browser.newContext({viewport: {width: 1200, height: 1000}}), page = await profile.newPage()
    page.setDefaultTimeout(15000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    context.collect('browser-evidence', async () => {
      await context.evidence.json('page-errors', errors)
      await context.evidence.save('settings.png', await page.screenshot({fullPage: true}), 'image/png')
    })
    const declaration = join(context.directory, 'assembly.yaml')
    await writeFile(declaration, 'capabilities: [word-count]\nentry: null\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}\n')
    const assemblyBytes = await buildAssembly(declaration)
    let owner: HostComponents | undefined, host: Host | undefined, api: Api | undefined
    let connection: {url: string; token: string} | undefined
    const close = async () => {await host?.close(); await owner?.close(); host = undefined; owner = undefined; api = undefined}
    context.defer('machine', close)
    const open = async () => {
      owner = await new HostComponents({workspace: context.workspace, state: join(context.directory, 'machine.sqlite'), environment: {}}, undefined, {packages: [], capabilities: ['word-count']}).open()
      const {machine, assembly} = await openAssembly(join(context.directory, 'machine.sqlite'), assemblyBytes, owner, {}, async () => {throw new Error('Unexpected inference')}, owner.code)
      const token = randomBytes(32).toString('hex')
      host = new Host(machine, {entry: assembly.entry, limits: assembly.limits, token, clientOrigin: assets.url}, new SystemClock(), owner.resources(machine))
      connection = {url: await host.listen(), token}; api = new Api(connection, fetch, 'poll')
    }
    context.collect('history', async signal => {if (api) await context.evidence.save('history.bundle', api.export(undefined, signal), 'application/json')})
    const connect = async () => {
      await page.goto(assets.url)
      await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(connection!.url)
      await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(connection!.token)
      await page.getByRole('button', {name: 'Connect', exact: true}).click()
      await page.getByRole('button', {name: 'Settings', exact: true}).click()
      await page.getByRole('button', {name: 'Components', exact: true}).click()
    }
    const disconnect = async () => {
      await page.getByRole('button', {name: 'General', exact: true}).click()
      await page.getByRole('button', {name: 'Disconnect', exact: true}).click()
    }
    const read = () => api!.resource('components', context.signal) as Promise<ComponentSnapshot>
    const wait = async (matches: (snapshot: ComponentSnapshot) => boolean) => {
      for (;;) {context.signal.throwIfAborted(); const value = await read(); if (matches(value)) return value; await page.waitForTimeout(100)}
    }
    const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: [], services: {}, capabilities: {},
      presentation: {name: 'Independent Audio Workspace', description: 'Controlled component with nested vendor settings.', publisher: 'Independent Vendor', version: '2.4', family: 'audio'},
      configuration: {type: 'object', properties: {accounts: {type: 'array', minItems: 1, maxItems: 3, items: {type: 'object', properties: {
        name: {type: 'string'}, enabled: {type: 'boolean'}, channels: {type: 'integer', minimum: 1, maximum: 8}, quality: {type: 'string', enum: ['standard', 'studio']},
      }, required: ['name', 'enabled', 'channels', 'quality'], additionalProperties: false}}}, required: ['accounts'], additionalProperties: false},
      defaults: {accounts: [{name: 'Personal', enabled: true, channels: 2, quality: 'standard'}]}})
    const bytes = packageBundle(exportBundle(memory, root), {name: 'independent/audio', version: '2.4'})
    const file = join(context.directory, 'audio.bundle'); await writeFile(file, bytes)
    await open(); await connect()
    await page.getByRole('button', {name: 'Add component', exact: true}).waitFor()
    assert.equal(await page.getByRole('textbox', {name: 'Component package source', exact: true}).count(), 0, 'Package import is hidden from the installed overview')
    assert.equal(await page.getByRole('textbox', {name: 'Credential name', exact: true}).count(), 0, 'Credential editing is hidden from the installed overview')
    await page.getByRole('button', {name: 'Add component', exact: true}).click()
    await page.getByRole('textbox', {name: 'Component package source', exact: true}).fill(file)
    await page.getByRole('textbox', {name: 'Component package integrity', exact: true}).fill('sha256:' + createHash('sha256').update(bytes).digest('hex'))
    await page.getByRole('button', {name: 'Import package', exact: true}).click()
    await wait(snapshot => snapshot.packages.some(pkg => pkg.id === 'independent/audio'))
    await page.getByRole('button', {name: 'Install audio', exact: true}).click()
    await wait(snapshot => snapshot.selections.some(record => record.id === 'audio' && record.selection))
    const card = page.getByTestId('component-audio').first()
    await card.getByText('Independent Audio Workspace', {exact: true}).waitFor()
    await card.getByRole('button', {name: 'Save audio settings', exact: true}).waitFor()
    assert.equal(await card.getByText('Capabilities:', {exact: false}).count(), 0, 'Technical details are collapsed')
    await page.getByRole('button', {name: 'Back to components', exact: true}).click()
    await page.getByRole('button', {name: 'Configure audio', exact: true}).waitFor()
    assert.equal(await page.getByRole('textbox', {name: 'audio configuration accounts 1 name', exact: true}).count(), 0, 'Installed cards do not mount configuration forms')
    await page.getByRole('textbox', {name: 'Search installed components', exact: true}).fill('missing component')
    await page.getByText('No matching components', {exact: true}).waitFor()
    await page.getByRole('button', {name: 'Show all components', exact: true}).click()
    await page.getByRole('button', {name: 'Configure audio', exact: true}).click()
    await card.getByRole('textbox', {name: 'audio configuration accounts 1 name', exact: true}).fill('Unsaved draft')
    await page.getByRole('button', {name: 'Back to components', exact: true}).click()
    await page.getByRole('button', {name: 'Keep editing', exact: true}).click()
    assert.equal(await card.getByRole('textbox', {name: 'audio configuration accounts 1 name', exact: true}).inputValue(), 'Unsaved draft')
    await card.getByRole('button', {name: 'Cancel audio changes', exact: true}).click()
    await card.getByRole('textbox', {name: 'audio configuration accounts 1 name', exact: true}).fill('Studio')
    await card.getByRole('textbox', {name: 'audio configuration accounts 1 channels', exact: true}).fill('6')
    await card.getByRole('button', {name: 'studio', exact: true}).click()
    await card.getByRole('button', {name: 'Save audio settings', exact: true}).click()
    const desired = {accounts: [{name: 'Studio', enabled: true, channels: 6, quality: 'studio'}]}
    const pending = await wait(snapshot => isDeepStrictEqual(snapshot.selections.find(record => record.id === 'audio')?.selection?.configuration, desired))
    assert.equal(await card.getByRole('textbox', {name: 'audio configuration accounts 1 name', exact: true}).inputValue(), 'Studio', 'Saved values stay visible while the subscription catches up')
    // Preserve schema property names (including "secret") as protocol data.
    // Binary evidence is still scanned for actual credentials by the evaluator.
    await context.evidence.save('pending', Buffer.from(JSON.stringify(pending)), 'application/json')
    await page.getByRole('button', {name: 'Back to components', exact: true}).click()
    await page.getByRole('button', {name: 'Configure audio', exact: true}).click()
    assert.equal(await card.getByRole('textbox', {name: 'audio configuration accounts 1 name', exact: true}).inputValue(), 'Studio', 'Reopening settings preserves the acknowledged values')
    await context.evidence.save('component-detail.png', await page.screenshot({fullPage: true}), 'image/png')
    // These installations exercise real generic package presentation and status,
    // without opening a browser, calling a model or sending correspondence.
    for (const id of ['web', 'mail', 'anthropic']) {
      const pkg = (await read()).packages.find(item => item.id === id)!
      await api!.resource('components', context.signal, {id, version: 0, selection: {package: pkg.id, revision: pkg.revision, enabled: id !== 'mail'}})
    }
    await disconnect()
    await close(); await open(); await connect()
    const applied = await read()
    assert.equal(applied.activation.bindings.find(record => record.id === 'audio')?.status, 'ready')
    assert.deepEqual(applied.selections.find(record => record.id === 'audio')!.selection!.configuration, desired)
    await context.evidence.save('applied', Buffer.from(JSON.stringify(applied)), 'application/json')
    await page.getByRole('button', {name: 'Configure web', exact: true}).waitFor()
    await context.evidence.save('components-light.png', await page.screenshot({fullPage: true}), 'image/png')
    await page.getByRole('button', {name: 'Disabled', exact: true}).click()
    await page.getByRole('button', {name: 'Configure mail', exact: true}).waitFor()
    assert.equal(await page.getByRole('button', {name: 'Configure audio', exact: true}).count(), 0)
    await page.getByRole('button', {name: 'All', exact: true}).click()
    await page.getByRole('button', {name: 'General', exact: true}).click()
    await page.getByRole('button', {name: 'Dark', exact: true}).click()
    await page.getByRole('button', {name: 'Components', exact: true}).click()
    await page.getByRole('button', {name: 'Configure audio', exact: true}).waitFor()
    await context.evidence.save('components-dark.png', await page.screenshot({fullPage: true}), 'image/png')
    await page.setViewportSize({width: 540, height: 900})
    await context.evidence.save('components-narrow.png', await page.screenshot({fullPage: true}), 'image/png')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'Narrow overview does not overflow horizontally')
    await page.setViewportSize({width: 1200, height: 1000})
    await page.getByRole('button', {name: 'Configure audio', exact: true}).click()
    await page.getByRole('button', {name: 'Remove component audio', exact: true}).click()
    assert.ok((await read()).selections.find(record => record.id === 'audio')!.selection, 'Removal requires a separate confirmation')
    await page.getByRole('button', {name: 'Keep component', exact: true}).click()
    await page.getByRole('button', {name: 'Remove component audio', exact: true}).click()
    await page.getByRole('button', {name: 'Confirm removal', exact: true}).click()
    await wait(snapshot => snapshot.selections.find(record => record.id === 'audio')?.selection === null)
    await page.getByRole('button', {name: 'Configure audio', exact: true}).waitFor({state: 'detached'})
    await disconnect()
    await close(); await open(); await connect()
    const removed = await read()
    assert.equal(removed.selections.find(record => record.id === 'audio')!.selection, null)
    assert.equal((await api!.info(context.signal)).agents.length, 0)
    assert.deepEqual(errors, [])
    await context.evidence.save('removed', Buffer.from(JSON.stringify(removed)), 'application/json')
    await context.evidence.json('result', {installed: true, nestedSettings: desired, applied: true, removed: true, progressiveDisclosure: true, search: true, draftPreserved: true, removalConfirmed: true, narrowLayout: true, inferenceCalls: 0})
  },
  graders: [{id: 'component-settings', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{installed: boolean; applied: boolean; removed: boolean; inferenceCalls: number}>('result')
    const errors = await evidence.json<string[]>('page-errors')
    return {status: result.installed && result.applied && result.removed && result.inferenceCalls === 0 && errors.length === 0 ? 'pass' : 'fail',
      explanation: 'The actual web client manages an independent package and typed nested settings across reopening. This is not native Windows acceptance or live provider quality.',
      evidence: ['result', 'pending', 'applied', 'removed', 'page-errors', 'settings.png', 'component-detail.png', 'components-light.png', 'components-dark.png', 'components-narrow.png', 'history.bundle']}
  }}],
})
