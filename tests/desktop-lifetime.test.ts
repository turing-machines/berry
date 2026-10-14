import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {desktopProcess, desktopQuit, readDesktopProcess} from '../clients/desktop/lifetime.ts'
import {macDesktopOptions, macLaunchEnvironment, macProcessTable} from '../scripts/desktop-macos.ts'

test('a shell lifetime record cannot remove another shell and Quit names the exact installation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shell-lifetime-')), file = join(root, 'desktop-process.json')
  t.after(() => rm(root, {recursive: true, force: true}))
  assert.equal(await readDesktopProcess(file), undefined)
  const first = await desktopProcess(file, process.execPath, 'first'), second = await desktopProcess(file, process.execPath, 'second')
  await first.close()
  assert.deepEqual(await readDesktopProcess(file), second.value)
  await second.close()
  assert.equal(await readDesktopProcess(file), undefined)
  for (const value of [null, {}, {quit: true}, {quit: true, executable: '/another/Berry'}, {quit: 'true', executable: process.execPath}])
    assert.equal(desktopQuit(value, process.execPath), false)
  assert.equal(desktopQuit({quit: true, executable: process.execPath}, process.execPath), true)
  await writeFile(file, JSON.stringify({...first.value, pid: 0}), {mode: 0o600})
  await assert.rejects(readDesktopProcess(file), /Invalid desktop/)
  await assert.rejects(first.close(), /Invalid desktop/)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).pid, 0, 'Invalid ownership cannot authorize deleting evidence')
})

test('macOS launch uses the account and GUI session environment without carrying installer credentials or preload settings', () => {
  const environment = macLaunchEnvironment({homedir: '/Users/person', username: 'person', shell: '/bin/zsh'}, {
    PATH: '/opt/homebrew/bin:/usr/bin', LANG: 'en_US.UTF-8', HOME: '/installer/home', NODE_OPTIONS: '--import=private',
    OPENROUTER_API_KEY: 'fixture-must-not-inherit', ELECTRON_RUN_AS_NODE: '1', npm_execpath: '/installer/npm',
    DOCKER_CONTEXT: 'desktop-linux',
  }, '/var/folders/user/temp/')
  assert.deepEqual(environment, {HOME: '/Users/person', USER: 'person', LOGNAME: 'person', SHELL: '/bin/zsh',
    TMPDIR: '/var/folders/user/temp/', PATH: '/opt/homebrew/bin:/usr/bin', LANG: 'en_US.UTF-8', DOCKER_CONTEXT: 'desktop-linux'})
  assert.equal(macDesktopOptions(['--source', '/source/Berry.app']).source, '/source/Berry.app')
  assert.equal(macDesktopOptions(['--isolated', '--destination', '/private/Berry.app', '--profile', '/private/profile']).isolated, true)
  for (const args of [['--isolated'], ['--profile'], ['--unknown', 'x'], ['--source', 'a', '--source', 'b'], ['--machine-config', 'fixture'],
    ['--expected-installed', 'invalid'], ['--source', '/bad\npath']]) assert.throws(() => macDesktopOptions(args))
})

test('macOS process observations preserve full command paths and signature identity refuses missing or ambiguous hashes', async () => {
  const table = macProcessTable('  12 /Applications/Berry.app/Contents/MacOS/Berry\n  34 /Users/person/Private app/Berry\n')
  assert.equal(table.get(34), '/Users/person/Private app/Berry')
  assert.throws(() => macProcessTable('truncated process record'))
  const {codeDirectoryIdentity} = await import(new URL('../clients/desktop/signature.mjs', import.meta.url).href)
  const hash = 'a'.repeat(64), output = 'Hash type=sha256 size=32\nCandidateCDHashFull sha256=' + hash + '\n'
  assert.equal(codeDirectoryIdentity(output), 'codesign:sha256:' + hash)
  for (const value of ['', 'CDHash=' + 'a'.repeat(40), output + output]) assert.throws(() => codeDirectoryIdentity(value))
})
