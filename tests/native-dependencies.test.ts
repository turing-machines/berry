import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, statSync, readFileSync, readdirSync, rmSync, symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {preparePty, stagePty} from '../components/computer/native-build.ts'

test('macOS PTY preparation repairs the executable bit without changing native bytes and refuses missing or linked payloads', {skip: process.platform === 'win32'}, t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-pty-prepare-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const dependency = join(root, 'node_modules/node-pty'), native = join(dependency, 'prebuilds/darwin-arm64')
  mkdirSync(native, {recursive: true})
  writeFileSync(join(dependency, 'package.json'), JSON.stringify({version: '1.1.0'}))
  writeFileSync(join(native, 'pty.node'), 'Native test payload')
  const helper = join(native, 'spawn-helper')
  writeFileSync(helper, 'Helper test payload', {mode: 0o644})
  preparePty(root, 'darwin', 'arm64')
  assert.equal(statSync(helper).mode & 0o777, 0o755)
  assert.equal(readFileSync(helper, 'utf8'), 'Helper test payload')
  assert.throws(() => preparePty(root, 'darwin', 'x64'), /ENOENT/)
  rmSync(helper)
  symlinkSync(join(native, 'pty.node'), helper)
  assert.throws(() => preparePty(root, 'darwin', 'arm64'), /regular native/)
  assert.equal(statSync(join(native, 'pty.node')).mode & 0o111, 0)
  writeFileSync(join(dependency, 'package.json'), JSON.stringify({version: 'next'}))
  assert.throws(() => preparePty(root, 'darwin', 'arm64'), /Review PTY/)
})

test('distribution PTY preparation retains only its target prebuild without pruning source dependencies', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-pty-stage-')), dependency = join(root, 'node_modules/node-pty')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(dependency, {recursive: true})
  writeFileSync(join(dependency, 'package.json'), JSON.stringify({version: '1.1.0'}))
  for (const target of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64']) {
    const native = join(dependency, 'prebuilds', target)
    mkdirSync(native, {recursive: true})
    writeFileSync(join(native, target.startsWith('win32') ? 'conpty.node' : 'pty.node'), 'Native test payload')
    writeFileSync(join(native, 'spawn-helper'), 'Helper test payload')
  }
  preparePty(root, 'darwin', 'arm64')
  assert.equal(readdirSync(join(dependency, 'prebuilds')).length, 4)
  stagePty(root, 'darwin', 'arm64')
  assert.deepEqual(readdirSync(join(dependency, 'prebuilds')), ['darwin-arm64'])
  assert.equal(readFileSync(join(dependency, 'prebuilds/darwin-arm64/pty.node'), 'utf8'), 'Native test payload')
})
