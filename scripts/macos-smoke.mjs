import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {_electron as electron} from 'playwright-core'
import {verifyMacPackage} from './macos-package.ts'

if (process.platform !== 'darwin') throw new Error('Run the macOS package witness on an actual Mac')
const app = resolve(process.argv[2] ?? `clients/desktop/release/mac${process.arch === 'arm64' ? '-arm64' : ''}/Berry.app`)
const artifact = verifyMacPackage(app)
assert.equal(artifact.arch, process.arch, 'Use the native build for this Mac')
const directory = await mkdtemp(join(tmpdir(), 'berry-macos-smoke-')), profile = join(directory, 'profile')
await mkdir(profile, {mode: 0o700})
const assembly = join(directory, 'machine.yaml')
await writeFile(assembly, 'packages: {berry/local-computer: {version: "3"}, berry/vault: {version: "1"}}\nentry: null\ncapabilities: []\npermissions: []\nlimits: {calls: 32, steps: 64, concurrency: 2, timeout: 30000}\n')
const environment = {LANG: 'en_US.UTF-8', ...Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []))}
let application
const report = {artifact, directory, status: 'running'}
console.log('macOS package evidence: ' + directory)
try {
  const locale = spawnSync('/usr/bin/locale', ['charmap'], {encoding: 'utf8', timeout: 5000,
    env: {PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8'}})
  await writeFile(join(directory, 'locale.log'), locale.stdout + locale.stderr)
  assert.equal(locale.status, 0, 'Native locale query failed; inspect locale.log')
  assert.equal(locale.stdout.trim().toUpperCase(), 'UTF-8', 'The standalone host needs an available native UTF-8 locale')
  application = await electron.launch({executablePath: join(app, 'Contents/MacOS/Berry'),
    args: [`--user-data-dir=${profile}`, '--client-port=0'], timeout: 60000,
    env: {...environment, HOME: profile, BERRY_SERVER_PORT: '0', BERRY_MACHINE_CONFIG: assembly}})
  const page = await application.firstWindow()
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:/, {timeout: 30000})
  const connected = await page.evaluate(() => window.berry.connection())
  const response = await fetch(connected.url + '/machine', {headers: {authorization: 'Bearer ' + connected.token}, signal: AbortSignal.timeout(5000)})
  assert.equal(response.status, 200)
  const identity = await response.json()
  const native = await application.evaluate(({app, BrowserWindow, Menu}) => ({
    packaged: app.isPackaged, profile: app.getPath('userData'), platform: process.platform, arch: process.arch,
    executable: process.execPath,
    windows: BrowserWindow.getAllWindows().length, menus: Menu.getApplicationMenu()?.items.map(item => item.label),
  }))
  assert.equal(native.packaged, true)
  assert.equal(native.profile, profile)
  assert.equal(native.platform, 'darwin')
  assert.equal(native.arch, artifact.arch)
  assert.equal(native.executable, join(app, 'Contents/MacOS/Berry'))
  assert.ok(native.menus.includes('Edit'), 'Native editing roles must remain available')
  await page.screenshot({path: join(directory, 'window.png')})
  // This subprocess loads the shipped backend and its native addons, rather
  // than substituting the source checkout or Electron's Node ABI.
  const runtime = join(app, 'Contents/Resources/runtime'), host = join(runtime, 'host')
  const program = `
    import assert from 'node:assert/strict'
    import {realpathSync} from 'node:fs'
    import {mkdir} from 'node:fs/promises'
    import {createRequire} from 'node:module'
    import {setTimeout as delay} from 'node:timers/promises'
    import {Workspace} from ${JSON.stringify(pathToFileURL(join(host, 'adapters/workspace/workspace.ts')).href)}
    import {Pty} from ${JSON.stringify(pathToFileURL(join(host, 'components/computer/pty.ts')).href)}
    import {SystemClock} from ${JSON.stringify(pathToFileURL(join(host, 'adapters/clock/system.ts')).href)}
    import {processBoot} from ${JSON.stringify(pathToFileURL(join(host, 'components/computer/boot.ts')).href)}
    import {nativeImplementation, verifyWebRTCNative} from ${JSON.stringify(pathToFileURL(join(host, 'components/webrtc/native.ts')).href)}
    import {WebRTCAudioConnection} from ${JSON.stringify(pathToFileURL(join(host, 'components/webrtc/connection.ts')).href)}
    import {gatherIce} from ${JSON.stringify(pathToFileURL(join(host, 'adapters/webrtc/gathering.ts')).href)}
    import {observeMacProcesses} from ${JSON.stringify(pathToFileURL(join(host, 'components/computer/process-observation.ts')).href)}
    const root = ${JSON.stringify(join(directory, 'workspace'))}
    await mkdir(root)
    const workspace = new Workspace(root)
    const signal = AbortSignal.timeout(30000)
    const created = await workspace.write(root + '/Résumé 🍓.txt', 'Exact Unicode bytes', undefined, signal)
    assert.equal((await workspace.read(root + '/Résumé 🍓.txt', signal)).version, created.version)
    await assert.rejects(workspace.write('../escape', 'Refuse', undefined, signal))
    assert.ok(await processBoot({}))
    verifyWebRTCNative()
    const rtc = createRequire(${JSON.stringify(pathToFileURL(join(host, 'package.json')).href)})('@roamhq/wrtc')
    const peer = new rtc.RTCPeerConnection({iceServers: []})
    let media
    let sink, frames = 0, nonzeroSamples = 0
    peer.ontrack = event => {
      sink = new rtc.nonstandard.RTCAudioSink(event.track)
      sink.ondata = frame => {
        frames++
        for (const sample of frame.samples) if (Math.abs(sample) > 100) nonzeroSamples++
      }
    }
    const wait = async condition => {
      while (!condition()) {signal.throwIfAborted(); await delay(10, undefined, {signal})}
    }
    try {
      media = await WebRTCAudioConnection.open([], false, 25, signal)
      assert.equal(media.read().native, nativeImplementation())
      await peer.setRemoteDescription(await media.offer())
      await peer.setLocalDescription(await peer.createAnswer())
      const answer = await gatherIce(peer, signal, AbortSignal.timeout(7000))
      await media.answer(answer.sdp)
      await wait(() => peer.connectionState === 'connected')
      const samples = new Int16Array(480)
      for (let frame = 0; frame < 200; frame++) {
        for (let index = 0; index < samples.length; index++)
          samples[index] = Math.round(12000 * Math.sin(2 * Math.PI * 440 * (frame * 480 + index) / 48000))
        await media.writable(media.generation, signal)
        assert.equal(media.write(samples, media.generation).status, 'accepted')
        await delay(10, undefined, {signal})
      }
      await media.drain(media.generation, signal)
      await wait(() => frames >= 10 && nonzeroSamples > 4800)
    } finally {sink?.stop(); peer.close(); if (media) {await media.close(); await media.done}}
    assert.equal(media.read().release, 'confirmed')
    assert.equal(media.read().forced, false)
    console.log(JSON.stringify({webrtc: media.read(), frames, nonzeroSamples,
      scope: 'Synthetic PCM through the signed packaged worker, SDK and local RTP; no physical audio or public relay'}))
    const observed = await observeMacProcesses(${JSON.stringify(join(host, `components/computer/runtime/darwin-${artifact.arch}/process-observation`))})
    assert.equal(observed.get(process.pid), realpathSync(process.execPath))
    const terminal = new Pty({command: process.execPath, args: ['-e', "process.stdout.write('macOS PTY')"], cwd: workspace.root,
      timeout: 10000, bytes: 65536, terminal: {cols: 80, rows: 24}}, {PATH: process.env.PATH ?? ''}, new SystemClock())
    await terminal.done
    assert.equal((await terminal.read()).exitCode, 0)
    assert.match((await terminal.read()).screen.lines.join('\\n'), /macOS PTY/)
    await workspace.close()
    process.stdout.write('Packaged native facilities passed', () => process.exit(0))
  `
  const backend = spawnSync(join(runtime, 'node/bin/node'), ['--input-type=module', '-e', program], {
    cwd: host, env: {...environment, HOME: profile}, timeout: 45000, encoding: 'utf8', maxBuffer: 65536})
  await writeFile(join(directory, 'native.log'), backend.stdout + backend.stderr)
  assert.equal(backend.status, 0, 'Packaged native facilities failed; inspect native.log')
  const audio = spawnSync(join(host, 'components/audio/runtime/avfoundation'), ['self-test'], {
    env: {...environment, HOME: profile}, timeout: 10000, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024})
  await writeFile(join(directory, 'audio-native.log'), audio.stdout + audio.stderr)
  assert.equal(audio.status, 0, 'The signed packaged audio helper failed; inspect audio-native.log')
  assert.equal(JSON.parse(audio.stdout).selfTest, true)
  await application.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().forEach(window => window.close()))
  assert.equal((await fetch(connected.url + '/machine', {headers: {authorization: 'Bearer ' + connected.token}, signal: AbortSignal.timeout(5000)})).status, 200,
    'Closing a window must retain the machine')
  await application.evaluate(({app}) => app.emit('activate'))
  const reopened = await application.firstWindow()
  await reopened.waitForURL(/^http:\/\/127\.0\.0\.1:/, {timeout: 30000})
  report.machineId = identity.machineId
  report.native = native
  await application.close(); application = undefined
  await assert.rejects(readFile(join(profile, 'machine/connection.json')), {code: 'ENOENT'})
  assert.equal(verifyMacPackage(app).identity, artifact.identity, 'The exercised package must retain its original bytes')
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = error.message
  throw error
} finally {
  try {await application?.close()}
  finally {await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')}
}
console.log(JSON.stringify(report))
