import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, copyFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {createRequire} from 'node:module'
import {macReleaseOptions, verifyMacPublisher} from '../scripts/macos-release.ts'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'

test('distribution signing seals the selected native digest without signing those bytes a second time', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-signing-native-')), project = join(root, 'clients/desktop')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  for (const file of ['clients/desktop/build/sign.mjs']) {
    mkdirSync(join(root, file, '..'), {recursive: true})
    copyFileSync(resolve(file), join(root, file))
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify({type: 'module'}))
  writeFileSync(join(project, 'package.json'), JSON.stringify({type: 'module'}))
  const app = join(root, 'Berry.app'), host = join(app, 'Contents/Resources/runtime/host')
  const binary = join(host, 'node_modules/@roamhq/wrtc-darwin-x64/wrtc.node')
  const selection = join(host, 'components/webrtc/native-selection.json')
  mkdirSync(join(binary, '..'), {recursive: true}); mkdirSync(join(selection, '..'), {recursive: true})
  const unsigned = Buffer.from('cffaedfe0000000000000000', 'hex'), signed = Buffer.concat([unsigned, Buffer.from('Controlled signature')])
  const sha256 = createHash('sha256').update(unsigned).digest('hex')
  writeFileSync(binary, unsigned)
  writeFileSync(selection, JSON.stringify({platform: 'darwin', arch: 'x64', sha256}))
  const sdk = join(project, 'node_modules/@electron/osx-sign')
  mkdirSync(sdk, {recursive: true}); writeFileSync(join(sdk, 'package.json'), JSON.stringify({main: 'index.js'}))
  writeFileSync(join(sdk, 'index.js'), `
    const assert = require('node:assert/strict'), fs = require('node:fs')
    exports.calls = 0
    exports.signAsync = async options => {
      exports.calls++
      if (exports.calls === 1) {
        assert.equal(options.ignore(${JSON.stringify(binary)}), false)
        fs.writeFileSync(${JSON.stringify(binary)}, Buffer.from(${JSON.stringify(signed.toString('hex'))}, 'hex'))
      } else {
        assert.equal(options.ignore(${JSON.stringify(binary)}), true)
        assert.equal(options.ignore(options.app), false)
        assert.equal(options.preAutoEntitlements, false)
        assert.equal(options.preEmbedProvisioningProfile, false)
      }
    }
  `)
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import {createRequire} from 'node:module'
    Object.defineProperty(process, 'arch', {value: 'x64'})
    const {default: sign} = await import(${JSON.stringify(pathToFileURL(join(project, 'build/sign.mjs')).href)})
    const {writeFileSync} = await import('node:fs')
    writeFileSync(${JSON.stringify(binary)}, 'Unreviewed replacement')
    await assert.rejects(sign({app: ${JSON.stringify(app)}, identity: '-'}), /changed before application signing/)
    writeFileSync(${JSON.stringify(binary)}, Buffer.from(${JSON.stringify(unsigned.toString('hex'))}, 'hex'))
    await sign({app: ${JSON.stringify(app)}, identity: '-'})
    assert.equal(createRequire(${JSON.stringify(pathToFileURL(join(project, 'package.json')).href)})('@electron/osx-sign').calls, 2)
  `], {encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(binary), signed)
  assert.equal(JSON.parse(readFileSync(selection, 'utf8')).signedSha256, createHash('sha256').update(signed).digest('hex'))
})

test('the signing adapter resolves Builder entitlement paths and preserves the release SDK policy independently of caller cwd', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-signing-path-')), project = join(root, 'desktop'), cwd = join(root, 'caller')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(join(project, 'build'), {recursive: true})
  mkdirSync(cwd)
  copyFileSync(resolve('clients/desktop/build/sign.mjs'), join(project, 'build/sign.mjs'))
  writeFileSync(join(project, 'package.json'), JSON.stringify({type: 'module'}))
  for (const name of ['parent.plist', 'child.plist']) writeFileSync(join(project, name), 'Controlled ' + name)
  const sdk = join(project, 'node_modules/@electron/osx-sign')
  mkdirSync(sdk, {recursive: true})
  writeFileSync(join(sdk, 'package.json'), JSON.stringify({main: 'index.js'}))
  // This supplier enters no native signing tool. It reads exactly the policy
  // inputs the SDK would pass to codesign; a caller-relative path must fail.
  writeFileSync(join(sdk, 'index.js'), `exports.signAsync = async options => {
    const assert = require('node:assert/strict'), fs = require('node:fs')
    assert.equal(typeof options.optionsForFile, 'function')
    const selected = options.optionsForFile('/controlled/helper')
    assert.equal(selected.hardenedRuntime, options.identity === '-' ? false : true)
    assert.deepEqual(selected.additionalArguments, ['--preserve-metadata=identifier'])
    assert.equal(fs.readFileSync(selected.entitlements, 'utf8'), options.identity === '-' ? 'Controlled child.plist' : 'Controlled parent.plist')
  }`)
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const {default: sign} = await import(${JSON.stringify(pathToFileURL(join(project, 'build/sign.mjs')).href)})
    await sign({identity: '-', optionsForFile: () => ({entitlements: 'child.plist', hardenedRuntime: false,
      additionalArguments: ['--preserve-metadata=identifier']})})
    await sign({identity: 'Developer ID Application: Controlled Example', optionsForFile: () => ({
      entitlements: ${JSON.stringify(join(project, 'parent.plist'))}, hardenedRuntime: true,
      additionalArguments: ['--preserve-metadata=identifier']})})
  `], {cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
  assert.equal(result.status, 0, result.stderr)
})

test('macOS signing discovers actual Mach-O code and bundles while leaving data and foreign binaries as sealed resources', async t => {
  const {machOBinary, macSigningObject} = await import(new URL('../clients/desktop/build/sign.mjs', import.meta.url).href)
  const root = mkdtempSync(join(tmpdir(), 'berry-signing-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  for (const target of ['arm64', 'x64']) for (const name of ['pty.node', 'spawn-helper'])
    assert.equal(macSigningObject(resolve(`node_modules/node-pty/prebuilds/darwin-${target}/${name}`)), true)
  for (const bytes of [Buffer.from('MZ executable fixture'), Buffer.from('wOF2 font fixture'), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]),
    Buffer.from('cafebabe00000034', 'hex'), Buffer.alloc(4)]) assert.equal(machOBinary(bytes), false)
  for (const magic of ['cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']) {
    const bytes = Buffer.from(magic + (magic.startsWith('bf') || magic.startsWith('be') ? '02000000' : '00000002'), 'hex')
    assert.equal(machOBinary(bytes), true)
  }
  for (const name of ['Berry.app', 'Electron.framework', 'ordinary-data']) mkdirSync(join(root, name))
  assert.equal(macSigningObject(join(root, 'Berry.app')), true)
  assert.equal(macSigningObject(join(root, 'Electron.framework')), true)
  assert.equal(macSigningObject(join(root, 'ordinary-data')), false)
  const data = join(root, 'font.woff2')
  writeFileSync(data, 'wOF2 font fixture')
  assert.equal(macSigningObject(data), false)
  if (process.platform !== 'win32') {
    symlinkSync(resolve('node_modules/node-pty/prebuilds/darwin-arm64/pty.node'), join(root, 'linked.node'))
    assert.equal(macSigningObject(join(root, 'linked.node')), false)
  }
})

test('release requires a matching explicit Developer ID team and rejects ad-hoc, untimestamped or unhardened signatures', () => {
  const team = 'ABCDEFGHIJ', identity = 'Developer ID Application: Berry Example (' + team + ')'
  const args = ['--source', '/source/Berry.app', '--output', '/new-release', '--identity', identity, '--team', team, '--keychain-profile', 'Berry Notary']
  assert.equal(macReleaseOptions(args).identity, identity)
  for (const invalid of [[], args.concat(['--team', team]), args.slice(0, -2), args.map(value => value === identity ? '-' : value),
    args.map(value => value === team ? 'WRONGTEAM1' : value)]) assert.throws(() => macReleaseOptions(invalid))
  const display = 'CodeDirectory v=20500 size=100 flags=0x10000(runtime) hashes=8+5\nAuthority=' + identity + '\nTeamIdentifier=' + team + '\nTimestamp=Oct 14, 2026\n'
  verifyMacPublisher(display, team)
  for (const invalid of [display.replace('runtime', 'adhoc'), display.replace('Timestamp=', 'Signed Time='), display.replace('Authority=', 'Unexpected='),
    display.replace(team, 'WRONGTEAM1'), display + 'TeamIdentifier=' + team + '\n']) assert.throws(() => verifyMacPublisher(invalid, team))
})

test('the pinned Builder resolves the canonical signing hook inside the desktop project', async () => {
  const require = createRequire(resolve('clients/desktop/package.json'))
  const {resolveFunction} = require('app-builder-lib/out/util/resolve')
  const {build} = JSON.parse(readFileSync('clients/desktop/package.json', 'utf8'))
  const sign = await resolveFunction('module', build.mac.sign, 'sign', resolve('clients/desktop'))
  assert.equal(typeof sign, 'function')
})
