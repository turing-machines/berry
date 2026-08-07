import { Log } from './log.js'
import { image, names, rebuild, unseen } from './projections.js'

// A session: cells laid, a name bound, mail landing, a correction made.
const log = new Log()
let tip

const on = (type, payload, by, extra = []) => (tip = log.append(type, payload, by, [tip?.hash, ...extra].filter(Boolean))).hash

on('set', { key: 'system/law', value: 'answer briefly' }, 'core')
on('set', { key: 'tools/bash', value: { params: { command: 'the shell line' } } }, 'core')
const text = on('assistant', 'a script that greets', 'berry')
on('ref', { name: 'text/greet', at: text }, 'berry')
const covered = tip.hash
on('user', 'what tools do I hold?', 'user')
// A correction is a NEW fact, never an edit of the old one.
on('set', { key: 'system/law', value: 'answer briefly, and cite the block' }, 'berry')
on('set', { key: 'tools/bash', value: null }, 'berry')

const img = image(log.trajectory(tip.hash))

console.log('entries:', log.entries.length)
console.log('system:', [...img.system.entries()])
console.log('tools:', Object.keys(img.tools))
console.log('names:', [...names(log.entries).entries()])
console.log(
  'unseen since the marker:',
  unseen(log, tip.hash, covered).map((e) => e.type),
)

// The rebuild proof: the projection is a function of the log, and nothing
// else. If this ever fails, some view has started keeping its own truth.
const same = JSON.stringify([...rebuild(log, tip.hash).system]) === JSON.stringify([...img.system])
console.log('rebuild equals incremental:', same)

// The old fact is still there — history is not rewritten, it is extended.
const laws = log.entries.filter((e) => e.type === 'set' && e.payload.key === 'system/law')
console.log('every version of the law is still on the record:', laws.map((e) => e.payload.value))
