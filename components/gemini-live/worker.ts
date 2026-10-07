import {parentPort, workerData} from 'node:worker_threads'
import {GoogleGenAI, type LiveConnectConfig, type Session} from '@google/genai'

// The SDK does not expose its socket before connect resolves. This worker owns
// setup as well as the connected session, so cancellation can join both phases.
const port = parentPort!
const options = workerData as {key: string; model: string; config: LiveConnectConfig; endpoint: string; continuing?: boolean}
const automatic = options.config.realtimeInputConfig?.automaticActivityDetection?.disabled === false
let session: Session | undefined, ended = false, outstanding = 0, bytes = 0, count = 0
let activity = false, inputFrames = 0
let generation = 0
const held = new Map<number, number>()
function fail(reason: string) {
  if (ended) return
  ended = true
  port.postMessage({kind: 'failure', reason})
  session?.close()
}
port.on('message', message => {
  if (message.kind === 'ack') {
    const size = held.get(message.id)
    if (size !== undefined) {held.delete(message.id); outstanding -= size}
    return
  }
  if (ended || !session) return
  try {
    if (message.kind === 'resume') {
      if (!options.continuing || generation >= 4 || typeof message.handle !== 'string' || !message.handle || message.handle.length > 4096)
        throw new Error('Invalid checkpoint continuation')
      generation++
      session.close(); session = undefined
      void connect({...options.config, sessionResumption: {handle: message.handle}}, generation)
    }
    else if (message.kind === 'content') session.sendClientContent(message.value)
    else if (message.kind === 'audio') {
      if (!Array.isArray(message.frames) || !message.frames.length || message.frames.length > 500
        || message.frames.some((data: unknown) => typeof data !== 'string' || data.length !== 1280)) throw new Error('Invalid audio window')
      // One admitted finite window bounds the SDK's otherwise unobservable send
      // queue to 480000 PCM bytes. No ongoing microphone producer is attached.
      session.sendRealtimeInput({activityStart: {}})
      for (const data of message.frames) session.sendRealtimeInput({audio: {data, mimeType: 'audio/pcm;rate=48000'}})
      session.sendRealtimeInput({activityEnd: {}})
    }
    else if (message.kind === 'realtimeInput') {
      const value = message.value
      if (value.activityStart && !automatic && !activity) {activity = true; inputFrames = 0}
      else if (value.audio && (automatic || activity) && ++inputFrames <= (options.continuing ? 180000 : automatic ? 12000 : 500) && typeof value.audio.data === 'string'
        && value.audio.data.length === 1280 && value.audio.mimeType === 'audio/pcm;rate=48000') {}
      else if (value.activityEnd && !automatic && activity && inputFrames > 0) activity = false
      else if (value.audioStreamEnd === true && automatic && inputFrames > 0) {}
      else throw new Error('Invalid streaming activity')
      session.sendRealtimeInput(value)
      // This acknowledges SDK submission only. The SDK exposes no public
      // network-drain receipt; the entire activity still has a finite byte cap.
      port.postMessage({kind: 'submitted', id: message.id})
    }
    else if (message.kind === 'tools') session.sendToolResponse(message.value)
    else if (message.kind === 'close') {ended = true; session.close(); port.postMessage({kind: 'closed'})}
    else fail('Invalid worker command')
  } catch {fail('Gemini send failed; dispatch effects are uncertain')}
})
const client = new GoogleGenAI({apiKey: options.key, httpOptions: {baseUrl: options.endpoint, apiVersion: 'v1beta'}})
async function connect(config: LiveConnectConfig, current: number) {
await client.live.connect({model: options.model, config, callbacks: {
  onmessage: event => {
    if (ended) return
    const value = JSON.parse(JSON.stringify(event)), size = Buffer.byteLength(JSON.stringify(value))
    bytes += size
    if (size > 262144 || bytes > (options.continuing ? 268435456 : 8388608)
      || ++count > (options.continuing ? 65536 : 4096) || held.size >= 32 || outstanding + size > 1048576) {
      fail('Gemini event or delivery allowance exceeded'); return
    }
    held.set(count, size); outstanding += size
    port.postMessage({kind: current === generation ? 'event' : 'retired', id: count, value, generation: current})
  },
  onerror: () => {if (current === generation) fail('Gemini transport failed; dispatch effects are uncertain')},
  onclose: event => {if (!ended && current === generation) fail(`Gemini connection ended with code ${event.code}; no automatic replay`)},
}}).then(value => {
  if (ended || current !== generation) value.close()
  else {session = value; port.postMessage({kind: 'ready', generation: current})}
}, () => fail('Gemini setup failed; credentials and provider diagnostics are withheld'))
}
void connect(options.config, 0)
