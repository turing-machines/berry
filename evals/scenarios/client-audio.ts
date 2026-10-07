import assert from 'node:assert/strict'
import {cp, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash, createHmac} from 'node:crypto'
import {networkInterfaces} from 'node:os'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {accountService} from '../fixtures/account-service.ts'
import {clientAudioFixture} from '../../tests/fixtures/client-audio.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {address} from '../../machine/memory/value.ts'

export default scenario({id: 'client-audio', version: '2', boundary: 'contract', modelMode: 'controlled', timeoutMs: 180000,
  description: 'The actual web client opens one explicit fake microphone through recorded invitation provenance, negotiates native WebRTC, mutes and releases on end and account logout.',
  evidenceBytes: 16777216,
  async run(context) {
    const relay = context.input.relay === true || context.input.relay === 'tcp' || context.input.relay === 'loss'
    const invalid = context.input.invalidCredentials === true
    assert.ok(!invalid || relay, 'Negative credential qualification requires a relay')
    let turn: ProcessDriver | undefined, audio: Parameters<typeof clientAudioFixture>[2]
    const issuer = 'controlled-isolated-turn-rest-issuer-secret', badIssuer = 'controlled-isolated-wrong-issuer-secret'
    if (relay) {
      const host = String(context.input.relayAddress ?? '')
      assert.ok(Object.values(networkInterfaces()).flat().some(item => item?.family === 'IPv4' && item.address === host), 'TURN requires an explicitly selected local IPv4 address')
      const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening')
      const port = (reservation.address() as {port: number}).port
      await new Promise<void>(resolve => reservation.close(() => resolve()))
      const provision = fileURLToPath(new URL('../../node_modules/.cache/berry-turn/', import.meta.url))
      const executable = typeof context.input.turnExecutable === 'string' ? context.input.turnExecutable : join(provision, 'usr/bin/turnserver')
      const configuration = join(context.directory, 'turn.conf')
      await writeFile(configuration, ['listening-ip=' + host, 'relay-ip=' + host, 'listening-port=' + port, 'realm=berry.test',
        'use-auth-secret', 'static-auth-secret=' + issuer, 'no-cli', 'no-tls', 'no-dtls', 'no-multicast-peers', 'verbose',
        ...(context.input.relay === 'tcp' ? ['no-udp'] : ['no-tcp']), 'relay-threads=1', 'user-quota=4', 'total-quota=12', 'max-allocate-lifetime=60',
        'pidfile=' + join(context.workspace, 'turn.pid'), 'userdb=' + join(context.workspace, 'turn.sqlite'),
        'denied-peer-ip=0.0.0.0-255.255.255.255', 'allowed-peer-ip=' + host, 'log-file=stdout', 'simple-log'].join('\n') + '\n', {mode: 0o600})
      turn = await ProcessDriver.start(context, 'turn', executable, ['-c', configuration], 1048576, false,
        {...process.env, LD_LIBRARY_PATH: join(provision, 'usr/lib/x86_64-linux-gnu')})
      await context.evidence.json('turn/binary', {sha256: createHash('sha256').update(await readFile(executable)).digest('hex'), profile: context.input.relay,
        credentialProfile: 'coturn TURN REST', invalidCredentials: invalid})
      const url = `turn:${host}:${port}?transport=${context.input.relay === 'tcp' ? 'tcp' : 'udp'}`
      const username = `${Math.floor(Date.now() / 1000) + 180}:native-evaluation`
      const password = createHmac('sha1', issuer).update(username).digest('base64')
      audio = {configuration: {iceServers: [{url, username, secret: 'native'}], relay: true, maxSeconds: 60, maxConnections: 2,
        client: {iceServers: [{url, secret: 'issuer'}], relay: true, ttlSeconds: 120}}, secrets: {version: 'evaluation', use: async (name, destination) => {
          assert.equal(destination, name === 'native' ? 'webrtc:rtc' : 'webrtc-client:rtc')
          assert.ok(['native', 'issuer'].includes(name))
          return {value: name === 'native' ? password : invalid ? badIssuer : issuer, version: 'evaluation-only'}
        }}}
    }
    const buildRoot = join(context.directory, 'client-source')
    await cp(process.cwd(), buildRoot, {recursive: true, verbatimSymlinks: true})
    const build = await ProcessDriver.start(context, 'client-build', 'npm', ['--prefix', buildRoot, 'run', 'client:build'])
    assert.equal((await build.wait(context.signal)).code, 0)
    const {serveAssets} = await import(new URL('../../clients/desktop/assets.mjs', import.meta.url).href)
    const assets = await serveAssets(join(buildRoot, 'clients/app/dist'), 0)
    context.defer('assets', () => assets.close())
    const service = await accountService(), password = 'controlled-audio-password'
    Object.assign(service.state, {registered: true, verified: true, password, name: 'Audio evaluator'})
    context.defer('account-peer', () => service.close())
    const f = await clientAudioFixture(async machine => {
      const clock = new SystemClock(), vault = new SecretVault('vault', join(context.directory, 'vault'))
      const secrets = new Secrets(machine.state!, vault.storeIdentity)
      secrets.admit('vault', 'Evaluation Vault', vault)
      const permissions = new MachinePermissions(machine.state!)
      await permissions.initialize(['openrouter-haiku', 'rtc.open_audio', 'read_call', 'send_call'])
      const account = new CloudAccount({clock, machineId: machine.id, permissions,
        namespace: 'component:' + address(['cloud', 'account']).slice(7), state: new ComponentAccess(machine, clock, 'cloud').state,
        stores: () => secrets.snapshot(), credentials: secrets.manage('Audio evaluation', [{name: 'BERRY_CLOUD', destination: 'cloud:cloud'}])},
      {id: 'cloud', origin: service.origin, secret: 'BERRY_CLOUD'})
      await account.start()
      context.defer('account', async () => {await account.close(); await vault.close()})
      return [account]
    }, assets.url, audio)
    context.defer('machine', () => f.close())
    context.collect('history', async signal => {
      const bytes = Buffer.concat(await Array.fromAsync(f.api.export(undefined, signal, {bytes: 8388608, values: 100000})))
      assert.ok(!bytes.includes(issuer) && !bytes.includes(badIssuer), 'TURN issuer values must never enter History')
      await context.evidence.save('history.bundle', bytes, 'application/json')
    })
    // Keep Playwright's temporary files inside the isolated writable trial.
    process.env.TMPDIR = context.directory
    const executablePath = typeof context.input.chromium === 'string' ? context.input.chromium : chromium.executablePath()
    await context.evidence.json('browser-identity', {sha256: createHash('sha256').update(await readFile(executablePath)).digest('hex'),
      capture: 'Chromium fake device', ice: relay ? 'forced relay' : 'host candidates', physicalDevices: false})
    const browser = await chromium.launch({headless: true, executablePath, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']})
    context.defer('browser', () => browser.close())
    const profile = await browser.newContext({viewport: {width: 1100, height: 850}}), page = await profile.newPage()
    page.setDefaultTimeout(15000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const observed = {captures: 0, streams: [] as MediaStream[], peers: [] as RTCPeerConnection[]}
      ;(window as any).audioEvidence = observed
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async constraints => {observed.captures++; const stream = await capture(constraints); observed.streams.push(stream); return stream}
      const Peer = RTCPeerConnection
      window.RTCPeerConnection = class extends Peer {constructor(config?: RTCConfiguration) {super(config); observed.peers.push(this)}}
    })
    const observations: Record<string, any> = {relay, invalid, loss: context.input.relay === 'loss', relayTransport: context.input.relay === 'tcp' ? 'tcp' : 'udp'}
    const observe = async (name: string) => {
      const value = await page.evaluate(async () => {
        const observed = (window as any).audioEvidence as {captures: number; streams: MediaStream[]; peers: RTCPeerConnection[]}
        const peers = []
        for (const peer of observed.peers) {
          const reports: any[] = [], stats = await peer.getStats()
          let candidates: {local: string; remote: string; relayProtocol: string | null} | null = null
          stats.forEach(report => {
            if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') candidates = {
              local: stats.get(report.localCandidateId)?.candidateType, remote: stats.get(report.remoteCandidateId)?.candidateType,
              relayProtocol: stats.get(report.localCandidateId)?.relayProtocol ?? null}
            if (['inbound-rtp', 'outbound-rtp'].includes(report.type)) reports.push({type: report.type, kind: report.kind,
            packetsReceived: report.packetsReceived ?? null, packetsSent: report.packetsSent ?? null, bytesReceived: report.bytesReceived ?? null,
            bytesSent: report.bytesSent ?? null, totalAudioEnergy: report.totalAudioEnergy ?? null})})
          peers.push({state: peer.connectionState, reports, candidates})
        }
        return {captures: observed.captures, tracks: observed.streams.flatMap(stream => stream.getTracks().map(track => ({state: track.readyState, enabled: track.enabled}))), peers}
      })
      observations[name] = value
      return value
    }
    context.collect('client', async () => {
      await observe('final')
      await context.evidence.json('executions', f.machine.executions)
      await context.evidence.json('observations', observations); await context.evidence.json('page-errors', errors)
      await context.evidence.save('client.png', await page.screenshot(), 'image/png')
    })
    const wait = async (predicate: () => Promise<boolean>) => {
      for (let i = 0; i < 150; i++) {context.signal.throwIfAborted(); if (await predicate()) return; await delay(50)}
      throw new Error('Client media observation did not reach its expected state')
    }
    await page.goto(assets.url)
    await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(f.connection.url)
    await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(f.connection.token)
    await page.getByRole('button', {name: 'Connect', exact: true}).click()
    await page.getByRole('button', {name: 'Continue with Email', exact: true}).waitFor()
    await observe('entry')
    const signin = async () => {
      if (await page.getByRole('button', {name: 'Continue with Email', exact: true}).count()) await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
      await page.getByRole('textbox', {name: 'Email', exact: true}).fill(service.email)
      await page.getByLabel('Password', {exact: true}).fill(password)
      await page.getByRole('button', {name: 'Sign in', exact: true}).click()
      await page.getByRole('textbox', {name: 'Message', exact: true}).waitFor()
    }
    await signin()
    const open = async (index: number) => {
      const input = page.getByRole('textbox', {name: 'Message', exact: true})
      await input.fill('Open audio ' + index)
      await page.getByRole('button', {name: 'Send', exact: true}).click()
      const button = page.getByRole('button', {name: 'Connect audio', exact: true}).nth(index - 1)
      await button.waitFor()
      await observe('invitation-' + index)
      await button.click()
      if (invalid) {
        await page.getByText('Audio could not connect. Check microphone permission and connectivity before starting a new session.', {exact: true}).waitFor({timeout: 40000})
        await observe('refused')
        return ''
      }
      await page.getByText('Audio connected.', {exact: true}).waitFor({timeout: 30000})
      const call = f.machine.executions.flatMap(execution => execution.calls).find(call => call.target?.id === 'rtc.open_audio' && !call.outcome)!
      const connection = f.transport.resource.connection(call.id)!
      assert.ok(connection)
      let samples = 0, submitted = 0
      const stop = new AbortController()
      const reading = (async () => {try {while (!stop.signal.aborted) {const frame = await connection.receive(stop.signal); if (!frame) break; samples += frame.samples.length}} catch {}})()
      const writing = (async () => {
        for (let frame = 0; frame < 80 && !stop.signal.aborted; frame++) {
          const pcm = Int16Array.from({length: 480}, (_, i) => Math.round(8000 * Math.sin(2 * Math.PI * 660 * (submitted + i) / 48000)))
          if (connection.write(pcm, connection.generation).status === 'accepted') submitted += pcm.length
          await delay(10)
        }
      })()
      await writing
      await wait(async () => samples > 4800)
      await observe('connected-' + index)
      stop.abort(); await reading
      observations['native-' + index] = {samples, submitted, call: call.id, read: connection.read()}
      return call.id
    }
    const first = await open(1)
    if (invalid) {
      return
    }
    if (context.input.relay === 'loss') {
      await turn!.stop()
      // The original finite source is the upper bound if ICE detects no loss.
      for await (const page of f.api.subscribe(first, 0, context.signal)) if (page.outcome) observations['loss-outcome'] = page.outcome
      await wait(async () => (await observe('lost')).tracks.every((track: any) => track.state === 'ended'))
      return
    }
    await page.getByRole('button', {name: 'Mute microphone', exact: true}).click(); await observe('muted')
    await page.getByRole('button', {name: 'Unmute microphone', exact: true}).click(); await observe('unmuted')
    await context.evidence.save('connected.png', await page.screenshot(), 'image/png')
    await page.getByRole('button', {name: 'End audio', exact: true}).click()
    await wait(async () => (await observe('ended')).tracks.every((track: any) => track.state === 'ended'))
    await wait(async () => !!(await f.machine.read(first)).outcome)
    observations['outcome-1'] = (await f.machine.read(first)).outcome
    await page.getByText('Audio has ended.', {exact: true}).waitFor()
    const second = await open(2)
    await page.getByRole('button', {name: 'Account menu', exact: true}).click()
    await page.getByRole('dialog', {name: 'Your account'}).getByRole('button', {name: 'Sign out', exact: true}).click()
    await page.getByRole('button', {name: 'Continue with Email', exact: true}).waitFor()
    await wait(async () => (await observe('logout')).tracks.every((track: any) => track.state === 'ended'))
    await wait(async () => !!(await f.machine.read(second)).outcome)
    observations['outcome-2'] = (await f.machine.read(second)).outcome
    await signin(); await observe('restored')
    await page.getByRole('button', {name: 'Connect audio', exact: true}).last().click()
    await page.getByText('Audio could not connect. Check microphone permission and connectivity before starting a new session.', {exact: true}).waitFor()
    await observe('stale')
    await context.evidence.json('account', {signins: service.state.signins, logouts: service.state.logouts, errors: service.state.errors})
  },
  graders: [{id: 'explicit-client-lifecycle', version: '2', required: true, async assess(evidence) {
    const value = await evidence.json('observations') as Record<string, any>, errors = await evidence.json('page-errors') as string[]
    const check = (condition: boolean, message: string) => assert.ok(condition, message)
    check(errors.length === 0, 'Client execution must have no uncaught errors')
    check(value.entry.captures === 0 && value['invitation-1'].captures === 0, 'History and account entry must not acquire a microphone')
    if (value.invalid) {
      check(value.refused.captures === 1 && value.refused.tracks.every((track: any) => track.state === 'ended')
        && value.refused.peers.every((peer: any) => peer.state === 'closed'), 'Invalid TURN authorization must end local capture')
      const executions = await evidence.json('executions') as any[]
      check(!executions.some(execution => Object.values(execution.ports).some((port: any) => port.records.some((record: any) =>
        record.direction === 'input' && record.id.endsWith(':connected')))), 'Failed relay negotiation must not report connected')
      return {status: 'pass', explanation: 'Invalid TURN credentials cannot establish the forced relay or start model input; the client releases its original capture without reconnecting.', evidence: ['observations', 'executions', 'history.bundle']}
    }
    if (value.loss) {
      check(value['connected-1'].peers[0].candidates?.local === 'relay' && value['connected-1'].peers[0].candidates?.remote === 'relay', 'Original connection must actually use the relay')
      check(value.lost.captures === 1 && value.lost.tracks.every((track: any) => track.state === 'ended') && value.lost.peers.every((peer: any) => peer.state === 'closed'), 'Relay loss releases the original local use without reopening')
      const outcome = value['loss-outcome'], native = outcome.content.profile ? outcome.content : outcome.content.observation
      check(native.release === 'confirmed', 'Native termination must be joined after loss or expiry')
      return {status: 'pass', explanation: 'Stopping the actual relay ends the bounded original use and closes local capture without reissuing credentials or reopening media.', evidence: ['observations', 'executions', 'history.bundle', 'turn/exit']}
    }
    const account = await evidence.json('account') as any
    for (const index of [1, 2]) {
      const connected = value['connected-' + index]
      check(connected.captures === index && connected.peers[index - 1].state === 'connected', 'One explicit capture and actual peer per invitation')
      if (value.relay) check(connected.peers[index - 1].candidates?.local === 'relay' && connected.peers[index - 1].candidates?.remote === 'relay', 'Forced relay must be nominated on both peers')
      if (value.relay) check(connected.peers[index - 1].candidates?.relayProtocol === value.relayTransport, 'The nominated relay must use the requested client-to-TURN protocol')
      check(value['native-' + index].samples > 4800 && value['native-' + index].submitted > 4800, 'Native input and submitted output must be observed')
      check(connected.peers[index - 1].reports.some((report: any) => report.type === 'inbound-rtp' && report.bytesReceived > 0), 'Browser received audio RTP')
      check(value['outcome-' + index].status === 'completed' && value['outcome-' + index].content.release === 'confirmed', 'Original native use must join release')
    }
    check(value.muted.tracks[0].enabled === false && value.unmuted.tracks[0].enabled === true, 'Mute controls only the owned track')
    for (const phase of ['ended', 'logout', 'restored', 'stale']) {
      check(value[phase].tracks.every((track: any) => track.state === 'ended') && value[phase].peers.every((peer: any) => peer.state === 'closed'), 'All local owners must close at ' + phase)
    }
    check(value.restored.captures === 2 && value.stale.captures === 2, 'Restoration and expired invitations cannot reacquire capture')
    check(account.signins === 2 && account.logouts === 1 && account.errors.length === 0 && errors.length === 0, 'Normal account admission and client execution')
    return {status: 'pass', explanation: 'The actual web client requires an explicit gesture, negotiates the selected host-local WebRTC profile, mutes and releases on end/logout; retained invitations stay inert. Relay runs verify dynamically issued TURN REST credentials and a nominated relay pair. Fake devices and local routing do not qualify physical sound, mobile or WAN.',
      evidence: ['observations', 'page-errors', 'account', 'executions', 'history.bundle', 'connected.png', 'client.png']}
  }}],
})
