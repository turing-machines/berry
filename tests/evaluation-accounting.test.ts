import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {closedUsage} from '../evals/accounting.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Usage} from '../machine/usage.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {describeModels} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'

test('final accounting sees settlements after an earlier pending observation without altering retained History', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-final-accounting-')), path = join(directory, 'history.sqlite')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(path), () => 'accounting'), since = history.revision
  const usage = new Usage(new State(history), since, '5')
  const descriptor = describeModels([new OpenRouterComponent()]).models.find(item => item.connection === 'openrouter-deepseek-v4.1-flash')!
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  const operation = usage.bind(descriptor, {definition: {name: 'generate', description: 'Late settlement'}, execute: async () => {
    entered.resolve(); await gate.promise; return {isError: false, content: {usage: {prompt_tokens: 100, completion_tokens: 10}}}
  }})
  const call = operation.execute(null, {id: 'original', signal: new AbortController().signal})
  await entered.promise
  const before = await usage.read() as {pending: number}
  assert.equal(before.pending, 1)
  gate.resolve(); await call
  const settled = await usage.read()
  await history.close()
  const original = await readFile(path)
  assert.deepEqual(await closedUsage(path, since, '5'), settled)
  assert.deepEqual(await readFile(path), original)
})
