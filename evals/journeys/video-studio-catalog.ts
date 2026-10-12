import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents, settings} from '../../tests/fixtures/client-navigation.ts'
import {videoStudioConnections} from '../../scripts/video-studio-package.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFile} from 'node:fs/promises'

export default async function run(session: DesktopSession) {
  let page = session.page
  const {expect, signal} = session
  await session.connectLocal()
  let api = session.api
  const capture = async (name: string) => {
    await allAgents(page)
    await page.getByRole('button', {name: 'Install a bundle', exact: true}).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Included with this machine', {exact: true})).toBeVisible()
    await dialog.getByRole('button', {name: 'example/video-studio@1', exact: true}).click()
    await expect(dialog.getByText('Video Studio', {exact: true})).toBeVisible()
    await expect(dialog.getByText('Connections', {exact: true})).toBeVisible()
    await expect(dialog.getByText('Installation needs attention.', {exact: true})).toHaveCount(0)
    const configuration = await api.resource('configuration', signal) as {bundles: string[]}
    assert.ok(configuration.bundles.includes('example/video-studio@1'))
    const root = await api.resource('configuration', signal, {action: 'capture', package: 'example/video-studio@1'}) as {root: string}
    const inspection = await api.inspectBundle(root.root, signal)
    assert.equal(inspection.package.agents!['video-studio']!.title, 'Video Studio')
    assert.ok(!(await api.targets(signal)).some(target => target.id === 'video.image'))
    await session.evidence.save(name + '.png', await page.screenshot(), 'image/png')
    await dialog.getByRole('button', {name: 'Discard proposal', exact: true}).click()
    await dialog.getByRole('button', {name: 'Close install a bundle', exact: true}).click()
    return {root: root.root, requirements: inspection.requirements!.map(item => item.name)}
  }
  const first = await capture('catalog')
  // Configure real independent components with inert, isolated credentials.
  // Opening the conversation stays below model/media dispatch. This tests the
  // packaged machine's own Reset, not a replacement evaluator backend.
  let components = await api.resource('components', signal) as ComponentSnapshot
  const custody = await api.resource('secrets', signal) as SecretsSnapshot
  const vault = custody.stores.find(item => item.id === 'vault')!
  await api.resource('secrets', signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'reset-evaluation', value: 'controlled-unused-reset-key', uses: ['model:openrouter', 'model:gemini-media'], hint: 'Unused isolated reset witness'})
  const router = components.selections.find(item => item.id === 'openrouter')!
  await api.resource('components', signal, {id: router.id, version: router.version,
    selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'reset-evaluation'}}})
  for (const [id, selection] of [
    ['files', {package: 'files', revision: components.packages.find(item => item.id === 'files')!.revision, enabled: true}],
    ['gemini-media', {package: 'gemini-media', revision: components.packages.find(item => item.id === 'gemini-media')!.revision, enabled: true, configuration: {secret: 'reset-evaluation'}}],
    ['ffmpeg', {package: 'ffmpeg', revision: components.packages.find(item => item.id === 'ffmpeg')!.revision, enabled: true, dependencies: {computer: 'computer'}, configuration: {ffmpeg: process.execPath, ffprobe: process.execPath}}],
  ] as const) await api.resource('components', signal, {id, version: components.selections.find(item => item.id === id)?.version ?? 0, selection})
  // Model connections appear after the credential-owning provider is opened.
  // Package declarations alone do not supply callable media resources.
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  page = session.page; api = session.api
  components = await api.resource('components', signal) as ComponentSnapshot
  const permissions = [...new Set([...components.permissions.selected.permissions, "files.read", modelDefaults.classification, ...Object.values(videoStudioConnections)])]
  await api.resource('components', signal, {action: 'permissions', version: components.permissions.selected.version, permissions})
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  page = session.page; api = session.api
  const prepared = await api.prepare(first.root, permissions, signal, videoStudioConnections)
  await api.selectInstallation('video-studio', 0, prepared.root, signal)
  const selectionsBefore = await api.installations(signal)
  const removed = selectionsBefore.find(item => item.id === 'agent-builder')!
  assert.ok(removed)
  await api.selectInstallation(removed.id, removed.version, null, signal)
  const configurationBefore = await api.resource('configuration', signal) as {configuration: unknown}
  await allAgents(page)
  await page.getByRole('button', {name: 'Open Video Studio', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Discard this draft on reset')
  const oldInstances = await api.instances(signal)
  assert.ok(oldInstances.some(item => item.title === 'Video Studio'))
  await session.evidence.save('before-reset.png', await page.screenshot(), 'image/png')
  const before = await api.info(signal)
  const usageBefore = await api.resource('usage', signal) as {completed: number; unknown: number; outstanding: number}
  assert.equal(usageBefore.completed, 0); assert.equal(usageBefore.unknown, 0)
  // Reproduce a process whose backend/connection has been lost: Reset receives
  // only the original owner's private journal, never this evaluator's handle.
  // Use the candidate's own native implementation and this disposable profile.
  const runtime = await session.app.evaluate(() => (process as NodeJS.Process & {resourcesPath: string}).resourcesPath)
  const {LocalComputerResource} = await import(pathToFileURL(join(runtime, 'runtime/host/components/computer/resource.ts')).href)
  const {SystemClock} = await import(pathToFileURL(join(runtime, 'runtime/host/adapters/clock/system.ts')).href)
  const marker = join(session.profile, 'reset-process-starts')
  const environment = Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'PATH'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const computer = new LocalComputerResource('reset-fixture', environment, new SystemClock(), undefined, undefined,
    join(session.profile, 'machine/machine.sqlite.processes'))
  const original = await computer.own('reset-fixture', {command: process.execPath, cwd: session.workspace, timeout: 120000, bytes: 4096,
    args: ['-e', 'require("node:fs").appendFileSync(process.argv[1],"once\\n");setInterval(()=>{},1000)', marker]})
  try {
  await session.wait(() => readFile(marker, 'utf8').catch(() => ''), value => value === 'once\n')
  await settings(page)
  await page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const resetStarted = Date.now()
  await page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  await session.wait(async () => {
    try {return (await api.info(signal)).generation} catch {return before.generation}
  }, generation => generation > before.generation)
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  // Reset publishes the new generation before the reopened host and Home have
  // finished attaching. Wait for editable Home before navigating away from it.
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  const resetReadyMs = Date.now() - resetStarted
  await original.done
  assert.equal(original.cleanupFailure, undefined)
  assert.equal((await original.read()).state, 'exited')
  assert.equal(await readFile(marker, 'utf8'), 'once\n', 'Reset must stop the original process without launching it again')
  const after = await api.info(signal)
  const configurationAfter = await api.resource('configuration', signal) as {configuration: unknown}
  assert.deepEqual(configurationAfter.configuration, configurationBefore.configuration)
  const selectedAfter = await api.installations(signal)
  assert.equal(selectedAfter.find(item => item.id === 'video-studio')?.preparation, prepared.root)
  assert.equal(selectedAfter.find(item => item.id === removed.id)?.root, null)
  assert.ok(!(await api.instances(signal)).some(item => oldInstances.some(old => old.id === item.id)))
  await allAgents(page)
  await expect(page.getByRole('button', {name: 'Open Agent Builder', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Open Video Studio', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
  await expect(page.getByRole('button', {name: 'Interface', exact: true})).toBeVisible()
  await expect(page.frameLocator('#workspace-dock iframe').getByText('No project yet. Describe the film you want in the conversation.', {exact: true})).toBeVisible()
  await session.evidence.save('after-reset.png', await page.screenshot(), 'image/png')
  const second = await capture('catalog-after-reset')
  const usageAfter = await api.resource('usage', signal) as {completed: number; unknown: number; outstanding: number}
  assert.equal(usageAfter.completed, 0); assert.equal(usageAfter.unknown, 0); assert.equal(usageAfter.outstanding, 0)
  assert.equal(first.root, second.root)
  await session.evidence.json('result', {before: first.root, after: second.root, reset: after.generation > before.generation,
    sameMachine: before.machineId === after.machineId, noGeneration: true, requirements: second.requirements, resetReadyMs, originalProcessStopped: true,
    configurationExact: true, agentAvailable: true, conversationEditable: true, removedAgentAbsent: true, oldWorkErased: true})
  } finally {await original.stop().catch(() => {}); await original.done.catch(() => {})}
}
