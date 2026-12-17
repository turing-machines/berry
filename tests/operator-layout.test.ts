import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdir, mkdtemp, rm, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {Account} from '../adapters/discovery/account.ts'
import {BerryDirectories} from '../adapters/discovery/berry-directories.ts'
import {runCli} from './fixtures/cli-process.ts'

// These are on-disk product contracts. A change would select another database,
// disconnect a signed-in account or make saved evaluations disappear.
test('operator directories retain their platform identities and explicit profile isolation', () => {
  const roots = (platform: string, home: string, environment: Record<string, string> = {}) => {
    const {data, config, logs, cache} = new BerryDirectories(new Account(platform, home, environment))
    return [data, config, logs, cache]
  }
  assert.deepEqual(roots('linux', '/user', {XDG_DATA_HOME: './relative'}), [
    '/user/.local/share/berry', '/user/.config/berry', '/user/.local/state/berry/logs', '/user/.cache/berry'])
  assert.deepEqual(roots('linux', '/user', {XDG_DATA_HOME: '/data', XDG_CONFIG_HOME: '/cfg', XDG_STATE_HOME: '/state', XDG_CACHE_HOME: '/cache'}),
    ['/data/berry', '/cfg/berry', '/state/berry/logs', '/cache/berry'])
  assert.deepEqual(roots('darwin', '/user'), ['/user/Library/Application Support/Berry', '/user/Library/Application Support/Berry/config',
    '/user/Library/Logs/Berry', '/user/Library/Caches/Berry'])
  const local = String.raw`\\server\local\user`
  const windows = local + '\\Berry'
  assert.deepEqual(roots('win32', 'C:\\Users\\operator', {LOCALAPPDATA: local, APPDATA: 'Z:\\roaming'}),
    [windows, windows + '\\config', windows + '\\logs', windows + '\\cache'])
  assert.deepEqual(roots('darwin', '/user', {BERRY_CONFIG_DIR: '/private'}), ['/private', '/private/config', '/private/logs', '/private/cache'])
  assert.throws(() => roots('linux', '/user', {BERRY_CONFIG_DIR: '.'}), /absolute/)
})

test('the stock installer selects the platform installation and command directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-installer-path-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const env: NodeJS.ProcessEnv = {...process.env, BERRY_INSTALL_DIR: '', BERRY_BIN_DIR: ''}
  if (process.platform === 'win32') {
    const installer = fileURLToPath(new URL('../cli/install.ps1', import.meta.url))
    // Inspect the installer's first filesystem operation before touching the user's Programs folder.
    const probe = `function New-Item { param($ItemType, [switch]$Force, [string[]]$Path)
  [Console]::WriteLine((ConvertTo-Json -Compress @{base=$berryBase; local=$env:LOCALAPPDATA; bin=$berryBin}))
  throw 'end of destination probe'
}
try { & ([ScriptBlock]::Create([IO.File]::ReadAllText($env:BERRY_PATH_PROBE))) } catch { if ($_.Exception.Message -ne 'end of destination probe') { throw } }
exit 0`
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe],
      {env: {...env, BERRY_PATH_PROBE: installer}, encoding: 'utf8', timeout: 15000})
    assert.equal(result.status, 0, result.stderr)
    const {base, local, bin} = JSON.parse(result.stdout)
    assert.equal(base, join(local, 'Berry/cli'))
    assert.equal(bin, join(local, 'Microsoft/WindowsApps'))
    return
  }
  // Stop at the first transfer. No network or user's shell profile is involved.
  const tools = join(root, 'tools')
  await mkdir(tools)
  await writeFile(join(tools, 'curl'), '#!/bin/sh\nexit 73\n', {mode: 0o755})
  const result = spawnSync('sh', [fileURLToPath(new URL('../cli/install.sh', import.meta.url))],
    {env: {...env, HOME: root, PATH: tools + ':' + env.PATH, XDG_DATA_HOME: join(root, 'data')}, timeout: 15000})
  assert.equal(result.status, 73, result.stderr?.toString())
  const base = process.platform === 'darwin' ? join(root, 'Library/Application Support/Berry') : join(root, 'data/berry')
  for (const path of [join(base, 'cli'), join(root, '.local/bin')]) assert.ok((await stat(path)).isDirectory())
})

test('a fresh local runtime starts in its platform data directory when earlier files exist', {timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-fresh-profile-'))
  const env = {HOME: root, USERPROFILE: root, LOCALAPPDATA: join(root, 'local'), APPDATA: join(root, 'roaming'),
    XDG_CONFIG_HOME: join(root, 'cfg'), XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'), BERRY_CONFIG_DIR: '', BERRY_AUTO_UPDATE: '0'}
  const paths = new BerryDirectories(new Account(process.platform, root, env))
  const prior = join(process.platform === 'win32' ? env.APPDATA : env.XDG_CONFIG_HOME, 'berry', 'cli', 'runtime')
  t.after(async () => {
    try {await runCli(['runtime', 'stop'], env)}
    finally {await rm(root, {recursive: true, force: true, maxRetries: 5})}
  })
  await mkdir(prior, {recursive: true})
  await writeFile(join(prior, 'runtime.sqlite'), 'outside the current profile')
  assert.equal((await runCli(['runtime', 'use', 'local'], env)).code, 0)
  const started = await runCli(['runtime', 'start'], env, {signal: t.signal})
  assert.equal(started.code, 0, started.errors)
  const sessions = await runCli(['session', 'list'], env, {signal: t.signal})
  assert.equal(sessions.code, 0, sessions.errors)
  assert.match(sessions.output, /^No matching sessions\./)
  assert.ok((await stat(join(paths.data, 'runtime', 'runtime.sqlite'))).isFile())

  // A checkout must not attach to the operator's running host. A different
  // working directory still uses the same checkout and an explicit profile wins.
  const source = fileURLToPath(new URL('../cli/main.ts', import.meta.url))
  const current = (cwd: string, profile?: string) => {
    const environment: NodeJS.ProcessEnv = {...process.env, ...env}
    if (profile === undefined) delete environment.BERRY_CONFIG_DIR
    else environment.BERRY_CONFIG_DIR = profile
    const result = spawnSync(process.execPath, [source, 'runtime', 'current', '--json'],
      {env: environment, cwd, encoding: 'utf8', timeout: 10000})
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const checkout = current(root)
  assert.notEqual(checkout.profile, paths.data)
  assert.equal(checkout.id, undefined)
  assert.equal(current(prior).profile, checkout.profile)
  assert.ok(current(root, paths.data).id)
})
