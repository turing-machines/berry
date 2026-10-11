import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {mkdir, readFile, symlink, writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {execFileSync, fork} from 'node:child_process'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {history} from '../../tests/fixtures/client-navigation.ts'
import {iceEndpoint} from '../../components/webrtc/ice.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {sourcePath, type Snapshot} from '../snapshot.ts'

export default async function run(session: DesktopSession, input: {diagnose?: boolean; nativeNode?: string; quality?: boolean; stream?: boolean; burst?: boolean; finite?: boolean; externalRelay?: string; expectedRelayAddress?: string} = {}) {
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
  const source = fileURLToPath(new URL('../../', import.meta.url))
  const captured: Snapshot = JSON.parse(await readFile(join(source, 'snapshot.json'), 'utf8'))
  assert.equal(createHash('sha256').update(JSON.stringify(captured.files)).digest('hex'), captured.hash)
  // Qualification adds build outputs, Git metadata and a Linux download-cache
  // symlink beside the capture. Only original captured files are trial inputs.
  for (const [name, digest] of Object.entries(captured.files)) {
    sourcePath(source, name)
    const bytes = await readFile(join(source, name))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, 'Captured audio input changed: ' + name)
    const destination = join(subject, name)
    await mkdir(dirname(destination), {recursive: true})
    await writeFile(destination, bytes, {flag: 'wx'})
  }
  const packaged = resolve(dirname(process.execPath), '../host')
  await symlink(join(packaged, 'node_modules'), join(subject, 'node_modules'), 'junction')
  const production: Record<string, string> = {}
  for (const name of ['component', 'connection', 'protocol', 'worker', 'ice', 'native']) {
    const path = 'components/webrtc/' + name + '.ts'
    const original = await readFile(join(subject, path)), installed = await readFile(join(packaged, path))
    assert.deepEqual(original, installed, 'Captured media source must match the manifest-pinned distribution: ' + path)
    production[path] = createHash('sha256').update(installed).digest('hex')
  }
  for (const path of ['adapters/webrtc/gathering.ts']) {
    const original = await readFile(join(subject, path)), installed = await readFile(join(packaged, path))
    assert.deepEqual(original, installed, 'Captured ICE source must match the pinned distribution: ' + path)
    production[path] = createHash('sha256').update(installed).digest('hex')
  }
  if (input.quality) {
    const path = 'machine/audio-attachment.ts'
    const original = await readFile(join(subject, path)), installed = await readFile(join(packaged, path))
    assert.deepEqual(original, installed, 'Captured attachment must match the pinned distribution')
    production[path] = createHash('sha256').update(installed).digest('hex')
    if (input.burst) {
      const profile = 'components/gemini-live/models.yaml'
      const bytes = await readFile(join(packaged, profile))
      assert.deepEqual(await readFile(join(subject, profile)), bytes)
      production[profile] = createHash('sha256').update(bytes).digest('hex')
    }
  }
  const selectionPath = 'components/webrtc/native-selection.json'
  const selectionBytes = await readFile(join(packaged, selectionPath)).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (selectionBytes) await writeFile(join(subject, selectionPath), selectionBytes, {flag: 'wx'})
  const {nativeDigest, windowsNativeCorrected, nativeImplementation, verifyWebRTCNative} = await import(pathToFileURL(join(subject, 'components/webrtc/native.ts')).href)
  verifyWebRTCNative()
  const selection = selectionBytes ? JSON.parse(selectionBytes.toString('utf8')) : undefined
  const binary = nativeDigest(await readFile(join(packaged, 'node_modules/@roamhq/wrtc-win32-x64/wrtc.node')))
  assert.equal(binary, selection?.sha256 ?? windowsNativeCorrected)
  await session.evidence.json('native-artifact', {production, binary, nativeImplementation, ...(selection ? {selection} : {})})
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
  let audio: {configuration: Json; secrets: SecretResolver} | undefined
  if (input.externalRelay) {
    assert.ok(iceEndpoint(input.externalRelay) && typeof input.expectedRelayAddress === 'string')
    const issuer = session.credential('BERRY_TURN_TEST_ISSUER')
    assert.ok(issuer.length >= 32 && issuer.length <= 4096)
    audio = {configuration: {iceServers: [{url: input.externalRelay, issuer: 'native-issuer'}], relay: true, maxSeconds: 60, maxConnections: 2,
      client: {iceServers: [{url: input.externalRelay, secret: 'client-issuer'}], relay: true, ttlSeconds: 90}},
    secrets: {version: 'evaluation', use: async (name, destination) => {
      assert.ok(['native-issuer', 'client-issuer'].includes(name))
      assert.equal(destination, name === 'native-issuer' ? 'webrtc-issuer:rtc' : 'webrtc-client:rtc')
      return {value: issuer, version: 'isolated-windows-media'}
    }}}
    await session.evidence.json('turn/deployment', {url: input.externalRelay, expectedRelayAddress: input.expectedRelayAddress, managedByTrial: false})
  }
  const f = await clientAudioFixture(async () => [account], new URL(page.url()).origin, audio)
  try {
    await session.connectRemote(f.connection)
    await page.setViewportSize({width: 1100, height: 850})
    await page.evaluate(quality => {
      const value = {captures: 0, streams: [] as MediaStream[], peers: [] as RTCPeerConnection[]}
      ;(window as any).audioEvidence = value
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async constraints => {value.captures++; const stream = await capture(constraints); value.streams.push(stream); return stream}
      const Peer = RTCPeerConnection
      window.RTCPeerConnection = class extends Peer {constructor(config?: RTCConfiguration) {
        super(config); value.peers.push(this)
        if (quality) this.addEventListener('track', event => {
          const chunks: Blob[] = [], recorder = new MediaRecorder(new MediaStream([event.track]), {mimeType: 'audio/webm;codecs=opus'})
          recorder.ondataavailable = event => chunks.push(event.data)
          ;(window as any).qualityCapture = () => new Promise<number[]>(resolve => {
            recorder.onstop = async () => resolve([...new Uint8Array(await new Blob(chunks).arrayBuffer())])
            recorder.stop()
          })
          recorder.start()
        })
      }}
    }, input.quality === true)
    const observe = () => page.evaluate(async () => {
      const value = (window as any).audioEvidence as {captures: number; streams: MediaStream[]; peers: RTCPeerConnection[]}
      const peer = value.peers.at(-1)
      let received = 0, candidates = null
      if (peer) {
        const stats = await peer.getStats()
        stats.forEach(report => {if (report.type === 'inbound-rtp') received += report.bytesReceived ?? 0})
        const transport = [...stats.values()].find(report => report.type === 'transport' && report.selectedCandidatePairId)
        const pair = transport && stats.get(transport.selectedCandidatePairId)
        if (pair) candidates = {local: stats.get(pair.localCandidateId)?.candidateType, remote: stats.get(pair.remoteCandidateId)?.candidateType,
          localAddress: stats.get(pair.localCandidateId)?.address ?? null, remoteAddress: stats.get(pair.remoteCandidateId)?.address ?? null,
          relayProtocol: stats.get(pair.localCandidateId)?.relayProtocol ?? null}
      }
      return {captures: value.captures, tracks: value.streams.flatMap(stream => stream.getTracks().map(track => track.readyState)),
        muted: value.streams[0]?.getAudioTracks()[0]?.enabled === false, peer: peer?.connectionState, received, candidates}
    })
    if (input.finite) {
      const root = await f.machine.prepare(packageBundle(buildComposition([audioSources()[1]!], 'session', [], f.grants),
        {name: 'test/standalone-audio', version: '1'}, {session: {title: 'Standalone audio', description: 'One explicitly connected media use', entry: 'session'}}), f.grants)
      await f.machine.selectInstallation('standalone-audio', 0, root)
      const agent = (await f.api.info(session.signal)).agents.find(agent => agent.selection?.preparation === root)
      assert.ok(agent, 'The prepared standalone audio agent must be publicly available')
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
    if (input.externalRelay) await session.evidence.json('turn/connected', await observe())
    if (input.quality) {
      const source = Int16Array.from({length: 24000 * 8}, (_, i) => Math.round(8000 * Math.sin(2 * Math.PI * 997 * i / 24000)))
      const attachment = connection.attach({invocation: 'quality-model', sender: 'quality-sender', source: call.id, milliseconds: 10000}, session.signal)
      try {
        await delay(300, undefined, {signal: session.signal})
        if (input.burst) {
          const {geminiLiveDescriptor} = await import(pathToFileURL(join(subject, 'components/gemini-live/component.ts')).href) as typeof import('../../components/gemini-live/component.ts')
          attachment.startOutput(geminiLiveDescriptor('gemini-live', 'conversation').output_audio!.max_buffer_samples!)
          attachment.write(source)
          await attachment.finishOutput()
        } else if (input.stream) {
          attachment.startOutput(120000)
          for (let offset = 0; offset < source.length; offset += 2400) {
            attachment.write(source.slice(offset, offset + 2400))
            await delay(75, undefined, {signal: session.signal})
          }
          await attachment.finishOutput()
        } else await attachment.play(source)
        await delay(300, undefined, {signal: session.signal})
        const recorded = await page.evaluate(async () => await (window as any).qualityCapture() as number[])
        await session.evidence.save('quality/source.pcm', Buffer.from(source.buffer), 'application/octet-stream')
        await session.evidence.save('quality/received.webm', Buffer.from(recorded), 'audio/webm')
        await session.evidence.json('quality/output', {attachment: attachment.observation(), transport: connection.read()})
      } finally {await attachment.close()}
      await page.getByRole('button', {name: 'End audio', exact: true}).click()
      await expect.poll(async () => !!(await f.machine.read(call.id)).outcome).toBe(true)
      await session.evidence.json('quality/end', {browser: await observe(), outcome: (await f.machine.read(call.id)).outcome})
      return
    }
    let samples = 0, submitted = 0
    const reading = new AbortController()
    const inputTask = (async () => {try {while (!reading.signal.aborted) {
      const frame = await connection.receive(reading.signal); if (!frame) break; samples += frame.samples.length
    }} catch (error) {if (!reading.signal.aborted) throw error}})()
    try {
      for (let frame = 0; frame < 80; frame++) {
        const pcm = Int16Array.from({length: 480}, (_, i) => Math.round(8000 * Math.sin(2 * Math.PI * 660 * (submitted + i) / 48000)))
        if (connection.write(pcm, connection.generation).status === 'accepted') submitted += pcm.length
        await delay(10, undefined, {signal: session.signal})
      }
      await expect.poll(() => samples).toBeGreaterThan(4800)
    } finally {reading.abort(); await inputTask}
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
      before, connected, samples, submitted, muted, ended, outcome, restoredCaptures,
      externalRelay: input.externalRelay ?? null, expectedRelayAddress: input.expectedRelayAddress ?? null})
  } finally {
    await session.evidence.save('controlled-history.bundle', f.api.export(undefined, AbortSignal.timeout(10000), {bytes: 16777216, values: 100000}), 'application/json')
    // DesktopSession captures its current API before this controlled owner ends.
    try {await session.capture()}
    finally {try {await session.close()} finally {await f.close()}}
  }
}
