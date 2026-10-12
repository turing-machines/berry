import {allAgents} from '../../tests/fixtures/client-navigation.ts'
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
import {Memory, reference} from '../../machine/memory/memory.ts'
import {exportBundle, importBundle} from '../../machine/memory/bundle.ts'
import {buildDirectory} from '../../adapters/workspace/directory.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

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
    const executablePath = typeof context.input.chromium === 'string' ? context.input.chromium : chromium.executablePath()
    await context.evidence.json('browser-identity', {digest: createHash('sha256').update(await readFile(executablePath)).digest('hex')})
    const browser = await chromium.launch({headless: true, executablePath})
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
    await writeFile(declaration, "packages:\n  berry/vault:\n    version: \"1\"\n  berry/openrouter:\n    version: \"2\"\ncapabilities:\n  - machine.state.read\nentry: null\npermissions: []\nlimits:\n  calls: 4\n  steps: 8\n  concurrency: 1\n  timeout: 10000\n")
    const assemblyBytes = await buildAssembly(declaration)
    let owner: HostComponents | undefined, host: Host | undefined, api: Api | undefined
    let connection: {url: string; token: string} | undefined
    const close = async () => {await host?.close(); await owner?.close(); host = undefined; owner = undefined; api = undefined}
    context.defer('machine', close)
    const open = async () => {
      owner = await new HostComponents({workspace: context.workspace, state: join(context.directory, 'machine.sqlite'), environment: {},
        credentials: [{component: 'openrouter', name: 'imported.openrouter', destination: 'model:openrouter', value: 'controlled-original-import'}]},
        undefined, {packages: [{package: 'berry/vault@1'}, {package: 'berry/openrouter@2'}], capabilities: ['machine.state.read']}, undefined, undefined, undefined, context.log).open()
      const {machine, assembly} = await openAssembly(join(context.directory, 'machine.sqlite'), assemblyBytes, owner, {}, async () => {throw new Error('Unexpected inference')}, owner.code, undefined, undefined, undefined, context.log)
      const token = randomBytes(32).toString('hex')
      host = new Host(machine, {entry: assembly.entry, limits: assembly.limits, token, clientOrigin: assets.url}, new SystemClock(), owner.channels(machine), undefined, undefined, context.log)
      connection = {url: await host.listen(), token}; api = new Api(connection, fetch, 'poll', context.log)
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
      await page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await page.getByRole('button', {name: 'Disconnect', exact: true}).click()
    }
    const read = () => api!.resource('components', context.signal) as Promise<ComponentSnapshot>
    const wait = async (matches: (snapshot: ComponentSnapshot) => boolean) => {
      for (;;) {context.signal.throwIfAborted(); const value = await read(); if (matches(value)) return value; await page.waitForTimeout(100)}
    }
    const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: [], services: {}, capabilities: {},
      presentation: {name: 'Independent Audio Workspace', description: 'Controlled component with nested vendor settings.', publisher: 'Independent Vendor', version: '2.4', family: 'audio'},
      configuration: {type: 'object', properties: {network: {type: 'object', properties: {timeout: {type: 'number'}, secure: {type: 'boolean'}}, required: ['timeout', 'secure'], additionalProperties: false}, accounts: {type: 'array', minItems: 1, maxItems: 3, items: {type: 'object', properties: {
        name: {type: 'string'}, enabled: {type: 'boolean'}, channels: {type: 'integer', minimum: 1, maximum: 8}, quality: {type: 'string', enum: ['standard', 'studio']},
      }, required: ['name', 'enabled', 'channels', 'quality'], additionalProperties: false}}}, required: ['accounts'], additionalProperties: false},
      defaults: {network: {timeout: 30, secure: true}, accounts: [{name: 'Personal', enabled: true, channels: 2, quality: 'standard'}]}})
    const bytes = packageBundle(exportBundle(memory, root), {name: 'independent/audio', version: '2.4'})
    const file = join(context.directory, 'audio.bundle'); await writeFile(file, bytes)
    await open(); await connect()
    assert.deepEqual(await page.getByTestId('settings-tabs').getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), ['General', 'Components', 'Secrets', 'Account'])
    assert.equal(await page.getByRole('button', {name: 'API keys & credentials', exact: true}).count(), 0, 'Components has no duplicate secrets management page')
    const resourceObservation = (await read()).activation.bindings.find(item => item.id === 'vault')!
    assert.equal(resourceObservation.status, 'ready')
    const custody = resourceObservation.resources![0]!
    assert.equal(custody.component, 'vault')
    assert.deepEqual(custody.interfaces, [{name: 'berry.secret-store', version: 1}])
    await page.getByRole('button', {name: 'Configure vault', exact: true}).click()
    await page.getByRole('button', {name: 'Advanced', exact: true}).click()
    await page.getByText('Supplied resources', {exact: true}).waitFor()
    await page.getByText('berry.secret-store@1', {exact: false}).waitFor()
    await page.getByText('Scope: ' + custody.identity, {exact: false}).waitFor()
    await context.evidence.json('supplied-resource', resourceObservation)
    await context.evidence.save('supplied-resource.png', await page.screenshot({fullPage: true}), 'image/png')
    await page.getByRole('button', {name: 'Back to components', exact: true}).click()
    await page.getByRole('button', {name: 'Secrets', exact: true}).click()
    await page.getByText('OPENROUTER_API_KEY', {exact: true}).waitFor()
    assert.equal(await page.getByText('imported.openrouter', {exact: true}).count(), 0)
    const migrated = await api!.resource('secrets', context.signal) as SecretsSnapshot
    assert.equal(migrated.entries[0]!.name, 'OPENROUTER_API_KEY')
    assert.equal(migrated.entries[0]!.id, 'imported.openrouter')
    await context.evidence.save('migrated-secret.png', await page.screenshot({fullPage: true}), 'image/png')
    await page.getByRole('button', {name: 'Components', exact: true}).click()
    await page.getByRole('button', {name: 'Configure openrouter', exact: true}).click()
    await page.getByText('Saved key: OPENROUTER_API_KEY', {exact: true}).waitFor()
    await page.getByRole('button', {name: 'Add key', exact: true}).click()
    assert.equal(await page.getByLabel('Credential name', {exact: true}).inputValue(), 'OPENROUTER_API_KEY')
    await page.getByText('This name is already saved. Choose another name or replace the existing key.', {exact: true}).waitFor()
    await page.getByRole('button', {name: 'Cancel credential changes', exact: true}).click()
    await page.getByRole('button', {name: 'Secrets', exact: true}).click()
    await page.getByRole('button', {name: 'Replace credential OPENROUTER_API_KEY', exact: true}).click()
    assert.equal(await page.getByLabel('Credential name', {exact: true}).inputValue(), 'OPENROUTER_API_KEY')
    await page.getByLabel('Credential value', {exact: true}).fill('controlled-renamed-rotation')
    await page.getByLabel('Credential description', {exact: true}).fill('Rotated naming witness')
    await page.getByRole('button', {name: 'Replace stored credential', exact: true}).click()
    await page.getByRole('button', {name: 'Replace stored credential', exact: true}).waitFor({state: 'detached'})
    await page.getByText('Rotated naming witness', {exact: true}).waitFor()
    const rotated = await api!.resource('secrets', context.signal) as SecretsSnapshot
    assert.equal(rotated.entries.length, 1)
    assert.equal(rotated.entries[0]!.id, migrated.entries[0]!.id)
    assert.equal(rotated.entries[0]!.name, migrated.entries[0]!.name)
    assert.notEqual(rotated.entries[0]!.revision, migrated.entries[0]!.revision)
    await page.getByRole('button', {name: 'Remove credential OPENROUTER_API_KEY', exact: true}).click()
    await page.getByRole('button', {name: 'Confirm credential removal', exact: true}).click()
    await page.getByText('No secrets saved yet', {exact: true}).waitFor()
    assert.equal(await page.getByRole('button', {name: 'Back to components', exact: true}).count(), 0, 'Secrets is a machine settings tab')
    await page.getByRole('button', {name: 'Add credential', exact: true}).click()
    await page.getByLabel('Credential name', {exact: true}).fill('fixture.shared')
    const fixtureValue = 'controlled-settings-custody-value'
    await page.getByLabel('Credential value', {exact: true}).fill(fixtureValue)
    await page.getByRole('button', {name: 'Add item to Credential destinations', exact: true}).click()
    await page.getByLabel('Credential destinations 1', {exact: true}).fill('process')
    await page.getByRole('button', {name: 'Store credential', exact: true}).click()
    await page.getByText('fixture.shared', {exact: true}).waitFor()
    const secrets = await api!.resource('secrets', context.signal) as SecretsSnapshot
    assert.equal(secrets.entries[0]?.name, 'fixture.shared')
    assert.ok(!JSON.stringify(secrets).includes(fixtureValue))
    assert.equal('credentials' in await read(), false)
    await context.evidence.save('secrets-tab.png', await page.screenshot({fullPage: true}), 'image/png')
    await page.getByRole('button', {name: 'Replace credential fixture.shared', exact: true}).click()
    await api!.resource('secrets', context.signal, {action: 'replace', id: secrets.entries[0]!.id, revision: secrets.entries[0]!.revision, value: 'controlled-rotated-settings-value', uses: ['process'], hint: 'Rotated elsewhere'})
    await page.getByText('The store changed while this form was open. Reload before saving.', {exact: true}).waitFor()
    assert.equal(await page.getByRole('button', {name: 'Replace stored credential', exact: true}).isDisabled(), true)
    await page.getByRole('button', {name: 'Cancel credential changes', exact: true}).click()

    await page.getByRole('button', {name: 'Components', exact: true}).click()
    assert.equal(await page.getByRole('button', {name: 'Replace credential fixture.shared', exact: true}).count(), 0)
    await page.getByRole('button', {name: 'Secrets', exact: true}).click()
    await page.getByRole('button', {name: 'Remove credential fixture.shared', exact: true}).click()
    await page.getByRole('button', {name: 'Keep credential', exact: true}).click()
    await page.getByText('fixture.shared', {exact: true}).waitFor()
    await page.getByRole('button', {name: 'Remove credential fixture.shared', exact: true}).click()
    await page.getByRole('button', {name: 'Confirm credential removal', exact: true}).click()
    await page.getByText('No secrets saved yet', {exact: true}).waitFor()
    await page.getByRole('button', {name: 'Components', exact: true}).click()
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
    assert.equal(Object.hasOwn(pending.selections.find(record => record.id === 'audio')!.selection!.configuration! as object, 'network'), false, 'Editing an array does not copy an unrelated inherited object into overrides')
    await card.getByRole('textbox', {name: 'audio configuration network timeout', exact: true}).fill('31')
    await card.getByRole('textbox', {name: 'audio configuration network timeout', exact: true}).fill('30')
    await card.getByRole('button', {name: 'Save audio settings', exact: true}).click()
    await wait(snapshot => isDeepStrictEqual(snapshot.selections.find(record => record.id === 'audio')?.selection?.configuration, {...desired, network: {timeout: 30}}))
    await card.getByRole('button', {name: 'Unset timeout', exact: true}).click()
    await card.getByRole('button', {name: 'Unset network', exact: true}).click()
    await card.getByRole('button', {name: 'Save audio settings', exact: true}).click()
    await wait(snapshot => isDeepStrictEqual(snapshot.selections.find(record => record.id === 'audio')?.selection?.configuration, desired))

    const nextRoot = memory.put({...memory.get(root) as Record<string, Json>, defaults: {
      network: {timeout: 90, secure: false}, accounts: [{name: 'New package default', enabled: false, channels: 1, quality: 'standard'}]}})
    const nextBytes = packageBundle(exportBundle(memory, nextRoot), {name: 'independent/audio', version: '2.5'})
    const nextFile = join(context.directory, 'audio-next.bundle'); await writeFile(nextFile, nextBytes)
    await api!.resource('components', context.signal, {action: 'acquire', source: nextFile, integrity: 'sha256:' + createHash('sha256').update(nextBytes).digest('hex')})
    const nextPackage = (await read()).packages.find(pkg => pkg.id === 'independent/audio' && pkg.presentation?.version === '2.4' && pkg.revision !== pending.selections.find(record => record.id === 'audio')!.selection!.package.revision)!
    await card.getByRole('button', {name: 'Advanced', exact: true}).click()
    await card.getByRole('button', {name: `Choose revision ${nextPackage.revision}`, exact: true}).click()
    await card.getByRole('button', {name: 'Update audio', exact: true}).click()
    await wait(snapshot => snapshot.selections.find(record => record.id === 'audio')?.selection?.package.revision === nextPackage.revision)
    assert.equal(await card.getByRole('textbox', {name: 'audio configuration network timeout', exact: true}).inputValue(), '90', 'Inherited fields follow an explicitly selected package update')
    assert.equal(await card.getByRole('textbox', {name: 'audio configuration accounts 1 name', exact: true}).inputValue(), 'Studio', 'Explicit array overrides survive the update')
    assert.deepEqual((await read()).selections.find(record => record.id === 'audio')!.selection!.configuration, desired)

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
    // A real independent implementation changes its operation contract. Two
    // applications share it; only an explicitly reviewed application is updated.
    const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false,
      blob: Buffer.from(`import {Component} from './berry-sdk.mjs';
export default class Reader extends Component {
  constructor(host, record) {super(record.id); this.label = record.selection.configuration.label;}
  start() {return {bindings: [{id: 'independent.read', version: this.label, tool: {
    definition: {name: 'independent.read', description: 'Observe the independently configured reader'},
    execute: async () => ({isError: false, content: this.label})}}]};}
}`).toString('base64')}}]})
    const content = importBundle(program), module = content.memory.put({implementation: 'host-module-v1', program: reference(content.root), entry: 'entry.mjs',
      dependencies: [], capabilities: ['independent.read'], presentation: {name: 'Independent Reader', description: 'Controlled resource update witness', publisher: 'Independent Vendor', version: '1', family: 'data'},
      configuration: {type: 'object', properties: {label: {type: 'string'}}, required: ['label'], additionalProperties: false}, defaults: {label: 'before'}})
    const moduleBytes = packageBundle(exportBundle(content.memory, module), {name: 'independent/reader', version: '1'}), modulePath = join(context.directory, 'reader.bundle')
    await writeFile(modulePath, moduleBytes)
    const acquired = await api!.resource('components', context.signal, {action: 'acquire', source: modulePath, integrity: 'sha256:' + createHash('sha256').update(moduleBytes).digest('hex')}) as {package: {id: string; revision: string}}
    await api!.resource('components', context.signal, {id: 'reader', version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision, enabled: true, trusted: true}})
    const permission = (await read()).permissions.selected
    await api!.resource('components', context.signal, {action: 'permissions', version: permission.version, permissions: [...permission.permissions, 'independent.read']})
    await disconnect(); await close(); await open(); await connect()
    const source = packageBundle(buildComposition([{path: 'reader.md', content: '---\nname: reader\ndescription: Inspect independently provided data\nlanguage: javascript\ntools: [independent.read]\n---\nexport default (_, tools) => tools["independent.read"]()\n'}], null, ['reader'], ['independent.read']),
      {name: 'fixture/component-reader', version: 'one'}, {reader: {title: 'reader', description: 'Inspect independently provided data', entry: 'reader'}})
    const sourceRoot = await api!.admit(source, context.signal), prepared = await api!.prepare(sourceRoot, ['independent.read'], context.signal)
    const first = await api!.selectInstallation('first-reader', 0, prepared.root, context.signal)
    const second = await api!.selectInstallation('second-reader', 0, prepared.root, context.signal)
    const execute = async (root: string, request: string) => {
      const id = await api!.invoke(root, 'reader', request, context.signal)
      for (;;) {context.signal.throwIfAborted(); const execution = await api!.inspect(id, context.signal); if (execution.outcome) return {id, outcome: execution.outcome}; await page.waitForTimeout(100)}
    }
    const original = await execute(prepared.root, 'before-resource-update')
    assert.deepEqual(original.outcome, {status: 'completed', content: 'before'})
    await page.getByRole('button', {name: 'Configure reader', exact: true}).click()
    await page.getByRole('textbox', {name: 'reader configuration label', exact: true}).fill('after')
    await page.getByRole('button', {name: 'Save reader settings', exact: true}).click()
    await page.getByText('Review component change', {exact: true}).waitFor()
    assert.equal((await read()).selections.find(item => item.id === 'reader')!.selection!.configuration, undefined, 'Review has not changed the component')
    await page.getByRole('button', {name: 'Confirm component change', exact: true}).click()
    await wait(value => isDeepStrictEqual(value.selections.find(item => item.id === 'reader')?.selection?.configuration, {label: 'after'}))
    await disconnect(); await close(); await open(); await connect()
    assert.equal((await api!.preparations(context.signal)).find(item => item.root === prepared.root)!.available, false)
    await allAgents(page)
    await page.getByRole('button', {name: 'Manage reader', exact: true}).first().click()
    await page.getByRole('button', {name: 'Review resource update for reader', exact: true}).first().click()
    await page.getByText('Review updated setup', {exact: true}).waitFor()
    assert.deepEqual(await api!.installations(context.signal), [first, second], 'Review does not silently select the new preparation')
    await page.getByRole('button', {name: 'Use updated resources for reader', exact: true}).click()
    await page.getByText('Setup updated. Start new work to use it. Earlier conversations are saved.', {exact: true}).waitFor()
    const updated = (await api!.installations(context.signal)).find(item => item.id === first.id)!
    assert.notEqual(updated.preparation, prepared.root)
    assert.deepEqual((await execute(updated.preparation!, 'after-resource-update')).outcome, {status: 'completed', content: 'after'})
    assert.deepEqual((await api!.installations(context.signal)).find(item => item.id === second.id), second)
    assert.deepEqual((await api!.inspect(original.id, context.signal)).outcome, original.outcome)
    await context.evidence.json('resource-update', {first, second, updated, original, retained: (await api!.preparations(context.signal)).map(item => ({root: item.root, available: item.available}))})
    await context.evidence.save('resource-update.png', await page.screenshot({fullPage: true}), 'image/png')
    assert.deepEqual(errors, [])
    await context.evidence.save('removed', Buffer.from(JSON.stringify(removed)), 'application/json')
    await context.evidence.json('result', {installed: true, nestedSettings: desired, applied: true, removed: true, secretNames: true, resourceUpdate: true, suppliedResources: true, progressiveDisclosure: true, search: true, draftPreserved: true, removalConfirmed: true, narrowLayout: true, inferenceCalls: 0})
  },
  graders: [{id: 'component-settings', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{installed: boolean; applied: boolean; removed: boolean; secretNames: boolean; resourceUpdate: boolean; suppliedResources: boolean; inferenceCalls: number}>('result')
    const errors = await evidence.json<string[]>('page-errors')
    return {status: result.installed && result.applied && result.removed && result.secretNames && result.resourceUpdate && result.suppliedResources && result.inferenceCalls === 0 && errors.length === 0 ? 'pass' : 'fail',
      explanation: 'The actual web client manages an independent package and typed nested settings across reopening. This is not native Windows acceptance or live provider quality.',
      evidence: ['result', 'pending', 'applied', 'removed', 'resource-update', 'resource-update.png', 'supplied-resource', 'supplied-resource.png', 'migrated-secret.png', 'page-errors', 'settings.png', 'component-detail.png', 'components-light.png', 'components-dark.png', 'components-narrow.png', 'history.bundle']}
  }}],
})
