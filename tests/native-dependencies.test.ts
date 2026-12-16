import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cpSync, mkdtempSync, mkdirSync, writeFileSync, statSync, readFileSync, readdirSync, rmSync, symlinkSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createConnection, createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {Worker} from 'node:worker_threads'
import {preparePty, stagePty} from '../adapters/computer/native-build.ts'

test('the packaged Windows output relay drains its child and exits after the terminal disconnects', {timeout: 15000}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-conout-')), dependency = join(root, 'node_modules/node-pty')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  for (const path of ['package.json', 'lib', 'prebuilds/win32-x64/conpty.node', 'prebuilds/win32-x64/conpty'])
    cpSync(resolve('node_modules/node-pty', path), join(dependency, path), {recursive: true})
  writeFileSync(join(dependency, 'prebuilds/win32-x64/conpty.pdb'), 'debug symbols')
  stagePty(root, 'win32', 'x64')
  const release = join(dependency, 'build/Release')
  for (const file of ['conpty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe'])
    assert.ok(statSync(join(release, file)).isFile())
  assert.throws(() => statSync(join(dependency, 'prebuilds')), {code: 'ENOENT'})
  assert.ok(readdirSync(release).every(file => !file.endsWith('.pdb')))
  const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\berry-' + randomUUID() : join(root, 'out')
  const source = createServer()
  source.listen(pipe)
  await once(source, 'listening', {signal: t.signal})
  t.after(() => source.close())
  const connected = once(source, 'connection', {signal: t.signal})
  const worker = new Worker(join(dependency, 'lib/worker/conoutSocketWorker.js'), {workerData: {conoutPipeName: pipe}})
  t.after(() => worker.terminate())
  const exit = once(worker, 'exit', {signal: t.signal})
  await once(worker, 'message', {signal: t.signal})
  const reader = createConnection(pipe + '-worker')
  t.after(() => reader.destroy())
  await once(reader, 'connect', {signal: t.signal})
  const [writer] = await connected
  writer.end('last output')
  let output = ''
  for await (const bytes of reader) output += bytes
  assert.equal(output, 'last output')
  assert.deepEqual(await exit, [0])
})

test('Linux PTY reuses a loadable addon across checkouts without downloading headers', {skip: process.platform !== 'linux'}, t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-pty-offline-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  for (const checkout of ['first', 'second']) {
    const directory = join(root, checkout)
    for (const name of ['node-pty', 'node-addon-api']) {
      const source = resolve('node_modules', name)
      cpSync(source, join(directory, 'node_modules', name), {recursive: true,
        filter: path => !['build', 'node-addon-api'].some(output => path.startsWith(join(source, output)))})
    }
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import {createRequire} from 'node:module'
      await import(${JSON.stringify(new URL('../scripts/native-dependencies.ts', import.meta.url).href)})
      createRequire(import.meta.url)('./node_modules/node-pty/build/Release/pty.node')
    `], {cwd: directory, encoding: 'utf8', timeout: 180000, env: {...process.env, BERRY_BUILD_CACHE: join(root, 'cache'),
      npm_config_offline: 'true', npm_config_nodedir: '', npm_package_config_node_gyp_nodedir: '',
      npm_package_config_node_gyp_devdir: join(root, 'headers'), npm_package_config_node_gyp_dist_url: 'http://127.0.0.1:1',
    }})
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const receipt = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line)).find(value => value.build === 'native-pty' && 'reused' in value)
    assert.equal(receipt?.reused, checkout === 'second', result.stdout)
  }
  assert.deepEqual(readFileSync(join(root, 'first/node_modules/node-pty/build/Release/pty.node')),
    readFileSync(join(root, 'second/node_modules/node-pty/build/Release/pty.node')))
})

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
