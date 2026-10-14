import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {createRequire} from 'node:module'
import {macReleaseOptions, verifyMacPublisher} from '../scripts/macos-release.ts'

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
