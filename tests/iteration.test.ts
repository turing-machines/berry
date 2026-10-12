import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {cli, machineClient} from './fixtures/cli.ts'
import {Api, ApiError, TransportError} from '../clients/shared/api.ts'
import {Client} from '../clients/app/src/client.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {buildFile} from '../composition/build.ts'
import {stringify} from 'yaml'

test('external author iterates uninstalled revisions through one running machine, then reopens exact accepted work', {timeout: 180000}, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-iteration-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const state = join(directory, 'machine.sqlite')
  const first = await machineClient(t, state), signal = () => AbortSignal.any([t.signal, AbortSignal.timeout(15000)])
  const conversation = new Client(first.api, {async read() {return null}, async write() {}}, () => 'message')
  t.after(() => conversation.close())
  await conversation.connect()
  assert.equal(conversation.snapshot().status, 'connected')
  assert.equal(conversation.snapshot().agentId, undefined)
  assert.deepEqual((await first.run('info')).agents, [])
  assert.deepEqual(first.machine.executions, [])
  assert.equal((await first.run('targets')).some((item: {id: string}) => item.id === 'machine.state.read'), true)
  const manifest = join(directory, 'package.yaml'), source = join(directory, 'echo.md')
  writeFileSync(manifest, "kind: agent\nname: test/echo\nversion: \"1\"\ntitle: Echo\ndescription: Greet the supplied name\nentry: echo\n")
  const original = readFileSync('examples/echo/echo.md', 'utf8')
  writeFileSync(source, original)
  const bundle = join(directory, 'first.bundle')
  const built = await first.run('build', manifest, bundle)
  assert.deepEqual(await first.run('admit', bundle), {root: built.root})
  assert.deepEqual(first.machine.executions, [])
  const prepared = await first.run('prepare', built.root, '--permissions', '[]')
  assert.equal(prepared.available, true)
  assert.deepEqual((await first.run('info')).agents, [])
  assert.deepEqual(await first.run('installations'), [])
  await assert.rejects(first.api.prepare(built.root, ['unavailable'], signal()), /grant|permission/i)
  const invocation = ['invoke', prepared.root, 'echo', '--request-id', 'greeting', '--input', '{"name":"Ada"}']
  let lost = false
  const interrupted = new Api({url: first.url, token: 'server-test-owner-token-32-characters'}, async (url, options) => {
    const response = await fetch(url, options)
    if (!lost && String(url).endsWith('/executions')) {
      lost = true
      await response.arrayBuffer()
      throw new TypeError('Controlled lost acknowledgement after acceptance')
    }
    return response
  })
  await assert.rejects(interrupted.invoke(prepared.root, 'echo', 'greeting', signal(), {name: 'Ada'}), error =>
    error instanceof TransportError && error.cause instanceof TypeError && /lost acknowledgement/.test(error.cause.message))
  const receipt = await first.run(...invocation)
  const outcome = await first.run('wait', receipt.executionId)
  assert.deepEqual(outcome.outcome, {status: 'completed', content: {message: 'Hello, Ada!'}})
  assert.deepEqual(await first.run(...invocation), receipt)
  await assert.rejects(first.api.invoke(prepared.root, 'echo', 'greeting', signal(), {name: 'different'}), /Conflicting start request identity/)
  assert.equal(first.machine.executions.length, 1)
  assert.equal((await first.run('instances')).length, 1)
  writeFileSync(source, original.replace('Hello,', 'Welcome,'))
  const revision = await first.run('build', manifest, join(directory, 'second.bundle'))
  assert.notEqual(revision.root, built.root)
  const next = await first.run('prepare', (await first.run('admit', join(directory, 'second.bundle'))).root, '--permissions', '[]')
  const newer = await first.run('invoke', next.root, 'echo', '--request-id', 'revision', '--input', '{"name":"Ada"}')
  assert.deepEqual((await first.run('wait', newer.executionId)).outcome.content, {message: 'Welcome, Ada!'})
  assert.deepEqual((await first.run('inspect', receipt.executionId)).outcome, outcome.outcome)
  const selection = await first.run('select', 'greeting', '0', prepared.root)
  assert.equal((await first.run('info')).agents.length, 1)
  const updated = await first.run('select', 'greeting', String(selection.version), next.root)
  await assert.rejects(first.api.selectInstallation('greeting', selection.version, prepared.root, signal()))
  await first.run('select', 'greeting', String(updated.version), 'null')
  assert.deepEqual((await first.run('info')).agents, [])
  const exported = join(directory, 'export.bundle')
  await first.run('export', exported, prepared.root)
  assert.equal(importBundle(readFileSync(exported)).root, prepared.root)
  await first.close()
  const reopened = await machineClient(t, state)
  assert.equal((await reopened.run('info')).machineId, first.machine.id)
  assert.deepEqual(await reopened.run(...invocation), receipt)
  assert.deepEqual((await reopened.run('inspect', receipt.executionId)).outcome, outcome.outcome)
  assert.equal((await reopened.run('preparations')).length, 2)
  assert.equal(reopened.machine.executions.length, 2)
  const unauthorized = new Api({url: reopened.url, token: 'x'.repeat(32)}, fetch)
  await assert.rejects(unauthorized.admit(readFileSync(bundle), signal()), (error: unknown) => error instanceof ApiError && error.status === 401)
  const invalid = join(directory, 'invalid.bundle')
  writeFileSync(invalid, '[]')
  await assert.rejects(reopened.run('admit', invalid))
  const before = reopened.machine.revision
  const raw = await buildFile(manifest)
  await assert.rejects(reopened.api.admit(Buffer.from(new TextDecoder().decode(raw) + '\n'), signal()))
  assert.equal(reopened.machine.revision, before)
  const consumer = join(directory, 'consumer')
  const selectionsBeforeImport = await reopened.run('installations')
  mkdirSync(consumer)
  writeFileSync(join(consumer, 'entry.md'), '---\nname: consumer\ndescription: Call an admitted library.\nlanguage: javascript\ninput: {type: object}\ntools: [greet]\n---\nexport default (input, tools) => tools.greet(input)')
  writeFileSync(join(consumer, 'package.yaml'), stringify({kind: 'agent', name: 'test/consumer', version: '1', title: 'Test agent', description: 'Controlled application fixture', entry: 'consumer', imports: [{name: 'greet', root: built.root, export: 'echo'}]}))
  const imported = await reopened.run('build', join(consumer, 'package.yaml'), join(directory, 'consumer.bundle'))
  const admitted = await reopened.run('admit', join(directory, 'consumer.bundle'))
  assert.equal(admitted.root, imported.root)
  const recipient = await reopened.run('prepare', imported.root, '--permissions', '[]')
  const result = await reopened.run('invoke', recipient.root, 'consumer', '--request-id', 'import', '--input', '{"name":"Ada"}')
  assert.deepEqual((await reopened.run('wait', result.executionId)).outcome.content, {message: 'Hello, Ada!'})
  assert.deepEqual(await reopened.run('installations'), selectionsBeforeImport, 'Connected compilation reads content without changing membership')
  const duplicate = await cli(['build', manifest, bundle], {}, false)
  assert.match(duplicate, /EEXIST/)
  assert.ok(existsSync(bundle))
})

test('a content-only UI bundle is built, prepared and mounted through owner HTTP without an agent or installation', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-ui-cli-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const host = await machineClient(t, join(directory, 'state.sqlite'))
  const manifest = join(directory, 'package.yaml'), bundle = join(directory, 'ui.bundle')
  writeFileSync(join(directory, 'index.html'), '<!doctype html><html><head><title>Packaged UI</title></head><body><h1>Independent interface</h1></body></html>')
  writeFileSync(manifest, stringify({kind: 'library', name: 'test/interface', version: '1', resources: [{uri: 'file:///index.html', mimeType: 'text/html', path: 'index.html'}],
    interfaces: [{name: 'example', title: 'Packaged UI', fallback: 'Independent interface', format: 'html', index: 'file:///index.html', actions: []}]}))
  await host.run('build', manifest, bundle)
  const content = await host.run('admit', bundle)
  const prepared = await host.run('prepare', content.root, '--permissions', '[]')
  const command = (...args: unknown[]) => host.run('resource', 'ui', '--input', JSON.stringify(args[0]))
  const source = await command({operation: 'launch', root: prepared.root, name: 'example', requestId: 'ui-test'})
  assert.deepEqual(await command({operation: 'launch', root: prepared.root, name: 'example', requestId: 'ui-test'}), source)
  const mounted = await command({operation: 'mount', source, mount: 'preview'})
  assert.match(await (await fetch(mounted.url)).text(), /Independent interface/)
  assert.deepEqual((await host.run('resource', 'ui')).offers, [])
  assert.deepEqual((await host.run('info')).agents, [])
  assert.deepEqual(host.machine.executions, [])
  await command({operation: 'unmount', source, mount: 'preview'})
})
