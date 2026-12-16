import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs/promises'
import {mkdtemp, mkdir, writeFile, rm, symlink, realpath} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join, posix} from 'node:path'
import {Account, mergeEnvironment} from '../adapters/discovery/account.ts'
import {Convention, NpmPrefix, PathVariable, searchPaths} from '../adapters/discovery/search-paths.ts'
import {resolveEntrypoint} from '../adapters/discovery/entrypoints.ts'
import {discoverRuntimes, entrypointLaunch, type RuntimeProfile} from '../adapters/discovery/executables.ts'
import {LocalExecutableSource, discoveryEnvironment} from '../adapters/discovery/locations.ts'

const signal = () => AbortSignal.timeout(10000)
async function root(t: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'berry-search-paths-')))
  t.after(() => rm(directory, {recursive: true, force: true}))
  return directory
}
async function directories(account: Account) {
  const result: Record<string, readonly string[]> = {}
  for (const path of searchPaths) result[path.name] = await path.directories(account, signal())
  return result
}

function shortReads(t: TestContext) {
  const open = fs.open
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args), read = handle.read.bind(handle)
    t.mock.method(handle, 'read', (buffer: Uint8Array, offset = 0, length = buffer.byteLength - offset, position: number | null = null) =>
      read(buffer, offset, Math.min(length, 7), position))
    return handle
  })
  syncBuiltinESMExports()
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports()})
}

test('each platform derives its installers\' documented directories from home and variables alone', async () => {
  const linux = await directories(new Account('linux', '/home/person', {PNPM_HOME: '/opt/pnpm', CARGO_HOME: 'relative/cargo', XDG_DATA_HOME: '/data'}))
  assert.deepEqual(linux.pnpm!.slice(0, 4), ['/opt/pnpm/bin', '/opt/pnpm', '/data/pnpm/bin', '/data/pnpm'], 'pnpm 11 uses <home>/bin, earlier versions <home>')
  assert.deepEqual(linux.cargo, ['/home/person/.cargo/bin'], 'a relative override is not a directory')
  assert.deepEqual(linux.user, ['/home/person/.local/bin', '/home/person/bin'])
  assert.ok(linux.homebrew!.includes('/home/linuxbrew/.linuxbrew/bin'))
  assert.deepEqual(linux.winget, [])
  const darwin = await directories(new Account('darwin', '/Users/person', {}))
  assert.deepEqual(darwin.pnpm, ['/Users/person/Library/pnpm/bin', '/Users/person/Library/pnpm', '/Users/person/.pnpm/bin', '/Users/person/.pnpm'])
  assert.deepEqual(darwin.homebrew, ['/opt/homebrew/bin', '/usr/local/bin'])
  const windows = await directories(new Account('win32', 'C:\\Users\\person', {localappdata: 'D:\\Local', ScoopGlobal: 'ignored'}))
  assert.deepEqual(windows.pnpm!.slice(0, 2), ['D:\\Local\\pnpm\\bin', 'D:\\Local\\pnpm'], 'Windows variable names are case-insensitive')
  assert.ok(windows.nvm!.includes('C:\\nvm4w\\nodejs') && windows.nvm!.includes('C:\\Program Files\\nodejs'))
  assert.deepEqual(windows.npm, ['C:\\Users\\person\\AppData\\Roaming\\npm'])
  assert.deepEqual(windows.winget, ['D:\\Local\\Microsoft\\WinGet\\Links', 'C:\\Program Files\\WinGet\\Links'])
  assert.deepEqual(windows.scoop, ['C:\\Users\\person\\scoop\\shims', 'C:\\ProgramData\\scoop\\shims'])
  assert.deepEqual(windows.user, ['C:\\Users\\person\\.local\\bin'])
  assert.deepEqual(await new PathVariable().directories(new Account('win32', 'C:\\Users\\person', {Path: 'C:\\A;"C:\\B C";relative;;'})), ['C:\\A', 'C:\\B C'])
})

test('version managers contribute each installed version, newest first, within a bound', async t => {
  const home = await root(t)
  for (const version of ['v18.20.0', 'v22.3.0', 'v22.12.0']) await mkdir(join(home, '.nvm', 'versions', 'node', version, 'bin'), {recursive: true})
  const account = new Account('linux', home, {})
  const nvm = await searchPaths.find(path => path.name === 'nvm')!.directories(account, signal())
  assert.deepEqual(nvm.slice(0, 3), ['v22.12.0', 'v22.3.0', 'v18.20.0'].map(version => join(home, '.nvm', 'versions', 'node', version, 'bin')))
  const named = join(home, '.nvm', 'versions', 'node', 'Vendor Build', 'bin')
  await mkdir(named, {recursive: true})
  assert.ok((await searchPaths.find(path => path.name === 'nvm')!.directories(account, signal())).includes(named))
  for (let index = 0; index < 13; index++) await mkdir(join(home, '.nvm', 'versions', 'node', 'v1.' + index), {recursive: true})
  const bounded = new Account('linux', home, {})
  await searchPaths.find(path => path.name === 'nvm')!.directories(bounded, signal())
  assert.equal(bounded.incomplete, true, 'a truncated listing keeps absence unknown')
})

test('discovery environment precedence follows the selected OS variable identity', async () => {
  const runtime = {LocalAppData: 'C:\\Runtime', Path: 'C:\\Runtime\\bin', VENDOR_INSTALL_DIR: 'C:\\RuntimeVendor'}
  const user = {LOCALAPPDATA: 'C:\\User', PATH: 'C:\\User\\bin', vendor_install_dir: 'C:\\UserVendor'}
  const registered = mergeEnvironment('win32', runtime, user)
  assert.deepEqual(registered, {LOCALAPPDATA: 'C:\\User', PATH: 'C:\\User\\bin', VENDOR_INSTALL_DIR: 'C:\\UserVendor'})
  const windows = new Account('win32', 'C:\\User', registered, {localappdata: 'D:\\Supplied', Path: 'D:\\Supplied\\bin'})
  const vendor = new Convention('vendor', {win32: [{folder: 'localappdata', path: ['Programs', 'Vendor']}, {variable: 'VENDOR_INSTALL_DIR'}]})
  assert.deepEqual(await vendor.directories(windows, signal()), ['D:\\Supplied\\Programs\\Vendor', 'C:\\UserVendor'])
  assert.deepEqual(await new PathVariable().directories(windows), ['D:\\Supplied\\bin'])
  const unix = new Account('linux', '/home/person', {PATH: '/bin', Path: '/other', HOME: '/old'}, {HOME: '/new'})
  assert.deepEqual(await new PathVariable().directories(unix), ['/bin'])
  assert.equal(unix.variable('Path'), '/other')
  assert.equal(unix.variable('HOME'), '/new')
  assert.equal(unix.variable('constructor'), undefined)
  assert.equal(unix.variable('__proto__'), undefined)
})

test('npm prefixes come from the variable and the user npmrc, never from running npm', async t => {
  shortReads(t)
  const home = await root(t)
  await writeFile(join(home, '.npmrc'), 'registry=https://example.invalid\n  prefix = "~/global-npm"  \n')
  const account = new Account('linux', home, {npm_config_prefix: '/opt/npm'})
  assert.deepEqual(await new NpmPrefix().directories(account, signal()), ['/opt/npm/bin', join(home, 'global-npm', 'bin')])
  await writeFile(join(home, '.npmrc'), 'prefix=/incomplete\n' + '#'.repeat(65536))
  const oversized = new Account('linux', home)
  assert.deepEqual(await new NpmPrefix().directories(oversized, signal()), [])
  assert.equal(oversized.incomplete, true, 'A prefix from an oversized configuration is not a complete observation')
  const windows = new Account('win32', 'C:\\Users\\person', {NPM_CONFIG_PREFIX: 'D:\\npm'})
  assert.deepEqual(await new NpmPrefix().directories(windows, signal()), ['D:\\npm', 'C:\\Users\\person\\AppData\\Roaming\\npm'])
})

test('vendor locations validate as data and resolve in the observed account', async () => {
  assert.throws(() => new Convention('bad', {linux: [{folder: 'home', path: ['..', 'escape']}]}), /Invalid/)
  assert.throws(() => new Convention('bad', {linux: [{folder: 'home', variable: 'BOTH'}]}), /Invalid/)
  const vendor = new Convention('vendor', {linux: [{variable: 'VENDOR_INSTALL_DIR'}, {folder: 'home', path: ['.vendor', 'bin']}],
    win32: [{folder: 'localappdata', path: ['Programs', 'Vendor']}]})
  assert.deepEqual(vendor.variables, ['VENDOR_INSTALL_DIR'])
  assert.deepEqual(await vendor.directories(new Account('linux', '/home/person', {VENDOR_INSTALL_DIR: '/srv/vendor'}), signal()), ['/srv/vendor', '/home/person/.vendor/bin'])
  assert.deepEqual(await vendor.directories(new Account('win32', 'C:\\Users\\person', {}), signal()), ['C:\\Users\\person\\AppData\\Local\\Programs\\Vendor'])
  assert.deepEqual(discoveryEnvironment({VENDOR_INSTALL_DIR: '/x', SECRET_TOKEN: 'no', Path: 'C:\\A'},
    [{id: 'vendor', title: 'Vendor', args: [], commands: {}, locations: vendor.locations}]), {VENDOR_INSTALL_DIR: '/x', Path: 'C:\\A'})
})

test('a Windows npm shim resolves to its owning package\'s Node bin without running it', async t => {
  shortReads(t)
  const prefix = await root(t), script = join(prefix, 'node_modules', '@vendor', 'agent', 'dist', 'index.js')
  await mkdir(join(prefix, 'node_modules', '@vendor', 'agent', 'dist'), {recursive: true})
  await writeFile(script, '#!/usr/bin/env node\nprocess.exit(1)\n')
  await writeFile(join(prefix, 'node_modules', '@vendor', 'agent', 'package.json'), JSON.stringify({name: '@vendor/agent', bin: {agent: 'dist/index.js'}}))
  // The exact text npm/cmd-shim 9.0.2 writes for a `#!/usr/bin/env node` bin.
  await writeFile(join(prefix, 'agent.cmd'), '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n'
    + 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\n'
    + 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\@vendor\\agent\\dist\\index.js" %*\r\n')
  assert.deepEqual(await resolveEntrypoint(join(prefix, 'agent.cmd'), {}, 'win32', posix), {resolved: join(prefix, 'agent.cmd')}, 'a bridge receives its shim unresolved')
  assert.deepEqual(await resolveEntrypoint(join(prefix, 'agent.cmd'), {packages: ['@vendor/agent']}, 'win32', posix), {resolved: script, interpreter: 'node'})
  assert.equal(await resolveEntrypoint(join(prefix, 'agent.cmd'), {packages: ['@other/agent']}, 'win32', posix), undefined, 'another package cannot claim the shim')
  const candidate = {id: 'x', profile: 'agent', title: 'Agent', platform: 'win32', path: join(prefix, 'agent.cmd'), resolved: script, args: ['acp'],
    interpreter: 'node' as const, observation: {device: '0', inode: '0', bytes: '1', modified: '0', changed: '0'}}
  assert.deepEqual(entrypointLaunch(candidate, 'node.exe'), {command: 'node.exe', args: [script, 'acp']})
  const {interpreter: _, ...native} = candidate
  assert.deepEqual(entrypointLaunch(native, 'node.exe'), {command: join(prefix, 'agent.cmd'), args: ['acp']})
  await writeFile(script, '#!/bin/sh\nexit 1\n')
  assert.equal(await resolveEntrypoint(join(prefix, 'agent.cmd'), {packages: ['@vendor/agent']}, 'win32', posix), undefined, 'only a Node bin is started by the Node runtime')
})

test('discovery refuses special files without waiting for a writer', {skip: process.platform === 'win32'}, async t => {
  const home = await root(t), path = join(home, 'source.exe')
  execFileSync('mkfifo', [path], {timeout: 10000})
  // A blocked filesystem open cannot observe cancellation. Isolate it so a
  // regression cannot keep this test worker alive after its deadline.
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import {Account} from ${JSON.stringify(new URL('../adapters/discovery/account.ts', import.meta.url).href)}
    import {resolveEntrypoint} from ${JSON.stringify(new URL('../adapters/discovery/entrypoints.ts', import.meta.url).href)}
    const account = new Account(process.platform, process.argv[1])
    assert.deepEqual(await Promise.all([account.text(process.argv[1], AbortSignal.timeout(1000)),
      resolveEntrypoint(process.argv[1], {}, process.platform, (await import('node:path')).posix)]), [undefined, undefined])
    assert.equal(account.incomplete, true)
  `, path], {timeout: 10000, killSignal: 'SIGKILL'})
})

test('one directory listing serves every profile and keeps executable and link semantics', async t => {
  const base = await root(t), bin = join(base, 'bin'), workspace = join(base, 'workspace'), store = join(base, 'store')
  await Promise.all([mkdir(bin), mkdir(workspace), mkdir(store)])
  await writeFile(join(store, 'first-1.0'), '#!/bin/sh\n', {mode: 0o700})
  await symlink(join(store, 'first-1.0'), join(bin, 'first'))
  await writeFile(join(bin, 'second'), '#!/bin/sh\n', {mode: 0o600})
  const profiles: RuntimeProfile[] = Array.from({length: 40}, (_, index) => ({id: 'p' + index, title: 'Profile ' + index, args: [], commands: {[process.platform]: ['missing' + index]}}))
  profiles.push({id: 'first', title: 'First', args: ['acp'], commands: {[process.platform]: ['first']}}, {id: 'second', title: 'Second', args: [], commands: {[process.platform]: ['second']}})
  const paths = Array.from({length: 100}, (_, index) => join(base, 'absent' + index)).concat(bin)
  const {candidates, incomplete} = await discoverRuntimes(profiles, {platform: process.platform, paths, workspace}, signal())
  assert.equal(incomplete, false)
  assert.deepEqual(candidates.map(item => [item.profile, item.path, item.resolved, item.link]), [['first', join(bin, 'first'), join(store, 'first-1.0'), join(store, 'first-1.0')]])
  assert.deepEqual(await resolveEntrypoint(join(bin, 'first'), {}, process.platform, posix), {resolved: join(store, 'first-1.0'), link: join(store, 'first-1.0')})
})

test('local discovery finds a vendor directory outside the inherited search path', {skip: process.platform !== 'linux'}, async t => {
  const home = await root(t), workspace = join(home, 'workspace'), vendor = join(home, '.vendor', 'bin')
  await mkdir(workspace); await mkdir(vendor, {recursive: true})
  await writeFile(join(vendor, 'agent'), '#!/bin/sh\n', {mode: 0o700})
  const source = new LocalExecutableSource(workspace, {PATH: '/nonexistent'}, home)
  const profile: RuntimeProfile = {id: 'agent', title: 'Agent', args: ['acp'], commands: {linux: ['agent']}, locations: {linux: [{folder: 'home', path: ['.vendor', 'bin']}]}}
  const {candidates} = await source.scan([profile], signal())
  assert.deepEqual(candidates.map(item => item.path), [join(vendor, 'agent')])
  assert.equal((await source.review(candidates[0]!, [profile], signal())).candidate.id, candidates[0]!.id)
  const wrongCase = new LocalExecutableSource(workspace, {Path: vendor}, home)
  const {locations: _locations, ...withoutVendor} = profile
  assert.deepEqual((await wrongCase.scan([withoutVendor], signal())).candidates, [], 'Unix Path is not PATH')
  await assert.rejects(new LocalExecutableSource(join(home, 'missing'), {}, home).scan([profile], signal()), {code: 'ENOENT'})
})
