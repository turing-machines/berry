import { fakeClock, memoryBlobs, memoryPeripheral, scriptedModel, systemClock } from './adapters.js'
import { Session } from './core.js'
import { checkPorts } from './ports.js'

/**
 * THE composition root — the one place that knows both halves. Everything
 * else in this miniature imports either the core or the adapters, never
 * both. When you can point at one file and say "this is where the world
 * gets attached", the architecture is real; when three files construct
 * adapters, it is a naming convention.
 */

export const live = () =>
  new Session(
    checkPorts({
      clock: systemClock(),
      blobs: memoryBlobs(),
      peripheral: memoryPeripheral(),
      model: scriptedModel(['live models plug in here']),
    }),
  )

/** The same core, a different universe — no I/O, no wall clock, no network. */
export const sealed = ({ files = {}, replies = [] } = {}) =>
  new Session(
    checkPorts({
      clock: fakeClock(),
      blobs: memoryBlobs(),
      peripheral: memoryPeripheral(files),
      model: scriptedModel(replies),
    }),
  )

if (import.meta.filename === process.argv[1]) {
  const s = sealed({ files: { 'notes.txt': 'the bytes' }, replies: ['I read it.'] })
  const data = await s.bringIn('notes.txt')
  console.log('brought in:', data.payload)
  console.log('step:', (await s.step('be brief', 'what did you read?')).text)
  console.log('wrote out:', await s.writeOut(0, 'copy.txt'), 'bytes')
  console.log('record:', s.record.map((e) => `${e.type}@${e.at}`))
}
