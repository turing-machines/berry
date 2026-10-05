// Controlled subprocess protocol. It has no OS device access.
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
const mode = process.argv[2] ?? 'complete'
const scope = createHash('sha256').update(process.argv[3] ?? 'controlled-host').digest('hex')
if (process.argv.at(-1) === 'scope') {process.stdout.write(scope); process.exit(0)}
const state = process.env.BERRY_AUDIO_FIXTURE_STATE ? JSON.parse(readFileSync(process.env.BERRY_AUDIO_FIXTURE_STATE, 'utf8')) : {}
const sources = state.sources ?? [{endpoint: 'fixture', name: 'Controlled source'}, {endpoint: 'other', name: 'Other source'}]
const lines = createInterface({input: process.stdin})
let request
lines.on('line', line => {
  if (request) {reply('partial', 2, 1); return}
  request = JSON.parse(line)
  if (request.operation === 'sources') {
    process.stdout.write(JSON.stringify({scope: request.scope, sources, complete: state.complete ?? true}))
    process.exit(0)
  }
  if (!sources.some(source => source.endpoint === request.endpoint)) {refuse(); return}
  if (mode === 'lost') {process.exit(0); return}
  if (mode === 'overflow') {process.stdout.write('x'.repeat(3 * 1024 * 1024)); return}
  if (mode === 'wait') return
  if (mode === 'bad-source') request.endpoint = 'replacement'
  reply(mode === 'partial' ? 'partial' : 'complete', mode === 'partial' ? 2 : request.samples, mode === 'partial' || mode === 'gap' ? 1 : 0)
})
function reply(status, samples, flags) {
  const pcm = Buffer.alloc(samples * 2, 1)
  const value = {scope: request.scope, endpoint: request.endpoint, name: 'Controlled source', status,
    reason: status === 'partial' ? 'Controlled disconnect' : 'Controlled bounded completion', stop: 'confirmed', drain: status === 'partial' ? 'unknown' : 'confirmed', discardedTailSamples: 0,
    samples, bufferSamples: 320, pcm16: pcm.toString('base64'), packets: [{offset: 0, samples, discontinuity: !!flags, silent: false, timestampValid: true, position: '0', timestamp: '9999999999999999999'}], conversion: 'Controlled generated PCM16',
    clocks: {offset: 'Retained PCM samples at 16000 Hz', position: 'Controlled sample position', timestamp: 'Controlled 100-nanosecond clock'}}
  if (mode === 'not-started-with-samples') Object.assign(value, {status: 'partial', stop: 'not-started', drain: 'not-started'})
  if (mode === 'drained-without-stop') Object.assign(value, {status: 'partial', stop: 'unknown', drain: 'confirmed'})
  process.stdout.write(JSON.stringify(value))
  process.exit(0)
}
function refuse() {
  process.stdout.write(JSON.stringify({scope: request.scope, endpoint: request.endpoint, name: 'Unavailable controlled source', status: 'refused', reason: 'Selected endpoint disappeared before acquisition',
    stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, samples: 0, bufferSamples: 0, pcm16: '', packets: [], conversion: 'No conversion',
    clocks: {offset: 'No samples', position: 'No observation', timestamp: 'No observation'}}))
  process.exit(0)
}
