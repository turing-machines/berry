import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomBytes, createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import {Machine} from '../../machine/machine.ts'
import {Services, type Service} from '../../machine/services.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {WebRTCAudioComponent} from '../../components/webrtc/component.ts'
import {RealtimeAudioChannel} from '../../composition/realtime-audio.ts'
import {Host} from '../../composition/host.ts'
import type {Json} from '../../machine/memory/value.ts'

import {frequency, type Samples} from '../graders/audio.ts'

export default scenario({id: 'realtime-audio', version: '2', boundary: 'contract', modelMode: 'none', timeoutMs: 90000,
  description: 'An isolated machine and independent Chromium exchange synthetic duplex Opus, retain queue/cut/stop evidence and refuse replay after loss.', evidenceBytes: 16_777_216,
  async run(context) {
    const clock = new SystemClock(), path = join(context.directory, 'machine.sqlite')
    let history: History | undefined, services: Services | undefined, host: Host | undefined, owner: WebRTCAudioComponent | undefined
    const close = async () => {await services?.close(); await owner?.close(); await host?.close(); services = undefined; owner = undefined; host = undefined; history = undefined}
    context.defer('machine', close)
    context.collect('history', async () => {if (history) await context.evidence.save('history.bundle', await history.export(), 'application/json')})
    context.collect('media-observations', async () => {if (services) await context.evidence.json('media-observations', await services.list())})
    const open = async () => {
      history = await History.open(new FileStore(path), () => randomBytes(16).toString('hex'), {log: context.log})
      const state = new State(history), control = await Control.open(history, new Bindings([]), clock, 2, context.log)
      const machine = new Machine(control, undefined, state)
      owner = new WebRTCAudioComponent({clock, environment: {}}, {id: 'rtc', version: 1, selection: {
        package: WebRTCAudioComponent.package, enabled: true, dependencies: {}, configuration: {
          iceServers: [], relay: false, maxSeconds: 60, maxConnections: 2,
        }}})
      owner.start()
      services = new Services(state, [owner.resource], clock, undefined, context.log); await services.open()
      const token = randomBytes(32).toString('hex')
      host = new Host(machine, {token, limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}, clock,
        [new RealtimeAudioChannel(services, [owner.resource], clock)], undefined, undefined, context.log)
      return {url: await host.listen(), token, machine: machine.id}
    }
    let address = await open()
    const request = async (body?: Json, authorized = true) => {
      const response = await fetch(address.url + '/resources/realtime-audio', {method: body ? 'POST' : 'GET', signal: context.signal,
        headers: {...(authorized ? {authorization: 'Bearer ' + address.token} : {}), ...(body ? {'content-type': 'application/json'} : {})},
        ...(body ? {body: JSON.stringify(body)} : {})})
      return {status: response.status, value: await response.json()}
    }
    const declared = owner!.resource
    const start = {action: 'open', component: 'rtc', resource: declared.id, identity: declared.identity, requestId: 'duplex', name: 'Duplex audio', seconds: 45}
    assert.equal((await request(start, false)).status, 401)
    assert.equal((await services!.list()).length, 0)
    const opened = await request(start)
    assert.equal(opened.status, 200)
    const service = opened.value as Service, connection = owner!.resource.connection(service.id)!
    assert.equal(service.status, 'running')
    const offer = (await request({action: 'offer', service: service.id})).value as {type: 'offer'; sdp: string; mid: string}

    const executablePath = typeof context.input.chromium === 'string' ? context.input.chromium : chromium.executablePath()
    const browser = await chromium.launch({executablePath, headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required']})
    context.defer('browser', () => browser.close())
    await context.evidence.json('runtime', {node: process.version, platform: process.platform, architecture: process.arch,
      browser: browser.version(), browserSha256: createHash('sha256').update(await readFile(executablePath)).digest('hex'), backend: '@roamhq/wrtc@0.10.0'})
    const page = await browser.newPage()
    const answer = await page.evaluate(async offer => {
      const peer = new RTCPeerConnection({iceServers: []}), audio = new AudioContext({sampleRate: 48000})
      await audio.resume()
      const analyser = audio.createAnalyser(); analyser.fftSize = 8192
      const output = audio.createGain(); output.gain.value = 0
      analyser.connect(output).connect(audio.destination)
      peer.ontrack = event => {
        const stream = new MediaStream([event.track])
        audio.createMediaStreamSource(stream).connect(analyser)
        // This Chromium requires an active media element to pull the remote
        // WebRTC renderer. The process is muted; no physical speaker is tested.
        const element = document.createElement('audio'); element.autoplay = true; element.srcObject = stream
        document.body.append(element); void element.play().catch(() => {})
      }
      const source = audio.createOscillator(), gain = audio.createGain(), destination = audio.createMediaStreamDestination()
      source.frequency.value = 440; gain.gain.value = 0.1
      source.connect(gain).connect(destination); source.start()
      await peer.setRemoteDescription({type: offer.type, sdp: offer.sdp})
      const selected = peer.getTransceivers().find(item => item.mid === offer.mid)!
      await selected.sender.replaceTrack(destination.stream.getAudioTracks()[0]!); selected.direction = 'sendrecv'
      await peer.setLocalDescription(await peer.createAnswer())
      await new Promise<void>(resolve => {
        if (peer.iceGatheringState === 'complete') resolve()
        else peer.onicegatheringstatechange = () => {if (peer.iceGatheringState === 'complete') resolve()}
      })
      Object.assign(globalThis, {fixtureAudio: {peer, audio, analyser}})
      return peer.localDescription!.sdp
    }, offer)
    assert.equal((await request({action: 'answer', service: service.id, sdp: answer})).status, 200)
    // Deliberately stop reading: bounded credits must stop IPC delivery while
    // native reception continues. Retain the exact observed discard counters.
    await delay(1400, undefined, {signal: context.signal})
    const pressure = connection.read()
    await context.evidence.json('receive-pressure', pressure)
    const inbound: number[] = [], frameFacts: Json[] = []
    let sampleRate = 0
    for (let index = 0; index < 100; index++) {
      const frame = await connection.receive(AbortSignal.any([context.signal, AbortSignal.timeout(5000)]))
      assert.ok(frame)
      sampleRate = frame.format.sampleRate
      if (index >= 20) {
        for (let offset = 0; offset < frame.samples.length; offset += frame.format.channels) inbound.push(frame.samples[offset]! / 32768)
        frameFacts.push({sequence: frame.sequence, epoch: frame.epoch, position: frame.position, receivedAt: frame.receivedAt, format: frame.format})
      }
    }
    await context.evidence.json('browser-to-machine', {sampleRate, values: inbound})
    await context.evidence.json('received-frame-facts', frameFacts)
    let full = 0
    const silence = new Int16Array(480)
    for (let i = 0; i < 60; i++) if (connection.write(silence, connection.generation).status === 'full') full++
    const beforeCut = connection.generation, cut = connection.cut()
    const stale = connection.write(silence, beforeCut)
    const cutReceipt = await cut
    // Fixed generated waveform, paced once per 10 ms without a catch-up burst.
    let offset = 0
    for (let i = 0; i < 180; i++) {
      const frame = Int16Array.from({length: 480}, () => Math.round(6000 * Math.sin(2 * Math.PI * 660 * offset++ / 48000)))
      assert.equal(connection.write(frame, connection.generation).status, 'accepted')
      await delay(10, undefined, {signal: context.signal})
    }
    const outbound = await page.evaluate(async () => {
      const fixture = (globalThis as unknown as {fixtureAudio: {peer: RTCPeerConnection; audio: AudioContext; analyser: AnalyserNode}}).fixtureAudio
      const values = new Float32Array(fixture.analyser.fftSize); fixture.analyser.getFloatTimeDomainData(values)
      const stats: Record<string, unknown>[] = []
      ;(await fixture.peer.getStats()).forEach(item => {if (['inbound-rtp', 'outbound-rtp', 'codec'].includes(item.type)) stats.push(item)})
      return {sampleRate: fixture.audio.sampleRate, values: [...values], stats}
    })
    await context.evidence.json('machine-to-browser', outbound)
    const stopped = (await request({action: 'stop', service: service.id})).value as Service
    const retry = (await request(start)).value as Service
    assert.deepEqual(retry, stopped)
    await context.evidence.json('stopped', stopped)
    await context.evidence.json('cut', {full, stale, cutReceipt})
    const originalMachine = address.machine
    await close(); address = await open()
    const retained = (await request(start)).value as Service
    await context.evidence.json('reopened', {machine: address.machine, originalMachine, service: retained,
      originalConnectionLive: !!owner!.resource.connection(service.id)})

    // Kill exactly this isolated use's native child, then retain the real
    // Services uncertainty and confirm that request retry cannot create a peer.
    if (process.platform !== 'linux') throw new Error('This fault witness currently requires Linux process ownership observations')
    const faultRequest = {...start, requestId: 'worker-loss', name: 'Worker loss'}
    const fault = (await request(faultRequest)).value as Service
    const lost = owner!.resource.connection(fault.id)!
    const children = (await readFile(`/proc/${process.pid}/task/${process.pid}/children`, 'utf8')).trim().split(/\s+/).filter(Boolean)
    const matches = []
    for (const child of children) {
      const args = (await readFile(`/proc/${child}/cmdline`, 'utf8').catch(() => '')).split('\0')
      if (args.some(value => value.endsWith('/components/webrtc/worker.ts'))) matches.push(Number(child))
    }
    assert.equal(matches.length, 1, 'The isolated machine owns exactly one native media child')
    process.kill(matches[0]!, 'SIGKILL')
    await assert.rejects(lost.done, /without a final media report/)
    for (let i = 0; i < 100 && (services!.observe('worker-loss') as {status: string}).status === 'running'; i++) await delay(10)
    const lostRetry = (await request(faultRequest)).value as Service
    await context.evidence.json('worker-loss', {service: lostRetry, live: !!owner!.resource.connection(fault.id), observation: lost.read()})
    await context.evidence.json('result', {unauthorizedStatus: 401, mid: offer.mid, full, stale: stale.status, generation: cutReceipt.generation,
      originalMachine, reopenedMachine: address.machine})
  },
  graders: [{id: 'duplex-and-lifecycle', version: '2', required: true, async assess(evidence) {
    const incoming = frequency(await evidence.json<Samples>('browser-to-machine'))
    const outgoing = frequency(await evidence.json<Samples>('machine-to-browser'))
    const pressure = await evidence.json<{queuedReceive: number; observation: {counters: {droppedReceiveFrames: number}}}>('receive-pressure')
    const cut = await evidence.json<{full: number; stale: {status: string}; cutReceipt: {generation: number}}>('cut')
    const stopped = await evidence.json<Service & {result: {release: string; terminal: {reason: string}}}>('stopped')
    const reopened = await evidence.json<{machine: string; originalMachine: string; service: Service; originalConnectionLive: boolean}>('reopened')
    const loss = await evidence.json<{service: Service; live: boolean; observation: {release: string; terminal: unknown}}>('worker-loss')
    const passed = Math.abs(incoming.hz - 440) < 20 && incoming.rms > 0.01 && incoming.coherentEnergy > 0.3
      && Math.abs(outgoing.hz - 660) < 40 && outgoing.rms > 0.01 && outgoing.coherentEnergy > 0.3
      && pressure.queuedReceive <= 16 && pressure.observation.counters.droppedReceiveFrames > 0
      && cut.full >= 40 && cut.stale.status === 'stale' && cut.cutReceipt.generation === 1
      && stopped.status === 'stopped' && stopped.result.release === 'confirmed' && stopped.result.terminal.reason === 'requested'
      && reopened.machine === reopened.originalMachine && reopened.service.id === stopped.id && reopened.service.status === 'stopped' && !reopened.originalConnectionLive
      && loss.service.status === 'unknown' && !loss.live && loss.observation.release === 'confirmed' && loss.observation.terminal === null
    return {status: passed ? 'pass' : 'fail', explanation: (passed ? 'Independent retained waveforms and original service receipts establish synthetic duplex Opus and bounded lifecycle behavior on this runtime.' : 'The retained waveform or lifecycle evidence does not meet the duplex contract.') + ' This witness does not establish physical audio, TURN reachability, Windows/macOS, hostile-peer resilience or agent integration.',
      metrics: {incomingHz: incoming.hz, incomingRms: incoming.rms, incomingCoherentEnergy: incoming.coherentEnergy,
        outgoingHz: outgoing.hz, outgoingRms: outgoing.rms, outgoingCoherentEnergy: outgoing.coherentEnergy, outgoingZeroCrossingHz: outgoing.zeroCrossingHz},
      evidence: ['runtime', 'browser-to-machine', 'machine-to-browser', 'received-frame-facts', 'receive-pressure', 'cut', 'stopped', 'reopened', 'worker-loss', 'history.bundle']}
  }}],
})
