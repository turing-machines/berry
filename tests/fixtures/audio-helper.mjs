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
let recordingOffset = 0, recordingSequence = 0, recordingTimer
lines.on('line', line => {
  if (request) {
    if (request.operation === 'record') {clearTimeout(recordingTimer); recordingEnd('partial'); return}
    reply('partial', 2, 1); return
  }
  request = JSON.parse(line)
  if (request.operation === 'sources') {
    process.stdout.write(JSON.stringify({scope: request.scope, sources, complete: state.complete ?? true}))
    process.exit(0)
  }
  if (!sources.some(source => source.endpoint === request.endpoint)) {refuse(); return}
  if (request.operation === 'record') {recordingChunk(); return}
  if (mode === 'lost') {process.exit(0); return}
  if (mode === 'overflow') {process.stdout.write('x'.repeat(3 * 1024 * 1024)); return}
  if (mode === 'wait') return
  if (mode === 'bad-source') request.endpoint = 'replacement'
  const partial = mode === 'partial' || mode === 'invalidated' || mode === 'coerced-status'
  reply(partial ? 'partial' : 'complete', partial ? 2 : request.samples, partial || mode === 'gap' ? 1 : 0)
})
function value(status, samples, flags) {
  const pcm = Buffer.alloc(samples * 2, 1)
  const value = {scope: request.scope, endpoint: request.endpoint, name: 'Controlled source', status, invalidated: mode === 'invalidated',
    reason: status === 'partial' ? 'Controlled disconnect' : 'Controlled bounded completion', stop: 'confirmed', drain: status === 'partial' ? 'unknown' : 'confirmed', discardedTailSamples: 0,
    samples, bufferSamples: 320, pcm16: pcm.toString('base64'), packets: [{offset: 0, samples, discontinuity: !!flags, silent: false, timestampValid: true, position: '0', timestamp: '9999999999999999999'}], conversion: 'Controlled generated PCM16',
    clocks: {offset: 'Retained PCM samples at 16000 Hz', position: 'Controlled sample position', timestamp: 'Controlled 100-nanosecond clock'}}
  if (mode === 'not-started-with-samples') Object.assign(value, {status: 'partial', stop: 'not-started', drain: 'not-started'})
  if (mode === 'drained-without-stop') Object.assign(value, {status: 'partial', stop: 'unknown', drain: 'confirmed'})
  if (mode === 'coerced-status') Object.assign(value, {status: ['complete'], stop: 'unknown', drain: 'unknown'})
  if (!samples) value.packets = []
  return value
}
function reply(status, samples, flags) {
  process.stdout.write(JSON.stringify(value(status, samples, flags)))
  process.exit(0)
}
function recordingChunk() {
  if (recordingOffset >= request.samples) {recordingEnd('complete'); return}
  const samples = Math.min(request.segmentSamples, request.samples - recordingOffset)
  const chunk = value('partial', samples, mode === 'record-gap' ? 1 : 0)
  chunk.stop = chunk.drain = 'unknown'
  chunk.packets[0].position = String(recordingOffset)
  const frame = {kind: 'segment', offset: recordingOffset, sequence: recordingSequence, value: chunk}
  if (mode === 'record-sequence' && recordingSequence) frame.sequence++
  if (mode === 'record-kind' && recordingSequence) frame.kind = ['segment']
  process.stdout.write(JSON.stringify(frame) + '\n')
  recordingOffset += samples; recordingSequence++
  if (mode === 'record-lost') {process.exit(0); return}
  if (mode === 'record-hold') return
  recordingTimer = setTimeout(recordingChunk, mode === 'record-flood' ? 0 : 50)
}
function recordingEnd(status) {
  const end = value(status, 0, 0); end.drain = 'confirmed'
  process.stdout.write(JSON.stringify({kind: 'end', offset: recordingOffset, sequence: recordingSequence, value: end}) + '\n')
  process.exit(0)
}
function refuse() {
  process.stdout.write(JSON.stringify({scope: request.scope, endpoint: request.endpoint, name: 'Unavailable controlled source', status: 'refused', reason: 'Selected endpoint disappeared before acquisition',
    invalidated: true,
    stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, samples: 0, bufferSamples: 0, pcm16: '', packets: [], conversion: 'No conversion',
    clocks: {offset: 'No samples', position: 'No observation', timestamp: 'No observation'}}))
  process.exit(0)
}
