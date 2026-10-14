import assert from 'node:assert/strict'
import {createServer, type ServerResponse} from 'node:http'
import {createHash} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'
import {buildDirectory} from '../../adapters/workspace/directory.ts'
import {exportBundle, importBundle} from '../../machine/memory/bundle.ts'
import {reference} from '../../machine/memory/memory.ts'
import {packageBundle} from '../../machine/package.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

export default async function run(session: DesktopSession) {
  const waiting = new Set<ServerResponse>()
  let requests = 0, aborted = 0
  const gate = createServer((_request, response) => {
    requests++; waiting.add(response)
    response.once('close', () => {if (!response.writableEnded) aborted++; waiting.delete(response)})
  })
  await new Promise<void>(resolve => gate.listen(0, '127.0.0.1', resolve))
  const address = gate.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  const release = () => {for (const response of waiting) response.end('ready')}
  try {
    await session.connectLocal()
    await session.wait(() => session.api.info(session.signal), value => !value.initializing)
    const components = await session.api.resource('components', session.signal) as ComponentSnapshot
    const secrets = await session.api.resource('secrets', session.signal) as SecretsSnapshot
    const vault = secrets.stores.find(item => item.id === 'vault')!, router = components.selections.find(item => item.id === 'openrouter')!
    await session.api.resource('secrets', session.signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
      name: 'readiness-model', value: 'unused-readiness-model-key', uses: ['model:openrouter'], hint: 'Unused readiness UI witness'})
    await session.api.resource('components', session.signal, {id: router.id, version: router.version,
      selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'readiness-model'}}})
    await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
    const original = await session.wait(() => session.api.info(session.signal), value => !value.initializing && !!value.home?.instanceId)
    const composer = () => session.page.getByRole('textbox', {name: 'Message', exact: true})
    await session.expect(composer()).toBeEditable()

    // This exact trusted test release uses the normal component lifecycle. Its
    // real acquisition is held by this process's loopback server, never by a
    // fabricated machine response or a change to the packaged implementation.
    const code = `import {Component} from './berry-sdk.mjs';
export default class Slow extends Component {
  constructor(_host, record) {super(record.id); this.origin = record.selection.configuration.origin;}
  async start(_context, signal) {const result = await fetch(this.origin, {signal}); if (!result.ok) throw new Error('Controlled supplier refused'); return {bindings: []};}
}`
    const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {
      type: 'file', executable: false, blob: Buffer.from(code).toString('base64'),
    }}]})
    const {memory, root} = importBundle(program)
    const module = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', capabilities: [], dependencies: [],
      presentation: {name: 'Readiness witness', description: 'Controlled blocked acquisition', publisher: 'Berry evaluation', version: '1', family: 'test'},
      configuration: {type: 'object', properties: {origin: {type: 'string'}}, required: ['origin'], additionalProperties: false}})
    const bytes = packageBundle(exportBundle(memory, module), {name: 'readiness/slow', version: '1'})
    const file = join(session.profile, 'readiness-slow.bundle')
    await writeFile(file, bytes)
    const acquired = await session.api.resource('components', session.signal, {action: 'acquire', source: file,
      integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}) as {package: {id: string; revision: string}}
    await session.api.resource('components', session.signal, {id: 'readiness-slow', version: 0,
      selection: {package: acquired.package.id, revision: acquired.package.revision, enabled: true, trusted: true, configuration: {origin}}})
    await session.close()
    const started = performance.now()
    await session.launch(undefined, {credentials: false}); await session.attachLocal()
    await session.wait(async () => requests, value => value === 1)
    const readable = await session.api.info(session.signal)
    assert.equal(readable.initializing, true)
    assert.equal(readable.home?.instanceId, original.home!.instanceId)
    await session.expect(composer()).toBeEditable()
    const readableMs = performance.now() - started
    await composer().fill('Draft while the original supplier is still loading')
    await session.evidence.save('retained-chat-pending.png', await session.page.screenshot(), 'image/png')
    assert.equal(waiting.size, 1, 'Viewing and editing cannot release the supplier')

    // Reset is explicitly requested only in this private evaluation profile.
    // It must cancel the old acquisition and expose the new Home's draft while
    // that generation's independent acquisition remains genuinely blocked too.
    await settings(session.page)
    await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
    await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
    const resetting = performance.now()
    await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
    await session.wait(() => session.api.info(session.signal).catch(() => undefined),
      value => !!value && value.generation > readable.generation)
    await session.wait(async () => ({requests, aborted}), value => value.requests === 2 && value.aborted === 1)
    const fresh = await session.api.info(session.signal)
    assert.equal(fresh.initializing, true)
    assert.equal(fresh.home?.instanceId, undefined)
    await session.expect(composer()).toBeEditable()
    await session.expect(composer()).toHaveValue('')
    const resetMs = performance.now() - resetting
    await composer().fill('Fresh draft before startup creates its instance')
    await composer().evaluate(node => {
      const owner = window as unknown as {readinessComposer: Element}
      owner.readinessComposer = node
    })
    await session.evidence.save('fresh-chat-pending.png', await session.page.screenshot(), 'image/png')
    release()
    const ready = await session.wait(() => session.api.info(session.signal), value => !value.initializing && !!value.home?.instanceId)
    await session.expect(composer()).toHaveValue('Fresh draft before startup creates its instance')
    assert.equal(await composer().evaluate(node => node === (window as unknown as {readinessComposer: Element}).readinessComposer), true,
      'The same composer DOM node survives late Home adoption')
    assert.equal(ready.machineId, original.machineId)
    assert.ok(ready.generation > original.generation)
    const usage = await session.api.resource('usage', session.signal) as {completed: number; outstanding: number; unknown: number}
    assert.equal(usage.completed, 0); assert.equal(usage.outstanding, 0); assert.equal(usage.unknown, 0)
    await session.evidence.save('ready-chat.png', await session.page.screenshot(), 'image/png')
    await session.evidence.json('result', {retainedChatDuringAcquisition: true, freshChatDuringAcquisition: true,
      resetCancelledOriginal: true, draftRetained: true, sameComposer: true, noInference: true, readableMs, resetMs, requests, aborted})
  } finally {
    release(); gate.closeAllConnections()
    await new Promise<void>(resolve => gate.close(() => resolve()))
  }
}
