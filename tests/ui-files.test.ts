import {test} from 'node:test'
import assert from 'node:assert/strict'
import {instanceUIFixture} from './fixtures/instance-ui.ts'
import {buildComposition} from '../native/build.ts'
import {retainFile} from '../machine/files.ts'
import {address} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

test('declared UI files require explicit successful output delegation, exact surface and current revision', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const handler = {path: 'load_project.md', content: `---
name: load_project
description: Read this instance's project.
language: javascript
input: {type: object, properties: {}, additionalProperties: false}
tools: [machine.instance.state.read]
---
export default (_input, tools) => tools["machine.instance.state.read"]({key: 'project'})`}
  const offer = {...f.offer, actions: ['load', 'denied'].map(name => ({name, entry: 'load_project', uses: 8,
    limits: {calls: 8, steps: 24, concurrency: 1, timeout: 30000}, access: {state: 'instance' as const, ...(name === 'load' ? {files: 'output' as const} : {})}}))}
  const root = await f.machine.prepare(buildComposition([...f.sources, handler], 'notebook', ['save', 'read_notes', 'load_project'],
    ["machine.instance.read", "machine.state.read", "machine.state.write", "machine.instance.state.read"], [], f.resources, [offer]), f.grants)
  const start = (id: string) => f.machine.invoke(root, 'notebook', undefined, {calls: 32, steps: 96, concurrency: 2, deadline: Date.now() + 30000}, id)
  const a = await start('a'), b = await start('b')
  const source = await f.ui.launch(root, 'notes', 'launcher', undefined, a), other = await f.ui.launch(root, 'notes', 'launcher', undefined, b)
  const run = async (name: string, id: string) => {const receipt = await f.ui.surfaces.accept(source, name, {}, id); return {receipt, outcome: await f.machine.run(receipt.executionId!)}}
  assert.deepEqual((await run('load', 'empty')).outcome.content, {version: 0, value: null})
  const retained = async (text: string) => (await retainFile(value => f.machine.retain(value), (async function* () {yield Buffer.from(text)})(), {mediaType: 'video/mp4', filename: 'film.mp4'})).file
  const file = await retained('0123456789'), privateFile = await retained('private')
  await f.machine.state!.set('instance:' + address(a).slice(7), 'project', 0, {file, text: privateFile.$ref})
  const {receipt, outcome} = await run('load', 'saved'), denied = await run('denied', 'denied')
  assert.equal(outcome.status, 'completed')
  const url = await f.ui.mount(source, 'first'), secondURL = await f.ui.mount(other, 'other')
  const path = `files/${encodeURIComponent(receipt.id)}/${encodeURIComponent(file.$ref)}`
  const count = f.machine.executions.length
  const response = await fetch(url + path, {headers: {range: 'bytes=2-5'}})
  assert.equal(response.status, 206); assert.equal(await response.text(), '2345')
  assert.match(response.headers.get('content-disposition')!, /^attachment/)
  assert.equal((await fetch(url + path, {method: 'HEAD'})).headers.get('content-length'), '10')
  assert.equal((await fetch(secondURL + path)).status, 409)
  assert.equal((await fetch(url + path.replace(encodeURIComponent(file.$ref), encodeURIComponent(privateFile.$ref)))).status, 409)
  assert.equal((await fetch(url + path.replace(encodeURIComponent(receipt.id), encodeURIComponent(denied.receipt.id)))).status, 409)
  assert.equal(f.machine.executions.length, count, 'File reads cannot start or replay work')
  const publication = await f.ui.surfaces.resolve(source)
  const next = await f.ui.surfaces.publish(publication.owner, 'updated', {...publication, title: 'Latest saved UI'}, source)
  const current = {surface: next.surface, revision: next.revision}
  await f.ui.surfaces.draft(current, 'playback', {version: 0, value: {seconds: 4, selected: 'source'}})
  assert.equal((await fetch(url + path)).status, 409, 'Retired mounts cannot read output files')
  assert.deepEqual(await f.ui.launch(root, 'notes', 'launcher', undefined, a), current)
  await f.close()
  const reopened = await instanceUIFixture(new MemoryStore(await Array.fromAsync(f.store.read()))); t.after(reopened.close)
  assert.deepEqual(await reopened.ui.launch(root, 'notes', 'launcher', undefined, a), current)
  assert.deepEqual((await reopened.ui.surfaces.draft(current, 'playback')).value, {seconds: 4, selected: 'source'})
  assert.equal((await reopened.ui.surfaces.draft(other, 'playback')).value, null)
  assert.equal(f.requests.length + reopened.requests.length, 0)
})
