import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {installRTCDiagnostics} from './rtc-diagnostics.ts'

export default async function run(session: DesktopSession, input: {origin: string; enrollmentId: string; desktop: {email: string; mode: 'signup'}; duration: boolean}) {
  await session.close()
  await session.launch(undefined, {credentials: false, audio: 'synthetic'})
  await session.app.evaluate(({BrowserWindow}) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.on('page-title-updated', (event: {preventDefault(): void}) => event.preventDefault())
      window.setTitle('Berry — automated call test')
    }
  })
  await session.connectLocal(false)
  const {page, expect} = session
  const applicationCredentialsAbsent = await session.app.evaluate(() => ['BERRY_CLOUD_ENROLLMENT_KEY', 'BERRY_CLOUD_ACCEPTANCE_PASSWORD',
    'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY'].every(name => process.env[name] === undefined))
  assert.equal(applicationCredentialsAbsent, true, 'Observer and provider credentials must not reach the application environment')
  await page.getByRole('button', {name: 'Developer settings', exact: true}).click()
  await page.getByRole('textbox', {name: 'Cloud server address', exact: true}).fill(input.origin)
  await page.getByRole('button', {name: 'Save and reconnect', exact: true}).click()
  await expect.poll(async () => {
    try {await session.attachLocal(false); return (await session.api.resource('account', session.signal) as any).origin}
    catch {return null}
  }, {timeout: 30000}).toBe(input.origin)
  await expect(page.getByTestId('account-entry')).toBeVisible()
  await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
  await page.getByRole('button', {name: 'Create an account', exact: true}).click()
  await page.getByRole('textbox', {name: 'Name', exact: true}).fill('Cloud call participant')
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill(input.desktop.email)
  await page.getByLabel('Password', {exact: true}).fill(session.credential('BERRY_CLOUD_ACCEPTANCE_PASSWORD'))
  await page.getByRole('button', {name: 'Create account', exact: true}).click()
  await expect(page.getByRole('button', {name: 'I have verified my email', exact: true})).toBeVisible()
  const verification = await fetch(input.origin + '/acceptance/verify', {method: 'POST', redirect: 'error', signal: session.signal,
    headers: {authorization: 'Bearer ' + session.credential('BERRY_CLOUD_ENROLLMENT_KEY'), 'x-berry-enrollment-id': input.enrollmentId}})
  assert.equal(verification.status, 200)
  assert.deepEqual(await verification.json(), {verified: true})
  await page.getByRole('button', {name: 'I have verified my email', exact: true}).click()
  await page.getByRole('textbox', {name: 'Email', exact: true}).fill(input.desktop.email)
  await page.getByLabel('Password', {exact: true}).fill(session.credential('BERRY_CLOUD_ACCEPTANCE_PASSWORD'))
  await page.getByRole('button', {name: 'Sign in', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  const account = await session.wait(() => session.api.resource('account', session.signal) as Promise<any>, value => value.phase === 'connected')
  assert.equal(account.phase, 'connected')
  assert.notEqual(account.enrollmentId, input.enrollmentId, 'The desktop receives its own normal enrollment')
  await page.getByRole('button', {name: 'Account menu', exact: true}).click()
  await page.getByRole('button', {name: 'Manage account', exact: true}).click()
  await page.getByRole('button', {name: 'Connection details', exact: true}).click()
  await page.getByRole('button', {name: 'Apply Cloud models', exact: true}).click()
  await expect.poll(async () => {
    try {await session.attachLocal(false); return (await session.api.resource('account', session.signal) as any).models?.reopenRequired}
    catch {return true}
  }, {timeout: 30000}).toBe(false)
  const reviewed: string[] = []
  const review = async (title: string) => {
    await allAgents(page)
    await page.getByRole('button', {name: `Review setup for ${title}`, exact: true}).click()
    await page.getByRole('button', {name: `Review required access for ${title}`, exact: true}).click()
    await expect(page.getByRole('button', {name: `Confirm setup for ${title}`, exact: true})).toBeEnabled()
    await session.evidence.save(`review-${reviewed.length}.png`, await page.screenshot(), 'image/png')
    await page.getByRole('button', {name: `Confirm setup for ${title}`, exact: true}).click()
    await session.wait(() => session.api.info(session.signal), info => !info.pending?.some(item => item.agents.some(agent => agent.title === title)))
    reviewed.push(title)
  }
  const pending = (await session.api.info(session.signal)).pending ?? []
  for (const item of pending.filter(item => item.id === 'assistant')) await review(item.agents[0]!.title)
  assert.deepEqual(await session.api.instances(session.signal), [], 'Reviewing setup does not open an agent')
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await page.getByRole('button', {name: 'Open Home', exact: true}).click()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  const home = (await session.api.info(session.signal)).home
  assert.ok(home?.instanceId)
  await session.evidence.save('home-ready.png', await page.screenshot(), 'image/png')
  await review('Voice Call')
  const before = await session.api.instances(session.signal)
  await page.evaluate(installRTCDiagnostics)
  await page.evaluate(() => {
    const audio = new AudioContext({sampleRate: 48000}), oscillator = audio.createOscillator(), gain = audio.createGain()
    oscillator.frequency.value = 440; gain.gain.value = 0.05
    const input = audio.createMediaStreamDestination()
    oscillator.connect(gain).connect(input)
    const value = {audio, oscillator, input, captures: 0, streams: [] as MediaStream[], peers: [] as RTCPeerConnection[],
      events: [] as {at: number; elapsed: number; kind: string; state: string}[], eventOverflow: false,
      peak: [] as number[], energy: 0, ticks: 0, timer: 0, analyzers: [] as AnalyserNode[]}
    ;(window as any).cloudCallEvidence = value
    navigator.mediaDevices.getUserMedia = async () => {
      value.captures++; value.streams.push(input.stream)
      assertSingleCapture()
      await audio.resume(); oscillator.start()
      return input.stream
    }
    function assertSingleCapture() {if (value.captures !== 1) throw new Error('Unexpected microphone reacquisition')}
    const Peer = RTCPeerConnection
    window.RTCPeerConnection = class extends Peer {
      constructor(config?: RTCConfiguration) {
        super(config); value.peers.push(this)
        for (const kind of ['connectionstatechange', 'iceconnectionstatechange']) this.addEventListener(kind, () => {
          if (value.events.length >= 256) {value.eventOverflow = true; return}
          value.events.push({at: Date.now(), elapsed: performance.now(), kind,
            state: kind === 'connectionstatechange' ? this.connectionState : this.iceConnectionState})
        })
        this.addEventListener('track', event => {
          const source = audio.createMediaStreamSource(new MediaStream([event.track])), analyzer = audio.createAnalyser(), silent = audio.createGain()
          analyzer.fftSize = 2048; silent.gain.value = 0
          source.connect(analyzer).connect(silent).connect(audio.destination)
          value.analyzers.push(analyzer)
        })
      }
    }
    value.timer = window.setInterval(() => {
      value.ticks++
      for (const analyzer of value.analyzers) {
        const samples = new Float32Array(analyzer.fftSize); analyzer.getFloatTimeDomainData(samples)
        const energy = samples.reduce((total, sample) => total + sample * sample, 0) / samples.length
        if (energy > value.energy) {value.energy = energy; value.peak = Array.from(samples)}
      }
    }, 50)
  })
  const observe = () => page.evaluate(async () => {
    const value = (window as any).cloudCallEvidence, peer = value.peers.at(-1) as RTCPeerConnection | undefined
    let received = 0, lost = 0, concealed = 0, selected: unknown = null
    if (peer) {
      await (window as any).rtcDiagnostics.snapshot(peer, 'periodic')
      const stats = await peer.getStats()
      stats.forEach(report => {
        if (report.type === 'inbound-rtp') {
          received += report.bytesReceived ?? 0; lost += report.packetsLost ?? 0; concealed += report.concealedSamples ?? 0
        }
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          const pair = stats.get(report.selectedCandidatePairId), local = stats.get(pair.localCandidateId), remote = stats.get(pair.remoteCandidateId)
          selected = {state: pair.state, nominated: pair.nominated, local: local.candidateType, remote: remote.candidateType,
            localAddress: local.address, remoteAddress: remote.address, localRelayProtocol: local.relayProtocol, remoteRelayProtocol: remote.relayProtocol}
        }
      })
    }
    return {captures: value.captures, tracks: value.streams.flatMap((stream: MediaStream) => stream.getTracks().map(track => track.readyState)),
      peer: peer?.connectionState ?? null, peers: value.peers.length, received, lost, concealed, selected,
      elapsed: performance.now(), rms: Math.sqrt(value.energy), peak: value.peak,
      sampleRate: value.audio.sampleRate, ticks: value.ticks}
  })
  const audioPanel = () => page.getByTestId('audio-panel').allTextContents()
  await allAgents(page)
  await page.getByRole('button', {name: 'Start Voice Call', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Connect audio', exact: true})).toBeVisible()
  assert.equal((await observe()).captures, 0)
  const instances = await session.api.instances(session.signal)
  const instance = instances.find(item => !before.some(prior => prior.id === item.id) && item.name === 'cloud-call')
  assert.ok(instance)
  const root = instance.executionId
  const executions = async () => {
    const original = await session.api.inspect(root, session.signal)
    return [original, ...await Promise.all(original.calls.flatMap(call => call.childId ? [session.api.inspect(call.childId, session.signal)] : []))]
  }
  await page.getByRole('button', {name: 'Connect audio', exact: true}).click()
  await expect(page.getByText('Audio connected.', {exact: true})).toBeVisible({timeout: 30000})
  await session.wait(async () => (await session.api.read(root, 0, session.signal)).records,
    records => records.some(record => record.direction === 'output' && (record.content as any)?.type === 'session.event'
      && (record.content as any).event?.type === 'response' && (record.content as any).event.complete))
  await expect.poll(async () => (await observe()).rms, {timeout: 15000}).toBeGreaterThan(0.005)
  const connected = await observe()
  const network = [{at: Date.now(), ...connected, peak: undefined, panel: await audioPanel()}]
  await session.evidence.save('connected.png', await page.screenshot(), 'image/png')
  if (input.duration) {
    while ((await executions()).some(value => value.outcome === null)) {
      await delay(15000, undefined, {signal: session.signal})
      const current = await observe()
      if (current.peer !== 'closed') network.push({at: Date.now(), ...current, peak: undefined, panel: await audioPanel()})
      assert.ok(network.length <= 130, 'The observation cannot extend the original thirty-minute call')
    }
  } else await page.getByRole('button', {name: 'End audio', exact: true}).click()
  await expect.poll(async () => (await observe()).peer).toBe('closed')
  const final = await session.wait(executions, values => values.every(value => value.outcome !== null))
  const ended = await observe(), usage = await session.api.resource('usage', session.signal)
  // Preserve the client's own close explanation before inert reload replaces
  // the view. A connected final RTP sample does not identify who ended audio.
  const endedPanel = await audioPanel()
  const events = await page.evaluate(() => {
    const value = (window as any).cloudCallEvidence
    return {items: value.events, overflow: value.eventOverflow}
  })
  await session.evidence.json('rtc-diagnostics', await page.evaluate(() => (window as any).rtcDiagnostics.read()))
  await session.evidence.json('audio-closed', {connected, ended, panel: endedPanel, network, events})
  await session.evidence.save('ended.png', await page.screenshot(), 'image/png')
  await page.evaluate(async () => {
    const value = (window as any).cloudCallEvidence
    clearInterval(value.timer); value.oscillator.stop(); await value.audio.close()
  })
  await page.reload()
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  assert.deepEqual((await session.api.info(session.signal)).home, home, 'Reload preserves the original Home')
  assert.deepEqual((await executions()).map(value => value.id), final.map(value => value.id))
  await session.evidence.json('result', {signup: true, verification: true, homeEditable: true, applicationCredentialsAbsent, reviewed, account: {
    origin: account.origin, accountId: account.accountId, machineId: account.machineId, enrollmentId: account.enrollmentId},
    root, home, duration: input.duration, connected, ended, endedPanel, network, events, executions: final, usage, reload: true})
}
