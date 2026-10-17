import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {fileURLToPath} from 'node:url'
import {randomUUID, createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {networkInterfaces} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocketServer} from 'ws'
import {chromium} from 'playwright-core'
import {scenario, type TrialContext} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {frequency, type Samples} from '../graders/audio.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import {Installations} from '../../machine/installations.ts'
import {Machine} from '../../machine/machine.ts'
import {Services} from '../../machine/services.ts'
import {Usage} from '../../machine/usage.ts'
import {Memory, reference} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {retainRequest} from '../../machine/models/request.ts'
import {WebRTCAudioComponent} from '../../components/webrtc/component.ts'
import {iceEndpoint} from '../../components/webrtc/ice.ts'
import {GeminiLiveResource} from '../../components/gemini-live/resource.ts'
import {geminiLiveDescriptor} from '../../components/gemini-live/component.ts'
import {CloudGeminiLiveResource, cloudModelSessionDescriptor, type CloudLiveAccess} from '../../components/gemini-live/cloud.ts'
import type {SessionProfile} from '@berry/cloud-client/gateway'
import {RealtimeAudioChannel, audioAttachments} from '../../composition/realtime-audio.ts'
import {Communication} from '../../composition/communication.ts'
import {compositionLoader} from '../../composition/native.ts'
import {buildComposition} from '../../native/build.ts'
import {buildFile} from '../../composition/build.ts'
import {address, type Json} from '../../machine/memory/value.ts'

export default scenario({id: 'audio-attachment', version: '4', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000,
  description: 'An isolated composition streams its own WebRTC call through the Gemini SDK, with independent decoded waveforms and input/output timing witnesses.', evidenceBytes: 16777216,
  run: context => runAudioAttachment(context),
  graders: [{id: 'duplex-and-ownership', version: '5', required: true, assess: assessAudioAttachment}],
})

// Shared evaluation driver, outside machine ownership. Only the live scenario
// passes a credential; controlled input cannot enable paid inference.
export async function runAudioAttachment(context: TrialContext, credential?: string,
  funded?: Readonly<{account: CloudLiveAccess; accountId: string; profile: SessionProfile; mode: 'controlled' | 'live'}>) {
    assert.ok(!credential || !funded, 'One original model route must be selected')
    const real = credential !== undefined || funded !== undefined
    const conversation = context.input.profile === 'conversation'
    assert.ok(!funded || conversation, 'The funded witness uses the shipped Cloud call composition')
    const live = context.input.profile === 'live' || conversation, dictation = context.input.mode === 'dictation'
    const duration = conversation ? Number(context.input.milliseconds ?? 5000) : undefined
    const stimulusOffsetsMs = real && conversation ? [0, 660000, 1260000].filter(offset => offset + 15000 <= duration!) : [0]
    if (conversation) assert.ok(Number.isSafeInteger(duration) && duration! >= 1000 && duration! <= 1800000 && duration! % 10 === 0)
    const external = typeof context.input.externalRelay === 'string' ? context.input.externalRelay : undefined
    const nativeRelay = typeof context.input.nativeRelay === 'string' ? context.input.nativeRelay : external
    const relay = !!funded || !!external || context.input.relay === true || context.input.relay === 'loss', loss = context.input.relay === 'loss'
    assert.ok(!relay || live && (!real || external || funded), 'Real-provider relay qualification requires an explicit external deployment')
    assert.ok(!external || !loss && iceEndpoint(external) && external.startsWith('turn')
      && nativeRelay && iceEndpoint(nativeRelay) && nativeRelay.startsWith('turn')
      && typeof context.input.expectedRelayAddress === 'string', 'External relay qualification requires explicit endpoints and its public candidate address; shared relay loss is prohibited')
    assert.ok(context.input.nativeRelay === undefined || external, 'A native endpoint override requires an external deployment')
    const issuer = external && !funded ? process.env.BERRY_TURN_TEST_ISSUER : undefined
    assert.ok(!external || funded || issuer && issuer.length >= 32 && issuer.length <= 4096, 'External TURN requires its issuer through the protected evaluator environment')
    let turn: ProcessDriver | undefined, turnPort = 0
    const relayAddress = typeof context.input.relayAddress === 'string' ? context.input.relayAddress : '127.0.0.1'
    const turnPassword = 'isolated-evaluation-only'
    if (relay && !external && !funded) {
      assert.ok(Object.values(networkInterfaces()).flat().some(item => item?.family === 'IPv4' && item.address === relayAddress),
        'The evaluation TURN address must belong to this host')
      const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening')
      turnPort = (reservation.address() as {port: number}).port
      await new Promise<void>(resolve => reservation.close(() => resolve()))
      const provision = fileURLToPath(new URL('../../node_modules/.cache/berry-turn/', import.meta.url))
      const executable = join(provision, 'usr/bin/turnserver')
      await context.evidence.json('turn/binary', {sha256: createHash('sha256').update(await readFile(executable)).digest('hex'),
        package: 'Ubuntu coturn 4.5.2-3.1~ubuntu22.04.1', scope: 'host-local evaluation only'})
      turn = await ProcessDriver.start(context, 'turn', executable, ['-n', '--listening-ip=' + relayAddress, '--relay-ip=' + relayAddress,
        '--listening-port=' + turnPort, '--lt-cred-mech', '--realm=berry.test', '--user=evaluation:' + turnPassword,
        '--no-cli', '--no-tls', '--no-dtls', '--no-tcp', '--no-multicast-peers', '--allow-loopback-peers',
        '--relay-threads=1', '--user-quota=12', '--total-quota=12', '--pidfile=' + join(context.workspace, 'turn.pid'),
        '--userdb=' + join(context.workspace, 'turn.sqlite'), '--denied-peer-ip=0.0.0.0-255.255.255.255',
        '--allowed-peer-ip=' + relayAddress, '--log-file=stdout', '--simple-log'], 1048576, false,
      {...process.env, LD_LIBRARY_PATH: join(provision, 'usr/lib/x86_64-linux-gnu')})
      await delay(200, undefined, {signal: context.signal})
    }
    const clock = new SystemClock(), history = await History.open(new FileStore(join(context.directory, 'machine.sqlite')), randomUUID, {log: context.log})
    const state = new State(history), bindings = new Bindings([]), installations = await Installations.open(history, bindings, state)
    const control = await Control.open(history, bindings, clock, 6, context.log), machine = new Machine(control, installations, state)
    context.defer('machine', () => machine.close())
    const runtime = new JavaScript(); context.defer('code runtime', () => runtime.close())
    const transport = new WebRTCAudioComponent({clock, environment: {}, ...(funded ? {accountConnection: async () => ({...funded.account,
      accountId: funded.accountId, identity: address({origin: funded.account.origin, enrollment: funded.account.enrollmentId, account: funded.accountId})})} : {}), ...(relay && !funded ? {secrets: {version: 'evaluation',
      use: async (name: string, destination: string) => {
        if (external) {
          assert.equal(name, 'turn-issuer'); assert.ok(['webrtc-issuer:rtc', 'webrtc-client:rtc'].includes(destination))
          return {value: issuer!, version: 'evaluation-turn-issuer'}
        }
        assert.equal(name, 'turn-evaluation'); assert.equal(destination, 'webrtc:rtc')
        return {value: turnPassword, version: 'evaluation-turn-password'}
      }}} : {})}, {id: 'rtc', version: 1, selection: {
      package: WebRTCAudioComponent.package, enabled: true, dependencies: {}, configuration: {
        iceServers: funded ? [] : external ? [{url: nativeRelay!, issuer: 'turn-issuer'}]
          : relay ? [{url: 'turn:' + relayAddress + ':' + turnPort + '?transport=udp', username: 'evaluation', secret: 'turn-evaluation'}] : [],
        ...(funded ? {managedRelay: {serviceRevision: ''}} : external ? {client: {iceServers: [{url: external, secret: 'turn-issuer'}], relay: true, ttlSeconds: 1890}} : {}),
        relay: funded ? false : relay, maxSeconds: conversation ? 1860 : loss ? 50 : 30, ...(conversation ? {taskMaxSeconds: 1860} : {}), maxConnections: 1}}})
    const contribution = await transport.start(); context.defer('native audio', () => transport.close())
    const services = new Services(state, [transport.resource], clock, undefined, context.log); context.defer('services', () => services.close())
    const channel = new RealtimeAudioChannel(services, [transport.resource], clock)
    const executablePath = typeof context.input.chromium === 'string' ? context.input.chromium : chromium.executablePath()
    const browser = await chromium.launch({executablePath,
      headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required']})
    context.defer('browser', () => browser.close())
    const digest = createHash('sha256')
    for await (const bytes of createReadStream(executablePath)) digest.update(bytes)
    await context.evidence.json('runtime', {node: process.version, platform: process.platform, architecture: process.arch,
      browser: browser.version(), browserSha256: digest.digest('hex'), sdk: '@google/genai@2.27.0', native: '@roamhq/wrtc@0.10.0'})
    const page = await browser.newPage()
    const network: {external: boolean; expectedAddress: string | null; protocol: string | null; samples: any[]; errors: string[]} = {
      external: !!external, expectedAddress: external ? String(context.input.expectedRelayAddress) : null,
      protocol: external ? external.startsWith('turns:') ? 'tls' : external.endsWith('transport=tcp') ? 'tcp' : 'udp' : null,
      samples: [], errors: []}
    const networkStop = new AbortController()
    let networkTask: Promise<void> | undefined
    const sampleNetwork = async (terminal = false) => {
      const sample = await page.evaluate(async () => {
        const peer = (globalThis as any).fixtureAudio.peer as RTCPeerConnection, stats = await peer.getStats()
        let candidate: any = null, sent = 0, received = 0
        const transport = [...stats.values()].find((value: any) => value.type === 'transport' && value.selectedCandidatePairId) as any
        const pair = transport && stats.get(transport.selectedCandidatePairId)
        if (pair) {
          const local = stats.get(pair.localCandidateId), remote = stats.get(pair.remoteCandidateId)
          candidate = {selected: true, nominated: pair.nominated ?? null, state: pair.state,
            local: local?.candidateType, remote: remote?.candidateType, localAddress: local?.address,
            remoteAddress: remote?.address, protocol: local?.relayProtocol}
        }
        stats.forEach(value => {
          if (value.type === 'outbound-rtp') sent += value.bytesSent ?? 0
          if (value.type === 'inbound-rtp') received += value.bytesReceived ?? 0
        })
        return {at: performance.now(), state: peer.connectionState, candidate, sent, received}
      })
      assert.ok(network.samples.length < 64, 'WAN observations exceeded their finite bound')
      network.samples.push({...sample, terminal})
    }
    context.collect('network path', async () => {
      networkStop.abort(); await networkTask
      await context.evidence.json('network', network)
    })
    let speech: number[] | undefined
    if (real) {
      const bytes = await readFile(new URL('../../node_modules/.cache/berry-live-input/speech.pcm', import.meta.url))
      assert.ok(bytes.length > 0 && bytes.length <= 480000 && bytes.length % 2 === 0)
      speech = Array.from({length: bytes.length / 2}, (_, i) => bytes.readInt16LE(i * 2) / 32768)
      await context.evidence.json('source-audio', {url: 'https://storage.googleapis.com/generativeai-downloads/data/hello_are_you_there.pcm',
        format: 'PCM16 mono 48000 Hz, resampled from the documented 16000 Hz source',
        sha256: createHash('sha256').update(bytes).digest('hex'), samples: speech.length, stimulusOffsetsMs})
      await context.evidence.save('source.pcm', bytes, 'application/octet-stream')
    }
    const peer = new WebSocketServer({port: 0, host: '127.0.0.1'}); await once(peer, 'listening')
    context.defer('controlled Gemini peer', async () => {for (const socket of peer.clients) socket.terminate(); await new Promise<void>(resolve => peer.close(() => resolve()))})
    const input: number[] = [], protocol: Json[] = []
    let observation: Promise<Samples> | undefined, contexts = 0
    const timing = {firstInput: 0, lastInput: 0, firstOutput: 0, browserObservation: 0, completion: 0}
    let firstUsage: Promise<Json> | undefined, outputTask: Promise<void> | undefined
    let liveFrames = 0, inputSamples = 0, toolStarted = 0, toolCancelled = 0
    const sampleOutput = async () => page.evaluate(() => {
      const fixture = (globalThis as any).fixtureAudio, values = new Float32Array(fixture.analyser.fftSize)
      fixture.analyser.getFloatTimeDomainData(values)
      return {sampleRate: fixture.audio.sampleRate, values: Array.from(values)}
    })
    if (funded) context.collect('decoded Cloud output', async () => {
      const output = await page.evaluate(() => {
        const fixture = (globalThis as any).fixtureAudio
        if (!fixture?.decodedOutput) return null
        clearInterval(fixture.decodedTimer)
        return fixture.decodedOutput
      })
      await context.evidence.json('decoded-output', output)
    })
    let afterInterruption: Promise<Samples> | undefined
    const afterContinuations: Promise<{connection: number; expectedHz: number; samples: Samples; windows?: Samples[]}>[] = []
    let relayStopped: Promise<void> | undefined, selectedPair: Json = null, relayLostAfterSamples = 0
    context.defer('controlled output', async () => {await outputTask?.catch(() => {})})
    peer.on('connection', socket => {
      const connection = ++contexts
      let connectionFrames = 0
      socket.on('message', bytes => {
        const message = JSON.parse(bytes.toString())
        if (message.setup) {
          const {sessionResumption, ...setup} = message.setup
          protocol.push({type: 'setup', value: {...setup, ...(sessionResumption ? {sessionResumption: {handle_received: Boolean(sessionResumption.handle)}} : {})}})
          socket.send(JSON.stringify({setupComplete: {}})); return
        }
        if (!message.realtimeInput) return
        const received = message.realtimeInput
        if (received.audio) {
          if (!timing.firstInput) {timing.firstInput = performance.now(); firstUsage = usage.read()}
          timing.lastInput = performance.now()
          assert.equal(received.audio.mimeType, 'audio/pcm;rate=48000')
          const samples = Buffer.from(received.audio.data, 'base64')
          inputSamples += samples.length / 2
          for (let i = 0; i < samples.length; i += 2) if (!conversation || input.length < 96000) input.push(samples.readInt16LE(i) / 32768)
          if (live) {
            const send = (event: unknown) => socket.send(JSON.stringify(event))
            const sound = (hz: number) => {
              const pcm = Buffer.alloc(48000)
              for (let i = 0; i < 24000; i++) pcm.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * hz / 24000) * 5000), i * 2)
              return {serverContent: {modelTurn: {parts: [{inlineData: {mimeType: 'audio/pcm;rate=24000', data: pcm.toString('base64')}}]}}}
            }
            const complete = () => send({serverContent: {turnComplete: true}, usageMetadata: {promptTokenCount: 100, responseTokenCount: 20,
              promptTokensDetails: [{modality: 'AUDIO', tokenCount: 100}], responseTokensDetails: [{modality: 'AUDIO', tokenCount: 20}]}})
            liveFrames++
            connectionFrames++
            if (conversation && connection > 1) {
              const expectedHz = 880 + connection * 110
              if (connectionFrames === 20) {
                send(sound(expectedHz))
                if (external) afterContinuations.push((async () => {
                  // Predeclared windows retain the complete observation series;
                  // a LAN-only instant cannot bound WAN playout latency.
                  const windows: Samples[] = []
                  for (let index = 0; index < 10; index++) {
                    await delay(250, undefined, {signal: context.signal}); windows.push(await sampleOutput())
                  }
                  return {connection, expectedHz, samples: windows[0]!, windows}
                })())
              }
              if (connectionFrames === 55 && !external) afterContinuations.push(sampleOutput().then(samples => ({connection, expectedHz, samples})))
              if (connectionFrames === 70) complete()
            }
            if (liveFrames === 20) {
              timing.firstOutput = performance.now()
              send(sound(660))
              if (!dictation && !conversation) send({toolCall: {functionCalls: [{id: 'interruptible', name: 'lookup', args: {question: 'Explain bounded cancellation.'}}]}})
            }
            if (liveFrames === 55) observation = sampleOutput()
            if (loss && liveFrames === 70) {relayLostAfterSamples = input.length; relayStopped = turn!.stop()}
            if (!loss && liveFrames === 70) {
              send({serverContent: {interrupted: true}})
              if (!dictation && !conversation) send({toolCallCancellation: {ids: ['interruptible']}})
              complete()
            }
            if (!loss && liveFrames === 90) send(sound(880))
            if (!loss && liveFrames === 130) afterInterruption = sampleOutput()
            if (!loss && liveFrames === 150) {timing.completion = performance.now(); complete()}
            if (conversation && [180, 60000, 120000].includes(liveFrames)) {
              send({sessionResumptionUpdate: {resumable: true, newHandle: 'isolated-checkpoint-' + contexts}})
              send({goAway: {timeLeft: '15s'}})
            }
          }
        } else protocol.push(received)
        if (received.activityEnd) {
          observation = delay(450, undefined, {signal: context.signal}).then(() => page.evaluate(() => {
            const fixture = (globalThis as any).fixtureAudio, values = new Float32Array(fixture.analyser.fftSize)
            fixture.analyser.getFloatTimeDomainData(values)
            return {sampleRate: fixture.audio.sampleRate, values: [...values]}
          })).then(samples => {timing.browserObservation = performance.now(); return samples})
          void observation.catch(() => {})
          outputTask = (async () => {
            for (let offset = 0; offset < 48000; offset += 4800) {
              const output = Buffer.alloc(4800 * 2)
              for (let i = 0; i < 4800; i++) output.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 660 * (offset + i) / 24000)), i * 2)
              timing.firstOutput ||= performance.now()
              socket.send(JSON.stringify({serverContent: {modelTurn: {parts: [{inlineData: {mimeType: 'audio/pcm;rate=24000', data: output.toString('base64')}}]}}}))
              await delay(70, undefined, {signal: context.signal})
            }
            await observation
            timing.completion = performance.now()
            socket.send(JSON.stringify({serverContent: {outputTranscription: {text: 'Controlled tone.'}, turnComplete: true},
              usageMetadata: {promptTokenCount: 100, responseTokenCount: 20, promptTokensDetails: [{modality: 'AUDIO', tokenCount: 100}],
                responseTokensDetails: [{modality: 'AUDIO', tokenCount: 20}]}}))
          })()
          void outputTask.catch(() => {})
        }
      })
    })
    // The buffered predecessor is an explicit negative control for this grader.
    const selected = funded ? cloudModelSessionDescriptor(geminiLiveDescriptor('gemini-live', 'conversation'), funded.profile, funded.account.origin + '/api/services/models/v1/models', new Date().toISOString())
      : geminiLiveDescriptor('gemini-live', conversation ? 'conversation' : live ? 'live' : context.input.profile === 'duplex' ? 'duplex' : 'stream')
    const descriptor = live && !conversation ? {...selected, session: {...selected.session, max_responses: real ? 1 : 2}} : selected
    const usage = new Usage(state, history.revision, funded ? '0' : conversation && (!real || duration! > 1200000) ? '5' : '1', context.log)
    const content = {admit: (bytes: Uint8Array) => machine.admit(bytes), retain: (value: Json) => machine.retain(value),
      export: (root: string) => machine.export(root), value: (root: string) => machine.value(root)}
    const model = funded ? new CloudGeminiLiveResource(descriptor, funded.profile, funded.account, clock, content,
      {identity: 'isolated-funded-call'}) : new GeminiLiveResource(descriptor, credential ?? 'controlled-no-secret', clock, content,
      {identity: real ? 'isolated-live-credential' : 'controlled-peer'}, real ? undefined : `http://127.0.0.1:${(peer.address() as {port: number}).port}`)
    const catalog = new ModelCatalog([model], [], usage, audioAttachments(machine, [transport.resource]))
    const grants = ['rtc.open_audio', descriptor.connection, "machine.call.read", "machine.call.send", 'negotiate', ...(live ? ["machine.call.cancel", 'lookup'] : [])]
    bindings.prepare([...contribution.bindings!, ...catalog.bindings, ...new Communication(machine, clock, grants).bindings,
      ...(live ? [{id: 'lookup', version: '1', tool: {definition: {name: 'lookup', description: 'Controlled slow external work',
        input: {type: 'object' as const, properties: {question: {type: 'string' as const}}, required: ['question'], additionalProperties: false}},
        execute: async (_args: unknown, call: {signal: AbortSignal}) => {
          toolStarted++
          await new Promise<void>(resolve => {
            if (call.signal.aborted) resolve()
            else call.signal.addEventListener('abort', () => {toolCancelled++; resolve()}, {once: true})
          })
          return {isError: false, content: {lateEffect: 'original result retained'}}
        }}}] : []),
      {id: 'negotiate', version: '1', tool: {definition: {name: 'negotiate', description: 'Connect the isolated synthetic browser peer to the specified audio call.',
        input: {type: 'object', properties: {call: {type: 'string'}}, required: ['call'], additionalProperties: false}}, execute: async args => {
        const reference = {call: (args as {call: string}).call, component: 'rtc', resource: transport.resource.id, identity: transport.resource.identity}
        const issued = external || funded ? await transport.resource.connection(reference.call)!.claimPeer('evaluation-' + randomUUID(), context.signal) : undefined
        const offer = await channel.send({action: 'offer', ...reference}, context.signal) as {type: 'offer'; sdp: string; mid: string}
        await context.evidence.json('negotiation', {candidateTypes: [...offer.sdp.matchAll(/a=candidate:.* typ ([a-z]+)/g)].map(match => match[1]!)})
        const peerIce = issued ? [...issued.iceServers] : relay ? [{urls: 'turn:' + relayAddress + ':' + turnPort + '?transport=udp', username: 'evaluation', credential: turnPassword}] : []
        const sdp = await page.evaluate(async ({offer, speech, peerIce, relay}) => {
          const peer = new RTCPeerConnection({iceServers: peerIce, iceTransportPolicy: relay ? 'relay' : 'all'}), audio = new AudioContext({sampleRate: 48000})
          await audio.resume()
          const analyser = audio.createAnalyser(); analyser.fftSize = 8192
          const muted = audio.createGain(); muted.gain.value = 0; analyser.connect(muted).connect(audio.destination)
          peer.ontrack = event => {
            const stream = new MediaStream([event.track]); audio.createMediaStreamSource(stream).connect(analyser)
            const element = document.createElement('audio'); element.autoplay = true; element.srcObject = stream
            document.body.append(element); void element.play().catch(() => {})
          }
          const gain = audio.createGain(), destination = audio.createMediaStreamDestination()
          const source = speech ? audio.createBufferSource() : audio.createOscillator()
          if (source instanceof AudioBufferSourceNode) {
            const buffer = audio.createBuffer(1, speech!.length, 48000)
            buffer.copyToChannel(Float32Array.from(speech!), 0); source.buffer = buffer; gain.gain.value = 1
          } else {source.frequency.value = 440; gain.gain.value = 0.1}
          source.connect(gain).connect(destination)
          if (!speech) source.start()
          await peer.setRemoteDescription({type: offer.type, sdp: offer.sdp})
          const transceiver = peer.getTransceivers().find(item => item.mid === offer.mid)!
          await transceiver.sender.replaceTrack(destination.stream.getAudioTracks()[0]!); transceiver.direction = 'sendrecv'
          await peer.setLocalDescription(await peer.createAnswer())
          await new Promise<void>(resolve => {
            if (peer.iceGatheringState === 'complete') resolve()
            else peer.onicegatheringstatechange = () => {if (peer.iceGatheringState === 'complete') resolve()}
          })
          Object.assign(globalThis, {fixtureAudio: {peer, audio, analyser, source, gain}})
          return peer.localDescription!.sdp
        }, {offer, speech: speech ?? null, peerIce, relay})
        await context.evidence.json('answer', {candidateTypes: [...sdp.matchAll(/a=candidate:.* typ ([a-z]+)/g)].map(match => match[1]!),
          mdnsCandidates: [...sdp.matchAll(/a=candidate:.*\.local /g)].length})
        await channel.send({action: 'answer', ...reference, sdp}, context.signal)
        await page.waitForFunction(() => (globalThis as any).fixtureAudio.peer.connectionState === 'connected', undefined, {timeout: 5000})
        await delay(400, undefined, {signal: context.signal})
        selectedPair = await page.evaluate(async () => {
          const stats = await (globalThis as any).fixtureAudio.peer.getStats()
          const transport = [...stats.values()].find((entry: any) => entry.type === 'transport' && entry.selectedCandidatePairId) as any
          const pair = transport && stats.get(transport.selectedCandidatePairId)
          const local = pair && stats.get(pair.localCandidateId), remote = pair && stats.get(pair.remoteCandidateId)
          return pair ? {state: pair.state, local: local?.candidateType ?? null, remote: remote?.candidateType ?? null} : null
        })
        if (external) {
          await page.waitForFunction(async () => {
            const stats = await (globalThis as any).fixtureAudio.peer.getStats()
            return [...stats.values()].some((value: any) => value.type === 'transport' && value.selectedCandidatePairId)
          }, undefined, {timeout: 5000})
          await sampleNetwork()
          networkTask = (async () => {
            const signal = AbortSignal.any([context.signal, networkStop.signal])
            try {
              while (!signal.aborted) {
                await delay(30000, undefined, {signal})
                await sampleNetwork()
              }
            } catch (error) {
              if (!signal.aborted) {network.errors.push(String(error)); await machine.cancel(id)}
            }
          })()
        }
        return {isError: false, content: {negotiated: true}}
      }}}])()
    await installations.bind(compositionLoader(catalog, grants, runtime))
    context.collect('transport termination', async () => {
      const calls = machine.executions.flatMap(execution => execution.calls).filter(call => call.target?.id === 'rtc.open_audio')
      const connections = calls.flatMap(call => {
        const connection = transport.resource.connection(call.id)
        return connection ? [connection] : []
      })
      await transport.close()
      await context.evidence.json('transport-release', {remaining: calls.filter(call => transport.resource.connection(call.id)).length,
        observations: connections.map(connection => connection.result()),
        outcomes: calls.map(call => call.outcome)})
    })
    context.collect('machine evidence', async () => {
      await context.evidence.save('history.bundle', history.exportStream(undefined, {bytes: context.evidence.remainingBytes, values: 100000}), 'application/json')
      await context.evidence.json('executions', machine.executions)
      await context.evidence.json('usage', await usage.read())
      await context.evidence.json('protocol', {contexts, events: protocol})
      await context.evidence.json('browser-to-provider', {sampleRate: 48000, values: input, totalSamples: inputSamples})
      await context.evidence.json('model', {descriptor, requestedInputMs: duration ?? null, real: funded ? funded.mode === 'live' : real,
        route: funded ? 'cloud' : 'direct'})
      if (conversation && !real) await context.evidence.json('provider-after-continuations', await Promise.all(afterContinuations))
      await context.evidence.json('timing', {...timing, firstUsage: await firstUsage ?? null, profile: descriptor.connection})
      await relayStopped
      await context.evidence.json('continuous', {live, dictation, toolStarted, toolCancelled, frames: liveFrames,
        relay, loss, relayStopped: relayStopped !== undefined, relayLostAfterSamples, selectedPair})
    })
    const prepared = model.prepare({instructions: 'Respond briefly to the input sound.', tools: []}, descriptor.defaults)
    const memory = new Memory(), request = retainRequest(prepared, {get: async ref => memory.get(ref), put: value => reference(memory.put(value))})
    await machine.admit(exportBundle(memory, memory.put(request)))
    const bundle = conversation ? await buildFile(fileURLToPath(new URL(funded ? '../../bundles/cloud-call/package.yaml' : '../../bundles/gemini-call/package.yaml', import.meta.url)), grants) : live ? buildComposition([
      {path: 'voice.md', content: await readFile(new URL('../../bundles/audio-session/voice.md', import.meta.url), 'utf8')},
      {path: 'call.md', content: await readFile(new URL('../../bundles/audio-session/call.md', import.meta.url), 'utf8')},
      {path: 'dictation.md', content: await readFile(new URL('../../bundles/audio-session/dictation.md', import.meta.url), 'utf8')},
    ], 'call', [], grants) : buildComposition([{path: 'duplex.md', content: `---
name: duplex
description: Exercise one explicit audio attachment through ordinary admitted calls.
language: javascript
tools:
  - rtc.open_audio:
      async: true
  - ${descriptor.connection}:
      async: true
  - machine.call.read
  - machine.call.send
  - negotiate
---
export default async function(input, tools, context) {
  const audio = tools['rtc.open_audio']({seconds:30});
  const source = await context.receipt(audio);
  await tools["machine.call.read"]({call:source.callId, wait:5000, limit:1});
  await tools.negotiate({call:source.callId});
  const session = tools['${descriptor.connection}'](input.model);
  const model = await context.receipt(session);
  let page = await tools["machine.call.read"]({call:model.callId, wait:5000, limit:1});
  await tools["machine.call.send"]({call:model.callId, content:{type:'respond',audio:{call:source.callId,milliseconds:500}}});
  let response;
  for (let i=0;i<5 && !response;i++) {
    page = await tools["machine.call.read"]({call:model.callId,after:page.cursor,wait:5000,limit:4});
    response = page.records.find(record => record.content.type === 'session.response');
    if (page.outcome && !response) throw new Error('Model ended without its response');
  }
  if (!response) throw new Error('Missing bounded audio response');
  await tools["machine.call.send"]({call:model.callId,content:{type:'close'}});
  const modelResult = await session;
  await tools["machine.call.send"]({call:source.callId,content:{type:'close'}});
  const audioResult = await audio;
  return {source, model, response:response.content, modelResult, audioResult};
}`}], 'duplex', [], grants)
    const root = await machine.prepare(bundle, grants), id = await machine.invoke(root, live ? 'call' : 'duplex',
      live ? {milliseconds: duration ?? (loss ? 30000 : real ? 10000 : 3000), mode: dictation ? 'dictation' : 'conversation'} : {model: request},
      {calls: conversation ? 8192 : 80, steps: conversation ? 24576 : 160, concurrency: 6,
        deadline: Math.min(context.deadline - 3000, Date.now() + (duration ?? 0) + (funded ? 60000 : 40000))})
    let client: Promise<void> | undefined
    if (live) client = (async () => {
      const reader = machine.subscribe(id, {signal: context.signal}).getReader()
      let connected = false
      try {
        for (;;) {
          const item = await reader.read()
          if (item.done) throw new Error('Call ended before audio readiness')
          if (connected && real) {
            if (item.value.records.some(record => (record.content as any)?.type === 'session.ready')) {
              await page.evaluate(({offsets, monitor}) => {
                const fixture = (globalThis as any).fixtureAudio, start = fixture.audio.currentTime
                fixture.source.start(start)
                if (monitor) {
                  const started = performance.now(), values = new Float32Array(fixture.analyser.fftSize)
                  const witness = {sampleRate: fixture.audio.sampleRate, overflow: false, windows: [] as {at: number; rms: number}[],
                    peaks: offsets.map((offset: number) => ({offset, at: 0, rms: 0, values: [] as number[]}))}
                  fixture.decodedOutput = witness
                  fixture.decodedTimer = setInterval(() => {
                    if (witness.windows.length >= 19000) {witness.overflow = true; clearInterval(fixture.decodedTimer); return}
                    fixture.analyser.getFloatTimeDomainData(values)
                    const mean = values.reduce((sum: number, value: number) => sum + value, 0) / values.length
                    const rms = Math.sqrt(values.reduce((sum: number, value: number) => sum + (value - mean) ** 2, 0) / values.length)
                    const at = performance.now() - started
                    witness.windows.push({at, rms})
                    for (const peak of witness.peaks) if (at >= peak.offset && at < peak.offset + 60000 && rms > peak.rms)
                      Object.assign(peak, {at, rms, values: Array.from(values)})
                  }, 100)
                }
                // Predeclared independent stimuli, never a retry selected from
                // an earlier model result or a connection failure.
                for (const offset of offsets.filter(value => value > 0)) {
                  const source = fixture.audio.createBufferSource()
                  source.buffer = fixture.source.buffer; source.connect(fixture.gain); source.start(start + offset / 1000)
                }
              }, {offsets: stimulusOffsetsMs, monitor: !!funded})
              return
            }
            continue
          }
          const ready = item.value.records.find(record => record.direction === 'output' && (record.content as any)?.type === 'audio.ready')
          if (!ready) continue
          const negotiate = bindings.get('negotiate')?.implementation
          if (!negotiate || !('tool' in negotiate)) throw new Error('Controlled negotiation binding missing')
          await negotiate.tool.execute({call: (ready.content as any).call}, {id: 'evaluation-client', signal: context.signal})
          await machine.send(id, {id: 'client:connected', content: {type: 'connected'}})
          connected = true
          if (!real) return
        }
      } finally {await reader.cancel(); reader.releaseLock()}
    })()
    void client?.catch(() => machine.cancel(id))
    const abort = () => {void machine.cancel(id)}; context.signal.addEventListener('abort', abort, {once: true})
    try {
      const outcome = await machine.run(id)
      await client
      networkStop.abort(); await networkTask
      if (external) await sampleNetwork(true)
      await context.evidence.json('result', {id, outcome})
      if (observation) await context.evidence.json('provider-to-browser', await observation)
      if (afterInterruption) await context.evidence.json('after-interruption', await afterInterruption)
      if (!loss) assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    } finally {context.signal.removeEventListener('abort', abort)}
}

async function assessAudioAttachment(evidence: Parameters<import('../scenario.ts').Grader['assess']>[0]): Promise<import('../scenario.ts').Grade> {
    const originalInput = await evidence.json<Samples>('browser-to-provider')
    const incoming = frequency(originalInput)
    const outgoing = frequency(await evidence.json<Samples>('provider-to-browser'))
    const result = await evidence.json<any>('result'), usage = await evidence.json<any>('usage'), protocol = await evidence.json<any>('protocol')
    const content = result.outcome.content, scope = content?.response?.media?.observation?.scope
    const timing = await evidence.json<any>('timing')
    const continuous = await evidence.json<any>('continuous')
    if (continuous.live) {
      const executions = await evidence.json<any[]>('executions')
      const prompt = executions.find(execution => execution.target.definition.name === (continuous.dictation ? 'dictation' : 'voice'))
      const model = prompt?.calls.find((call: any) => call.target?.id === 'gemini-live-live')
      const outcome = model?.outcome?.content
      const route = !continuous.relay || continuous.selectedPair?.remote === 'relay'
        && continuous.selectedPair.local === 'relay' && continuous.selectedPair.state === 'succeeded'
      if (continuous.loss) {
        const beforeLoss = frequency({...originalInput, values: originalInput.values.slice(0, continuous.relayLostAfterSamples)})
        const release = await evidence.json<any>('transport-release')
        const sources = executions.flatMap(execution => execution.calls).filter(call => call.target?.id === 'rtc.open_audio')
        const observed = model?.outcome && sources.length === 1 && sources[0].outcome
        const sourceContent = sources[0]?.outcome?.content
        const source = sourceContent?.profile === 'webrtc-audio-v1' ? sourceContent : sourceContent?.observation
        const provider = outcome?.result?.observation ?? outcome?.observation
        const ended = ['connection-failed', 'duration-limit'].includes(source?.terminal?.reason)
          || source?.terminal?.reason === 'requested' && outcome?.result?.reason === 'input-allowance-ended'
            && outcome.media?.input_samples === outcome.media?.scope?.milliseconds * 48
        const ok = observed && route && continuous.relayStopped && protocol.contexts === 1
          && continuous.relayLostAfterSamples > 0 && Math.abs(beforeLoss.hz - 440) < 25 && beforeLoss.coherentEnergy > 0.3
          && Math.abs(outgoing.hz - 660) < 40 && outgoing.coherentEnergy > 0.3
          && usage.pending === 0 && usage.unknown === 1 && usage.stopped === true
          && release.remaining === 0 && release.observations.every((item: any) => item.release === 'confirmed')
          && source?.release === 'confirmed' && ended && provider?.worker_joined === true
          && executions.every(execution => execution.outcome !== null)
        return {status: ok ? 'pass' : 'fail', explanation: 'A nominated relay path must carry media before its isolated TURN process is stopped. Original uses must end within their allowances with no reopened provider/transport and unknown unfinished input cost. ICE failure and finite expiry remain distinct; this does not prove immediate loss detection or WAN traversal.',
          evidence: ['turn/binary', 'turn/exit', 'transport-release', 'history.bundle', 'executions', 'result', 'usage', 'continuous', 'browser-to-provider', 'provider-to-browser'],
          metrics: {beforeLossInputHz: beforeLoss.hz, firstOutputHz: outgoing.hz, inputSamplesAtLoss: continuous.relayLostAfterSamples,
            inputSamplesTotal: originalInput.values.length, iceFailureObserved: source?.terminal?.reason === 'connection-failed' ? 1 : 0,
            inputAllowanceEnded: outcome?.result?.reason === 'input-allowance-ended' ? 1 : 0}}
      }
      const after = frequency(await evidence.json<Samples>('after-interruption'))
      const ok = route && result.outcome.status === 'completed' && protocol.contexts === 1 && continuous.frames >= 150
        && Math.abs(incoming.hz - 440) < 25 && incoming.coherentEnergy > 0.3
        && Math.abs(outgoing.hz - 660) < 40 && outgoing.coherentEnergy > 0.3
        && Math.abs(after.hz - 880) < 40 && after.coherentEnergy > 0.3
        && continuous.toolStarted === (continuous.dictation ? 0 : 1) && continuous.toolCancelled === continuous.toolStarted
        && outcome?.result?.observation?.worker_joined === true && outcome?.media?.output_discarded_samples > 0
        && usage.completed === 1 && usage.unknown === 1 && usage.pending === 0 && usage.stopped === true
        && timing.firstUsage.pending === 1
      return {status: ok ? 'pass' : 'fail', explanation: 'The published composition must borrow only its parent audio, keep input during interruption, cancel its own pending Tool, render two independently decoded tones in order and close one provider use. Unreported continuous-input cost remains unknown. Dictation must reuse the same machinery without a tool. This does not prove physical audio, provider recognition, WAN or remote heard positions.',
        evidence: ['runtime', 'history.bundle', 'executions', 'result', 'usage', 'protocol', 'continuous', 'browser-to-provider', 'provider-to-browser', 'after-interruption'],
        metrics: {inputHz: incoming.hz, firstOutputHz: outgoing.hz, nextOutputHz: after.hz, toolCancelled: continuous.toolCancelled}}
    }
    const ok = result.outcome.status === 'completed' && Math.abs(incoming.hz - 440) < 25 && incoming.coherentEnergy > 0.3
      && Math.abs(outgoing.hz - 660) < 40 && outgoing.coherentEnergy > 0.3
      && protocol.contexts === 1 && protocol.events.filter((event: any) => event.activityStart).length === 1
      && protocol.events.filter((event: any) => event.activityEnd).length === 1
      && content.response.media.delivery === 'locally-accepted' && scope.source === content.source.callId && scope.invocation === content.model.callId
      && content.response.media.observation.closed === true && content.response.media.observation.native_cut === 'confirmed'
      && content.modelResult.observation.worker_joined === true && content.audioResult.release === 'confirmed'
      && usage.completed === 1 && usage.unknown === 0 && usage.pending === 0
      && timing.firstUsage.pending === 1 && timing.lastInput - timing.firstInput > 200
      && timing.firstOutput < timing.browserObservation && timing.browserObservation < timing.completion
    return {status: ok ? 'pass' : 'fail', explanation: 'Independent waveforms and timestamps must prove incremental input, audible decoded output before completion, prior Usage admission, exact call provenance and joined owners. The buffered predecessor must fail this witness. A controlled SDK peer does not establish real Gemini recognition, physical audio, automatic VAD or WAN behavior.',
      evidence: ['runtime', 'history.bundle', 'executions', 'result', 'usage', 'protocol', 'browser-to-provider', 'provider-to-browser', 'timing'],
      metrics: {inputHz: incoming.hz, outputHz: outgoing.hz, inputCoherentEnergy: incoming.coherentEnergy, outputCoherentEnergy: outgoing.coherentEnergy,
        inputSpanMs: timing.lastInput - timing.firstInput, playbackBeforeCompletionMs: timing.completion - timing.browserObservation}}
}
