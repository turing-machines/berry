import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, writeFile, readFile, rm} from 'node:fs/promises'
import {join, dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {sealGeneratedSource, verifySource} from '../evals/snapshot.ts'
import {digest} from '../evals/evidence.ts'

test('generation is sealed before qualification and cannot absorb edits to authored source', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-generated-source-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const write = async (name: string, data: string) => {await mkdir(dirname(join(directory, name)), {recursive: true}); await writeFile(join(directory, name), data)}
  await write('authored.ts', 'original')
  for (const name of ['catalog.json', 'client.js', 'style.css', 'stream.js', 'stream.d.ts', 'licenses.txt']) await write('adapters/json-render/dist/' + name, 'generated')
  for (const name of ['runtime', 'assets']) await write(`clients/app/src/generated/diagram-${name}.ts`, 'generated')
  const publicFile = 'clients/app/public/diagram-runtime-' + 'a'.repeat(64) + '.js'
  await write(publicFile, 'diagram')
  const files = {'authored.ts': digest('original'), 'adapters/json-render/dist/catalog.json': digest('stale')}
  const capture = {directory, files, hash: digest(JSON.stringify(files)), commit: 'original'}
  await assert.rejects(verifySource(capture), /Prepared source changed/)
  const source = await sealGeneratedSource(capture)
  await verifySource(source)
  assert.notEqual(source.hash, capture.hash)
  assert.equal(source.files[publicFile], digest('diagram'))
  const receipt = await readFile(join(directory, 'snapshot.json'), 'utf8')
  await write('authored.ts', 'mutated')
  await assert.rejects(sealGeneratedSource(capture), /Non-generated source changed/)
  assert.equal(await readFile(join(directory, 'snapshot.json'), 'utf8'), receipt)
})
