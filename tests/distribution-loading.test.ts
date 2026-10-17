import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {stringify} from 'yaml'
import {Distribution} from '../composition/distribution.ts'
import {address} from '../machine/memory/value.ts'

const descriptor = {id: 'independent', revision: 'one', dependencies: [], capabilities: []}

test('distribution metadata loads without importing unavailable implementation code; exact loading is shared', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-distribution-lazy-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const marker = join(directory, 'loaded'), manifest = join(directory, 'package.yaml')
  const contributes = {providers: ['{id}'], models: ['{id}-*']}
  await writeFile(join(directory, 'distribution.yaml'), stringify(['./package.yaml']))
  await writeFile(manifest, stringify({kind: 'component', name: '@independent/provider', version: 'one',
    component: {module: './implementation.mjs#Implementation', descriptor, contributes}}))
  const distribution = await new Distribution(join(directory, 'distribution.yaml')).open()
  const source = distribution.component('@independent/provider@one')!
  assert.deepEqual(source.package, descriptor)
  assert.deepEqual(source.contributes, contributes)
  assert.equal(distribution.selector('independent', 'one'), '@independent/provider@one')
  await assert.rejects(readFile(marker), {code: 'ENOENT'})
  // Code may arrive after metadata was inspected. Selecting it is the explicit
  // import boundary; merely listing or validating the package never runs it.
  await writeFile(join(directory, 'implementation.mjs'), `import {writeFileSync} from 'node:fs';
import {Component} from ${JSON.stringify(new URL('../machine/component.ts', import.meta.url).href)};
writeFileSync(${JSON.stringify(marker)}, 'once', {flag: 'wx'});
export class Implementation extends Component {static package = ${JSON.stringify(descriptor)};}`)
  const first = source.load(), second = source.load()
  assert.equal(first, second)
  assert.equal(await first, await second)
  assert.equal(await readFile(marker, 'utf8'), 'once')
  assert.equal(address((await source.load()).package), address(source.package))
})

test('implementation loading refuses declaration drift and retains its original failure', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-distribution-drift-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(join(directory, 'distribution.yaml'), stringify(['./package.yaml']))
  await writeFile(join(directory, 'package.yaml'), stringify({kind: 'component', name: '@independent/provider', version: 'one',
    component: {module: './implementation.mjs#Implementation', descriptor}}))
  const source = (await new Distribution(join(directory, 'distribution.yaml')).open()).types[0]!
  await writeFile(join(directory, 'implementation.mjs'), `import {Component} from ${JSON.stringify(new URL('../machine/component.ts', import.meta.url).href)};
export class Implementation extends Component {static package = ${JSON.stringify({...descriptor, capabilities: ['unexpected']})};}`)
  const failed = source.load()
  await assert.rejects(failed, /differs from its captured package declaration/)
  assert.equal(source.load(), failed, 'A failed import is not retried behind a listing or another consumer')
  assert.deepEqual(source.package, descriptor)
})

test('a package the app publishes is found by its name, whichever version an installation holds', async () => {
  const {distribution} = await import('../composition/distribution.ts')
  const published = distribution.bundles.find(selector => selector.startsWith('example/video-studio@'))
  assert.ok(published, 'The app publishes Video Studio')
  assert.equal(distribution.named('example/video-studio'), distribution.manifest(published))
  assert.equal(distribution.named('berry/no-such-package'), undefined)
})
