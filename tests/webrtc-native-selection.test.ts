import {test} from 'node:test'
import assert from 'node:assert/strict'
import {copyFile, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {stageSourceNative} from '../components/webrtc/native-build/install.ts'
import {sourceNative} from '../components/webrtc/native.ts'

test('a present malformed native selection cannot fall back to a predecessor implementation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-native-selection-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const component = join(directory, 'components', 'webrtc')
  await mkdir(component, {recursive: true})
  await mkdir(join(directory, 'utils'))
  await copyFile(new URL('../utils/object.ts', import.meta.url), join(directory, 'utils', 'object.ts'))
  const module = join(component, 'native.ts'), selection = join(component, 'native-selection.json')
  await copyFile(new URL('../components/webrtc/native.ts', import.meta.url), module)
  const url = pathToFileURL(module).href
  const absent = await import(url + '?absent')
  if (process.platform !== 'darwin') assert.ok(!absent.nativeImplementation().includes('+berry.source-tls.'))
  for (const [index, value] of [null, false, 0, '', [], {}, {platform: process.platform, arch: process.arch, sha256: 'unknown'}].entries()) {
    await writeFile(selection, JSON.stringify(value))
    await assert.rejects(import(url + '?invalid=' + index), /does not match this host or a reviewed source artifact/)
  }
  const digest = sourceNative[`${process.platform}-${process.arch}` as keyof typeof sourceNative]
  if (digest) {
    await writeFile(selection, JSON.stringify({platform: process.platform, arch: process.arch, sha256: digest}))
    assert.equal((await import(url + '?selected')).nativeImplementation(), '@roamhq/wrtc@0.10.0+berry.source-tls.' + digest)
  }
})

for (const alias of ['component-directory', 'records-directory', 'binary-hardlink', 'selection-hardlink', 'receipt-symlink'] as const)
  test(`native staging refuses a shared ${alias} before any write`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-native-destination-'))
    t.after(() => rm(directory, {recursive: true, force: true}))
    const host = join(directory, 'host'), component = join(host, 'components/webrtc')
    const binary = join(host, 'node_modules/@roamhq/wrtc-linux-x64/wrtc.node')
    const shared = join(directory, 'shared'), original = Buffer.from('Original shared bytes')
    await mkdir(join(host, 'node_modules/@roamhq/wrtc-linux-x64'), {recursive: true})
    await mkdir(shared)
    const sharedFile = join(shared, 'original')
    await writeFile(sharedFile, original)
    if (alias === 'binary-hardlink') await link(sharedFile, binary)
    else await writeFile(binary, original)
    if (alias === 'component-directory') {
      await mkdir(join(host, 'components'))
      await symlink(shared, component, 'dir')
    } else {
      await mkdir(component, {recursive: true})
      if (alias === 'selection-hardlink') await link(sharedFile, join(component, 'native-selection.json'))
      if (alias === 'records-directory') await symlink(shared, join(component, 'native-build'), 'dir')
      if (alias === 'receipt-symlink') {
        await mkdir(join(component, 'native-build/selected'), {recursive: true})
        await symlink(sharedFile, join(component, 'native-build/selected/build-receipt.json'), 'file')
      }
    }
    assert.throws(() => stageSourceNative(host, 'linux', 'x64', join(directory, 'unread-archive')), /private ordinary destinations/)
    assert.deepEqual(await readFile(sharedFile), original)
    assert.deepEqual(await readFile(binary), original)
  })
