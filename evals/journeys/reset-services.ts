import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir, stat, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import type {Service} from '../../machine/services.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import type {Account} from '../../server/account.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  const custody = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  const vault = custody.stores.find(item => item.id === 'vault')!, router = components.selections.find(item => item.id === 'openrouter')!
  await session.api.resource('secrets', session.signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'reset-services', value: 'unused-controlled-reset-key', uses: ['model:openrouter'], hint: 'Unused reset lifecycle witness'})
  await session.api.resource('components', session.signal, {id: router.id, version: router.version,
    selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'reset-services'}}})
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  const {signal, expect} = session
  const grants = ['machine.service.start']
  const source = `---\nname: reset_service\ndescription: Finite reset cleanup witness.\nlanguage: javascript\ninput: {type: object}\noutput: {type: object}\ntools: [machine.service.start]\n---\nexport default (input, tools) => tools['machine.service.start'](input)`
  const root = (await session.api.prepare(await session.api.admit(buildComposition([{path: 'reset_service.md', content: source}], 'reset_service', [], grants), signal), grants, signal)).root
  const execution = await session.api.invoke(root, 'reset_service', 'reset-service-1', signal,
    {name: 'Finite reset witness', command: process.execPath, args: ['-e', 'setTimeout(()=>console.log("completed once"),250)'], restore: false})
  const completed = await session.wait(() => session.api.inspect(execution, signal), item => item.outcome !== null)
  assert.equal(completed.outcome!.status, 'completed')
  const service = completed.outcome!.content as unknown as Service
  const services = async () => (await session.api.resource('services', signal) as {items: Service[]}).items
  await session.wait(services, items => items.find(item => item.id === service.id)?.status === 'completed')
  await session.evidence.save('before-fault.bundle', Buffer.concat(await Array.fromAsync(session.api.export(undefined, signal))), 'application/json')
  const machine = join(session.profile, 'machine'), store = join(machine, 'machine.sqlite')
  const owner = join(store + '.processes', address(service.id).slice(7)), journalPath = join(owner, 'journal.json')
  const original = JSON.parse(await readFile(journalPath, 'utf8'))
  assert.equal(original.finished, true); assert.equal(original.observation.state, 'exited')
  await session.wait(async () => {
    try {await fetch(`http://127.0.0.1:${original.port}/`, {signal: AbortSignal.timeout(500)}); return false}
    catch {return true}
  }, Boolean)
  await session.close()
  // Controlled lost-terminal-receipt fault in this disposable profile only.
  // The actual process has exited and its endpoint has retired; no live work
  // is killed, no unknown operation is replayed and no user profile is touched.
  const history = await History.open(new FileStore(store), () => assert.fail('Existing identity required'))
  try {
    const state = new State(history), saved = await state.get('machine.services', 'entries')
    const entries = (saved.value as unknown as Service[]).map(item => item.id === service.id
      ? {...item, status: 'running', desired: 'running'} : item)
    await state.set('machine.services', 'entries', saved.version, entries as unknown as Json)
  } finally {await history.close()}
  const uncertain = {...original, finished: false, observation: {...original.observation, state: 'running', exitCode: null}}
  await writeFile(journalPath, JSON.stringify(uncertain))
  await session.evidence.json('fault', {service: service.id, kind: 'lost-terminal-receipt', physicallyExited: true,
    originalDigest: createHash('sha256').update(JSON.stringify(original)).digest('hex')})
  await session.launch(undefined, {credentials: false}); await session.attachLocal(false)
  await session.wait(services, items => items.find(item => item.id === service.id)?.status === 'unknown')
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Draft that Reset must erase')
  const connectedAccount = () => session.wait(() => session.api.resource('account', signal) as Promise<Account & {enrollmentId: string; revision: string}>,
    value => value.phase === 'connected' && !!value.access && !value.busy)
  const before = await session.api.info(signal), account = await connectedAccount()
  const selectedAgents = before.agents.map(agent => ({id: agent.id, target: agent.target, preparation: agent.selection?.preparation}))
  assert.ok(selectedAgents.length > 0, 'The reset witness must have configured agents')
  assert.ok(before.agents.every(agent => agent.available), 'Every configured agent must be available before the reset witness')
  const nativeTargets = (await session.api.targets(signal)).filter(target => /^(windows-audio|ffmpeg)\./.test(target.id))
  assert.ok(nativeTargets.some(target => target.id === 'windows-audio.capture'), 'The original failing audio binding must be present')
  const configuration = await session.api.resource('components', signal) as ComponentSnapshot
  const secrets = await session.api.resource('secrets', signal) as SecretsSnapshot
  const initialWorkspace = (await readdir(join(machine, 'workspace'))).sort()
  const counts = () => ({signins: session.account.state.signins, logouts: session.account.state.logouts, rotations: session.account.state.rotations})
  const auth = counts()
  await mkdir(join(machine, 'workspace', 'discard'), {recursive: true})
  await writeFile(join(machine, 'workspace', 'discard', 'private.txt'), 'private reset witness')
  await session.evidence.save('before-reset.bundle', Buffer.concat(await Array.fromAsync(session.api.export(undefined, signal))), 'application/json')
  const durations: number[] = []
  for (let round = 0; round < 2; round++) {
    const generation = (await session.api.info(signal)).generation
    await settings(session.page)
    await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
    await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
    const started = Date.now()
    await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
    await expect(session.page.getByRole('progressbar', {name: 'Resetting machine…', exact: true})).toBeVisible()
    await expect(session.page.getByText('Resetting machine…', {exact: true})).toBeVisible()
    await expect(session.page.getByLabel('Berry', {exact: true})).toBeVisible()
    await expect(session.page.getByTestId('taskbar')).toHaveCount(0)
    await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveCount(0)
    await session.evidence.save('quiet-reset-'+round+'.png', await session.page.screenshot(), 'image/png')
    await session.wait(async () => {try {return (await session.api.info(signal)).generation} catch {return generation}}, value => value > generation)
    await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
    await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
    await expect(session.page.getByRole('button', {name: 'Reconnect', exact: true})).toHaveCount(0)
    await expect(session.page.getByText('Berry couldn’t open', {exact: true})).toHaveCount(0)
    durations.push(Date.now() - started)
    // Chat is usable before agents finish preparing; judge them once ready.
    const after = await session.ready()
    assert.ok(after.agents.every(agent => agent.available), 'Reset must not invalidate a configured agent through an unused Tool')
    assert.deepEqual(after.agents.map(agent => ({id: agent.id, target: agent.target, preparation: agent.selection?.preparation})), selectedAgents)
    assert.deepEqual((await session.api.targets(signal)).filter(target => /^(windows-audio|ffmpeg)\./.test(target.id)), nativeTargets)
    assert.equal(after.machineId, before.machineId); assert.notEqual(after.home!.instanceId, before.home!.instanceId)
    assert.equal((await services()).length, 0)
    assert.deepEqual(counts(), auth)
    // Session validation makes Home available before the account's independent
    // catalog/billing refresh settles. Observe that refresh; do not issue one
    // from the fixture or mistake its intermediate phase for a lost login.
    const held = await connectedAccount(), prior = account
    for (const key of ['accountId', 'enrollmentId', 'revision', 'phase'] as const) assert.deepEqual(held[key], prior[key])
    const retained = await session.api.resource('components', signal) as ComponentSnapshot
    assert.deepEqual(retained.selections.map(({id, selection}) => ({id, selection})), configuration.selections.map(({id, selection}) => ({id, selection})))
    assert.deepEqual(retained.permissions.selected.permissions, configuration.permissions.selected.permissions)
    assert.deepEqual((await session.api.resource('secrets', signal) as SecretsSnapshot).entries, secrets.entries)
    await assert.rejects(stat(join(machine, 'workspace', 'discard', 'private.txt')), {code: 'ENOENT'})
    assert.deepEqual((await readdir(join(machine, 'workspace'))).sort(), initialWorkspace,
      'Fresh component-owned directories may be recreated, but old workspace files must be gone')
  }
  const retired = join(machine, 'reset-discard', String(before.generation), 'processes', address(service.id).slice(7), 'journal.json')
  assert.deepEqual(JSON.parse(await readFile(retired, 'utf8')), uncertain)
  // A lost receipt was never acquired by the restored service owner. Reset
  // retains its uncertain journal without fabricating a live cleanup handle.
  await assert.rejects(stat(join(machine, 'reset-cleanup.json')), {code: 'ENOENT'})
  await assert.rejects(stat(join(machine, 'reset-pending.json')), {code: 'ENOENT'})
  const home = (await session.api.info(signal)).home!.instanceId
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal(false)
  await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await connectedAccount()
  const reopened = await session.api.info(signal)
  assert.ok(reopened.agents.every(agent => agent.available))
  assert.deepEqual(reopened.agents.map(agent => ({id: agent.id, target: agent.target, preparation: agent.selection?.preparation})), selectedAgents)
  assert.deepEqual((await session.api.targets(signal)).filter(target => /^(windows-audio|ffmpeg)\./.test(target.id)), nativeTargets)
  assert.equal(reopened.home!.instanceId, home); assert.deepEqual(counts(), auth)
  await session.evidence.save('fresh-home.png', await session.page.screenshot(), 'image/png')
  await session.evidence.json('result', {durations, unacquiredServiceNotStopped: true, accountRetained: true, configurationRetained: true,
    automaticHome: true, quietReset: true, draftErased: true, workspaceErased: true, evidenceRetained: true, repeatedReset: true, restarted: true,
    exactAgentsRetained: true, exactNativeTargetsRetained: true, agents: selectedAgents,
    nativeTargets: nativeTargets.map(target => ({id: target.id, version: target.version}))})
}
