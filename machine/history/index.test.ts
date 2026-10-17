import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {SectionReader, SectionWriter, Table} from './index.ts'

test('a sorted run written past the writer\'s first buffer finds every address and only those', () => {
  const refs = Array.from({length: 5000}, () => 'sha256:' + randomBytes(32).toString('hex')).sort()
  const writer = new SectionWriter()
  writer.text('machine')
  writer.uint(refs.length)
  for (const [index, ref] of refs.entries()) {writer.ref(ref); writer.uint(index); writer.zero(16)}
  const reader = new SectionReader(writer.finish())
  assert.equal(reader.text(), 'machine')
  const run = reader.run(52), table = new Table(run, index => run.uint(index, 0))
  assert.ok(reader.done)
  for (const [index, ref] of refs.entries()) assert.equal(table.get(ref), index)
  assert.equal(table.get('sha256:' + randomBytes(32).toString('hex')), undefined)
  assert.equal(table.has('not an address'), false)
  table.set(refs[7]!, -1)
  table.set('sha256:' + '0'.repeat(64), -2)
  assert.deepEqual([table.get(refs[7]!), table.size], [-1, refs.length + 1])
  assert.equal([...table].length, refs.length + 1)
})
