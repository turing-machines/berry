import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'

// Controlled dependency bytes and a simulated Darwin branch only. No Mach-O is
// loaded here; signing, native ABI and peer behavior require the Mac witnesses.
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'berry-macos-wrtc-'))
  await writeFile(join(root, 'package.json'), JSON.stringify({type: 'module'}))
  for (const file of ['components/webrtc/native.ts', 'components/webrtc/worker.ts', 'components/webrtc/protocol.ts',
    'adapters/webrtc/gathering.ts', 'utils/object.ts']) {
    await mkdir(dirname(join(root, file)), {recursive: true})
    await copyFile(new URL('../' + file, import.meta.url), join(root, file))
  }
  const binary = join(root, 'node_modules/@roamhq/wrtc-darwin-x64/wrtc.node'), loaded = join(root, 'native-loader-was-entered')
  await mkdir(dirname(binary), {recursive: true})
  await writeFile(join(dirname(binary), 'package.json'), JSON.stringify({main: 'index.js'}))
  await writeFile(join(dirname(binary), 'index.js'), 'module.exports = {}')
  const sdk = join(root, 'node_modules/@roamhq/wrtc')
  await mkdir(sdk)
  await writeFile(join(sdk, 'package.json'), JSON.stringify({main: 'index.js'}))
  await writeFile(join(sdk, 'index.js'), 'require("node:fs").writeFileSync(' + JSON.stringify(loaded) + ', "Unexpected native loader entry")\nmodule.exports = {}\n')
  return {root, binary, loaded, module: pathToFileURL(join(root, 'components/webrtc/native.ts')).href,
    worker: pathToFileURL(join(root, 'components/webrtc/worker.ts')).href}
}

function run(program: string) {
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    'Object.defineProperty(process, "platform", {value: "darwin"})\nObject.defineProperty(process, "arch", {value: "x64"})\n' + program],
  {encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
}

test('Darwin addon identity captures signed bytes lazily, preserves the original identity and refuses later mutation', async t => {
  const f = await fixture()
  t.after(() => rm(f.root, {recursive: true, force: true}))
  const result = run(`
    import assert from 'node:assert/strict'
    import {writeFileSync} from 'node:fs'
    const original = await import(${JSON.stringify(f.module)})
    assert.throws(() => original.nativeImplementation(), /ENOENT/, 'Import must not require optional native inputs')
    writeFileSync(${JSON.stringify(f.binary)}, 'Controlled signed Mach-O bytes, first signature')
    const first = original.nativeImplementation()
    original.verifyWebRTCNative()
    writeFileSync(${JSON.stringify(f.binary)}, 'Controlled signed Mach-O bytes, second signature')
    assert.equal(original.nativeImplementation(), first)
    assert.throws(() => original.verifyWebRTCNative(), /changed after native identity/)
    const replacement = await import(${JSON.stringify(f.module + '?replacement')})
    const second = replacement.nativeImplementation()
    replacement.verifyWebRTCNative()
    assert.notEqual(second, first, 'Different signed bytes cannot borrow one npm-only predecessor identity')
    assert.ok(first.startsWith('@roamhq/wrtc@0.10.0+sha256.'))
    assert.match(first.split('sha256.')[1], /^[a-f0-9]{64}$/)
    console.log(JSON.stringify({first, second}))
  `)
  assert.equal(result.status, 0, result.stderr)
  assert.notEqual(JSON.parse(result.stdout).first, JSON.parse(result.stdout).second)
  assert.equal(existsSync(f.loaded), false)
})

test('a native worker with another host identity refuses before entering its SDK loader', async t => {
  const f = await fixture()
  t.after(() => rm(f.root, {recursive: true, force: true}))
  await writeFile(f.binary, 'Controlled signed Mach-O bytes')
  const result = run(`process.argv[2] = 'another-host-native-identity'\nawait import(${JSON.stringify(f.worker)})`)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /does not match its original host identity/)
  assert.equal(existsSync(f.loaded), false)
  assert.equal(await readFile(f.binary, 'utf8'), 'Controlled signed Mach-O bytes')
})

test('a reviewed Darwin selection requires the final signed bytes and refuses a later replacement', async t => {
  const f = await fixture()
  t.after(() => rm(f.root, {recursive: true, force: true}))
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const unsigned = 'Controlled unsigned Mach-O bytes', signed = 'Controlled signed Mach-O bytes'
  const source = join(f.root, 'components/webrtc/native.ts')
  // This controlled map exercises signing mechanics, not real native acceptance.
  const original = await readFile(source, 'utf8')
  const controlled = original.replace(/('darwin-x64': )'[a-f0-9]{64}'/, (_match, prefix) => prefix + JSON.stringify(digest(unsigned)))
  assert.notEqual(controlled, original)
  await writeFile(source, controlled)
  const selection = join(f.root, 'components/webrtc/native-selection.json')
  await writeFile(selection, JSON.stringify({platform: 'darwin', arch: 'x64', sha256: digest(unsigned)}))
  await writeFile(f.binary, unsigned)
  const result = run(`
    import assert from 'node:assert/strict'
    import {writeFileSync, readFileSync} from 'node:fs'
    const original = await import(${JSON.stringify(f.module)})
    assert.throws(() => original.nativeImplementation(), /has not completed application signing/)
    writeFileSync(${JSON.stringify(f.binary)}, ${JSON.stringify(signed)})
    writeFileSync(${JSON.stringify(selection)}, JSON.stringify({...JSON.parse(readFileSync(${JSON.stringify(selection)}, 'utf8')),
      signedSha256: ${JSON.stringify(digest(signed))}}))
    assert.equal(JSON.parse(readFileSync(${JSON.stringify(selection)}, 'utf8')).signedSha256, ${JSON.stringify(digest(signed))})
    const sealed = await import(${JSON.stringify(f.module + '?sealed')})
    assert.equal(sealed.nativeImplementation(), ${JSON.stringify('@roamhq/wrtc@0.10.0+berry.source-tls.' + digest(unsigned) + '.signed.' + digest(signed))})
    sealed.verifyWebRTCNative()
    writeFileSync(${JSON.stringify(f.binary)}, 'Unreviewed replacement')
    assert.throws(() => sealed.verifyWebRTCNative(), /do not match/)
  `)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(existsSync(f.loaded), false)
})
