import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {cp, readFile, symlink} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {basename, dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {execFileSync, fork} from 'node:child_process'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {history} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession, input: {diagnose?: boolean; nativeNode?: string; finite?: boolean} = {}) {
  // Chromium's documented evaluation flags are confined to this isolated launch.
  // The packaged application has no media-permission or account bypass.
  await session.close()
  await session.launch(undefined, {credentials: false, audio: 'synthetic'})
  await session.connectLocal()
  const local = session.api, {page, expect} = session
  // Native child processes do not inherit the bridge's import hooks. Stage the
  // captured subject beside the pinned Windows dependency tree, never Linux
  // optional packages or the user's installed machine.
  const subject = join(session.profile, 'audio-subject')
  await cp(fileURLToPath(new URL('../../', import.meta.url)), subject, {recursive: true, filter: path => basename(path) !== 'node_modules'})
  const packaged = resolve(dirname(process.execPath), '../host')
  await symlink(join(packaged, 'node_modules'), join(subject, 'node_modules'), 'junction')
  const production: Record<string, string> = {}
  for (const name of ['component', 'connection', 'protocol', 'worker', 'ice', 'native']) {
    const path = 'components/webrtc/' + name + '.ts'
    const original = await readFile(join(subject, path)), installed = await readFile(join(packaged, path))
    assert.deepEqual(original, installed, 'Captured media source must match the manifest-pinned distribution: ' + path)
    production[path] = createHash('sha256').update(installed).digest('hex')
  }
  const {nativeDigest, windowsNativeCorrected} = await import(pathToFileURL(join(subject, 'components/webrtc/native.ts')).href)
  const binary = nativeDigest(await readFile(join(packaged, 'node_modules/@roamhq/wrtc-win32-x64/wrtc.node')))
  assert.equal(binary, windowsNativeCorrected)
  await session.evidence.json('native-artifact', {production, binary})
  const {clientAudioFixture, audioSources} = await import(pathToFileURL(join(subject, 'tests/fixtures/client-audio.ts')).href) as typeof import('../../tests/fixtures/client-audio.ts')
  await session.evidence.json('native-runtime', {node: process.version, dependencies: 'manifest-pinned Windows runtime', source: 'captured trial snapshot'})
  if (input.diagnose) {
    const executable = input.nativeNode ?? process.execPath
    await session.evidence.json('native-probe-runtime', {sha256: createHash('sha256').update(await readFile(executable)).digest('hex'),
      version: execFileSync(executable, ['--version'], {encoding: 'utf8', timeout: 5000}).trim()})
    const child = fork(join(subject, 'components/webrtc/worker.ts'), [], {execPath: executable, execArgv: [], serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
      env: Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))})
    let stderr = '', ready = false, overflow = false
    const messages: unknown[] = []
    child.stderr!.on('data', bytes => {stderr = (stderr + bytes).slice(0, 32768)})
    child.on('message', (value: any) => {
      if (messages.length < 16) messages.push(value); else overflow = true
      if (value.op === 'ready') {ready = true; child.send({op: 'close'})}
    })
    const result = new Promise(resolve => {child.once('exit', (code, signal) => resolve({code, signal})); child.once('error', error => resolve({error: String(error)}))})
    const timer = setTimeout(() => child.kill(), 5000)
    child.send({op: 'init', iceServers: [], relay: false, seconds: 2})
    try {await session.evidence.json('native-probe', {exit: await result, ready, stderr, messages, overflow})} finally {clearTimeout(timer)}
    assert.equal(overflow, false, 'Native initialization observations must fit their bound')
    const stages = execFileSync(executable, [join(subject, 'evals/fixtures/webrtc-native-probe.ts')], {
      cwd: subject, encoding: 'utf8', timeout: 10000, maxBuffer: 65536,
      env: Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))})
    await session.evidence.text('native-stages', stages)
    assert.equal(JSON.parse(stages).stage, 'ready', 'First native capability observation must be correct without warmup')
    assert.ok(ready, 'The isolated native worker must reach readiness; inspect native-probe')
  }
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const f = await clientAudioFixture(async () => [account], new URL(page.url()).origin)
  try {
    await session.connectRemote(f.connection)
    await page.setViewportSize({width: 1100, height: 850})
    await page.evaluate(() => {
      const value = {captures: 0, streams: [] as MediaStream[], peers: [] as RTCPeerConnection[]}
      ;(window as any).audioEvidence = value
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async constraints => {value.captures++; const stream = await capture(constraints); value.streams.push(stream); return stream}
      const Peer = RTCPeerConnection
      window.RTCPeerConnection = class extends Peer {constructor(config?: RTCConfiguration) {super(config); value.peers.push(this)}}
    })
    const observe = () => page.evaluate(async () => {
      const value = (window as any).audioEvidence as {captures: number; streams: MediaStream[]; peers: RTCPeerConnection[]}
      const peer = value.peers.at(-1)
      let received = 0
      if (peer) (await peer.getStats()).forEach(report => {if (report.type === 'inbound-rtp') received += report.bytesReceived ?? 0})
      return {captures: value.captures, tracks: value.streams.flatMap(stream => stream.getTracks().map(track => track.readyState)),
        muted: value.streams[0]?.getAudioTracks()[0]?.enabled === false, peer: peer?.connectionState, received}
    })
    if (input.finite) {
      const root = await f.machine.prepare(packageBundle(buildComposition([audioSources[1]!], 'session', [], f.grants),
        {name: 'test/standalone-audio', version: '1'}, {session: {title: 'Standalone audio', description: 'One explicitly connected media use', entry: 'session'}}), f.grants)
      await f.machine.selectInstallation('standalone-audio', 0, root)
      const agent = (await f.api.info(session.signal)).agents.find(agent => agent.name === 'session')!
      assert.equal(agent.conversation, false)
      const instance = await f.api.startAgent(agent.id, 'standalone-audio', session.signal)
      await history(page)
      await page.getByTestId('instance-' + instance).getByRole('button', {name: /^Open instance of /}).click()
      await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveCount(0)
    } else {
      await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Open audio')
      await page.getByRole('button', {name: 'Send', exact: true}).click()
    }
    await expect(page.getByRole('button', {name: 'Connect audio', exact: true})).toBeVisible()
    const before = (await observe()).captures
    await page.getByRole('button', {name: 'Connect audio', exact: true}).click()
    await expect(page.getByText('Audio connected.', {exact: true})).toBeVisible({timeout: 30000})
    const call = f.machine.executions.flatMap(execution => execution.calls).find(call => call.target?.id === 'rtc.open_audio' && !call.outcome)!
    const connection = f.transport.resource.connection(call.id)!
    assert.ok(connection)
    let samples = 0, submitted = 0
    const reading = new AbortController()
    const inputFrames = (async () => {try {while (!reading.signal.aborted) {
      const frame = await connection.receive(reading.signal); if (!frame) break; samples += frame.samples.length
    }} catch (error) {if (!reading.signal.aborted) throw error}})()
    try {
      for (let frame = 0; frame < 80; frame++) {
        const pcm = Int16Array.from({length: 480}, (_, i) => Math.round(8000 * Math.sin(2 * Math.PI * 660 * (submitted + i) / 48000)))
        if (connection.write(pcm, connection.generation).status === 'accepted') submitted += pcm.length
        await delay(10, undefined, {signal: session.signal})
      }
      await expect.poll(() => samples).toBeGreaterThan(4800)
    } finally {reading.abort(); await inputFrames}
    const connected = await observe()
    await session.evidence.save('audio.png', await page.screenshot(), 'image/png')
    await page.getByRole('button', {name: 'Mute microphone', exact: true}).click()
    const muted = (await observe()).muted
    await page.getByRole('button', {name: 'End audio', exact: true}).click()
    await expect.poll(async () => (await observe()).tracks.every(state => state === 'ended')).toBe(true)
    await expect.poll(async () => !!(await f.machine.read(call.id)).outcome).toBe(true)
    const ended = await observe(), outcome = (await f.machine.read(call.id)).outcome
    await page.getByRole('button', {name: 'Connect audio', exact: true}).click()
    await expect(page.getByText('Audio could not connect. Check microphone permission and connectivity before starting a new session.', {exact: true})).toBeVisible()
    const restoredCaptures = (await observe()).captures
    if (input.finite) assert.equal(f.requests, 0, 'A finite media view requires neither a conversation nor model inference')
    await session.evidence.json('result', {capture: 'synthetic', finite: input.finite === true, requests: f.requests,
      before, connected, samples, submitted, muted, ended, outcome, restoredCaptures})
  } finally {
    await session.evidence.save('controlled-history.bundle', f.api.export(undefined, AbortSignal.timeout(10000), {bytes: 16777216, values: 100000}), 'application/json')
    // DesktopSession captures its current API before this controlled owner ends.
    try {await session.capture()}
    finally {try {await session.close()} finally {await f.close()}}
  }
}
