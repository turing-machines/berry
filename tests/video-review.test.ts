import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {stringify} from 'yaml'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {Memory} from '../machine/memory/memory.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import type {Json} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'
import {retainFile, fileLimits} from '../machine/files.ts'
import {buildComposition} from '../native/build.ts'
import {Site} from '../server/site.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import type {SecretsSnapshot} from '../machine/secrets.ts'
import {testLog} from './diagnostics.ts'

function rewritePackage(bytes: Uint8Array, edit: (source: string) => string): Uint8Array {
  const bundle = importBundle(bytes), revised = new Memory(), rewritten = new Map<string, string>()
  const rewrite = (ref: string): string => {
    if (rewritten.has(ref)) return rewritten.get(ref)!
    const visit = (value: Json): Json => {
      if (typeof value === 'string') {
        const source = Buffer.from(value, 'base64').toString(), changed = edit(source)
        return changed === source ? value : Buffer.from(changed).toString('base64')
      }
      if (Array.isArray(value)) return value.map(visit)
      if (!isObject(value)) return value
      if (typeof value.$ref === 'string') return {$ref: rewrite(value.$ref)}
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]))
    }
    const result = revised.put(visit(bundle.memory.get(ref))); rewritten.set(ref, result); return result
  }
  return exportBundle(revised, rewrite(bundle.root))
}

async function videoToolsPackage(): Promise<Uint8Array> {
  const original = await readFile(new URL('./fixtures/video-tools-predecessor.packed.bundle', import.meta.url))
  let changed = 0, pinned = 0
  const digests = new Map<string, string>(), hash = (source: string) => createHash('sha256').update(source).digest('hex')
  // Keep the historical bundle exact. This fixture authors a distinct package
  // using the current supplier contract before any selection or acceptance:
  // a service view attaches to the calling session, and the package's pinned
  // review digest names its revised review module.
  const attached = rewritePackage(original, source => {
    const revised = source.replaceAll("scope: {type: 'string', enum: ['instance']}", "scope: {type: 'string', enum: ['session']}")
    if (revised !== source) digests.set(hash(source), hash(revised))
    return revised
  })
  const current = rewritePackage(attached, source => {
    for (const [before, after] of digests) if (source.includes(`const reviewDigest = '${before}'`)) {
      pinned++
      source = source.replace(`const reviewDigest = '${before}'`, `const reviewDigest = '${after}'`)
    }
    if (!source.includes("this.computer = dependencies.get('computer')?.resource")) return source
    changed++
    return source.replace('import {Component,', 'import {Component, computerResource,')
      .replace("this.computer = dependencies.get('computer')?.resource", "this.supplier = dependencies.get('computer')")
      .replace('async start() {', 'async start(context) {\n    this.computer = computerResource(context, this.supplier)')
  })
  assert.equal(changed, 1); assert.equal(pinned, 1)
  assert.notEqual(importBundle(current).root, importBundle(original).root, 'Changed component code must have a distinct package identity')
  return current
}

test('a scoped site seeks only the selected retained file chunks and denies other content', async t => {
  const memory = new Memory(), bytes = Buffer.alloc(3 * fileLimits.chunkBytes + 8)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
  const retained = await retainFile(async value => memory.put(value), (async function* () {yield bytes})(), {mediaType: 'video/mp4', filename: 'film.mp4'})
  const reads: string[] = []
  const site = new Site({index: '/index.html', files: [{path: '/index.html', mimeType: 'text/html', bytes: Buffer.from('Video')},
    {path: '/film.mp4', file: {root: retained.file.$ref, get: async root => {reads.push(root); return memory.get(root)}}}],
    call: async () => {throw new Error('No actions')}, inspect: async () => {throw new Error('No executions')}})
  t.after(() => site.close())
  const url = await site.listen(), offset = fileLimits.chunkBytes + 15
  const response = await fetch(url + 'film.mp4', {headers: {Range: `bytes=${offset}-${offset + 31}`}})
  assert.equal(response.status, 206)
  assert.match(response.headers.get('content-disposition')!, /^inline;/)
  assert.equal(response.headers.get('content-range'), `bytes ${offset}-${offset + 31}/${bytes.length}`)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(offset, offset + 32))
  assert.deepEqual(reads, [retained.file.$ref, retained.manifest.chunks[1]!.$ref])
  reads.length = 0
  assert.equal((await fetch(url + 'film.mp4', {method: 'HEAD'})).status, 200)
  assert.deepEqual(reads, [retained.file.$ref], 'Metadata does not read media chunks')
  reads.length = 0
  assert.equal((await fetch(url + retained.file.$ref)).status, 404)
  assert.equal((await fetch(new URL('/film.mp4', url))).status, 404)
  assert.equal((await fetch(url + 'film.mp4', {headers: {Origin: 'https://unrelated.invalid'}})).status, 403)
  assert.deepEqual(reads, [], 'An unrelated content root or origin never reaches Content')
})

for (const computer of [true, false]) test(`the actual solution review preserves earlier drivers and restores without inference: prior Computer ${computer}`, {timeout: 60000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-video-review-')), workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
  await mkdir(workspace)
  const grants = ["machine.session.state.read", "machine.session.state.write", "machine.service.inspect", "machine.service.replace", 'video.review']
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({entry: null, capabilities: grants.filter(id => !id.startsWith('video.')),
    packages: {'berry/vault': {version: '1'}, ...(computer ? {'berry/local-computer': {version: '3'}} : {})}, permissions: grants.filter(id => !id.startsWith('video.')),
    limits: {calls: 64, steps: 128, concurrency: 2, timeout: 30000}}))
  const assembly = await buildAssembly(declaration)
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}}, undefined, assemblyConfiguration(assembly)).open()
    try {return {host, ...await openAssembly(new FileStore(state), assembly, host, {}, async () => {throw new Error('Unexpected model request')}, host.code,
      undefined, undefined, undefined, testLog())}}
    catch (error) {await host.close(); throw error}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(20000)
  const channel = (name: string) => owner.host.channels(owner.machine).find(channel => channel.name === name)!
  const reopen = async () => {await owner.host.close(); await owner.machine.close(); owner = await open()}
  const predecessor = await owner.machine.prepare(buildComposition([{path: 'replace.md', content:
    "---\nname: replace\ndescription: Replace through the original accepted driver set.\nlanguage: javascript\ntools: [machine.service.replace]\n---\nexport default (input, tools) => tools[\"machine.service.replace\"](input)"}], 'replace', [], ["machine.service.replace"]), ["machine.service.replace"])
  const original = owner.machine.installations.find(item => item.root === predecessor)!.installation
  if (!computer) await channel('components').send({id: 'computer', version: 0, selection: {package: 'computer', revision: '3', enabled: true}}, signal())
  const secrets = await channel('secrets').read(signal()) as SecretsSnapshot, vault = secrets.stores.find(store => store.id === 'vault')!
  await channel('secrets').send({action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'unused-video-test', value: 'controlled-unused', uses: ['video:video-tools'], hint: 'Unused isolated review credential'}, signal())
  const bytes = await videoToolsPackage(), source = join(directory, 'tools.bundle')
  await writeFile(source, bytes)
  const acquired = await channel('components').send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as {package: {id: string; revision: string}}
  await channel('components').send({id: 'video-tools', version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision,
    enabled: true, trusted: true, dependencies: {computer: 'computer'}, configuration: {secret: 'unused-video-test', ffmpeg: process.execPath, ffprobe: process.execPath}}}, signal())
  await reopen()
  assert.ok(owner.machine.targets.some(target => target.id === 'video.review'), JSON.stringify(await channel('components').read(signal())))
  const retained = owner.machine.installations.find(item => item.root === predecessor)!
  assert.equal(retained.available, true, retained.reason)
  assert.deepEqual(retained.installation, original, 'Adding a service driver preserves an earlier preparation without rewriting its Target')
  const file = (await retainFile(value => owner.machine.retain(value), (async function* () {yield Buffer.from('retained-controlled-mp4')})(), {mediaType: 'video/mp4', filename: 'film.mp4'})).file
  const project = {plan: {title: '</script><img src=x onerror=alert(1)>'}, edits: [{file, seconds: 47}], shots: [{file, seconds: 7, caption: 'Source'}],
    reviews: [{verdict: 'revise', observations: 'Controlled remaining defect'}]}
  const consumer = buildComposition([{path: 'open_review.md', content: await readFile(new URL('./fixtures/media-review.md', import.meta.url), 'utf8')},
    {path: 'witness.md', content: `---
name: witness
description: Exercise the authored review through ordinary session State and Services.
language: javascript
tools: [machine.session.state.write, machine.session.state.read, open_review]
---
export default async function (input, tools) {
  const saved = await tools["machine.session.state.write"]({key: 'project', version: 0, value: input});
  const first = await tools.open_review({});
  const same = await tools.open_review({});
  input.edits.push({...input.edits[0], seconds: 46});
  await tools["machine.session.state.write"]({key: 'project', version: saved.version, value: input});
  const next = await tools.open_review({});
  return {first, same, next};
}`}], 'witness', [], grants)
  const prepared = await owner.machine.prepare(consumer, grants)
  const id = await owner.machine.invoke(prepared, 'witness', project, {calls: 64, steps: 128, concurrency: 2, deadline: Date.now() + 30000})
  const outcome = await owner.machine.run(id)
  if (outcome.status !== 'completed') t.diagnostic(JSON.stringify({computer, outcome,
    calls: owner.machine.inspect(id).calls.map(call => ({id: call.id, target: call.target?.id, outcome: call.outcome})),
    services: await channel('services').read(signal())}))
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const result = outcome.content as any
  assert.equal(result.first.id, result.same.id, 'Opening unchanged work reuses its original service')
  assert.notEqual(result.next.id, result.first.id)
  const services = async () => (await channel('services').read(signal()) as any).items as any[]
  let current = await services()
  assert.equal(current.length, 2)
  assert.equal(current.filter(service => service.status === 'running').length, 1)
  assert.equal(current.find(service => service.id === result.first.id).status, 'stopped')
  assert.equal(current.find(service => service.id === result.next.id).sessionId, id)
  const url = current.find(service => service.id === result.next.id).observation.url
  const html = await (await fetch(url)).text()
  assert.match(html, /id="player"/); assert.match(html, /Film version/)
  assert.doesNotMatch(html, /<img src=x/); assert.doesNotMatch(html, /<form|<textarea/)
  assert.equal(await (await fetch(url + 'media/1.mp4')).text(), 'retained-controlled-mp4')
  assert.equal((await fetch(url + 'api/calls/video.clip', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{"requestId":"forbidden"}'})).status, 409)
  assert.equal((await owner.assembly.usage.read() as any).usd, '0')
  const unrelated = await owner.machine.invoke(predecessor, 'replace', {id: result.next.id, configuration: {name: 'Forbidden replacement', project}},
    {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + 15000})
  assert.match(JSON.stringify(await owner.machine.run(unrelated)), /Replacement requires an existing application service with an available driver/)
  assert.equal((await services()).find(service => service.id === result.next.id).status, 'running', 'The old Target cannot acquire a newly supplied driver')
  // An unrelated provider edit changes the acquired package. The unchanged
  // review driver and its replacement cohort must keep their exact Targets.
  let changed = false
  const nextBytes = rewritePackage(bytes, source => {
    if (!source.includes('export class MediaProvider')) return source
    changed = true
    return source + '\n// Independent provider revision witness.\n'
  })
  assert.ok(changed)
  const nextSource = join(directory, 'updated.bundle'); await writeFile(nextSource, nextBytes)
  const updated = await channel('components').send({action: 'acquire', source: nextSource,
    integrity: 'sha256:' + createHash('sha256').update(nextBytes).digest('hex')}, signal()) as {package: {id: string; revision: string}}
  const old = (await channel('components').read(signal()) as ComponentSnapshot).selections.find(item => item.id === 'video-tools')!
  const change = {id: old.id, version: old.version, selection: {package: updated.package.id, revision: updated.package.revision,
    enabled: true, trusted: true, dependencies: {computer: 'computer'}, configuration: {secret: 'unused-video-test', ffmpeg: process.execPath, ffprobe: process.execPath}}}
  const review = await channel('components').send({...change, dryRun: true}, signal()) as {review: string}
  const accepted = owner.machine.installations.find(item => item.root === prepared)!.installation
  await channel('components').send({...change, review: review.review}, signal())
  await reopen()
  assert.equal(owner.machine.installations.find(item => item.root === prepared)!.available, true)
  assert.deepEqual(owner.machine.installations.find(item => item.root === prepared)!.installation, accepted)
  await channel('services').open?.()
  const restoration = AbortSignal.timeout(20000)
  let restored
  do {
    restoration.throwIfAborted()
    current = await services()
    restored = current.find(service => service.id === result.next.id)
    if (restored.status !== 'stopped' && restored.status !== 'starting') break
    await new Promise(resolve => setTimeout(resolve, 10))
  } while (true)
  assert.equal(restored.status, 'running')
  assert.equal(await (await fetch(restored.observation.url + 'media/1.mp4')).text(), 'retained-controlled-mp4')
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(id).outcome!), outcome)
  assert.equal((await owner.assembly.usage.read() as any).usd, '0')
})
