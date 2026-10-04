import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api} from '../clients/shared/api.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {agentEntry} from '../evals/scenarios/agent-builder/deliver.ts'

test('Builder evaluation invokes a declared public agent through its exact implementation entry across revisions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-builder-entry-'))
  const code = new JavaScript()
  const machine = await compose(join(directory, 'machine.sqlite'), [], 2, {load: compositionLoader(new ModelCatalog([]), [], code)})
  const token = 'controlled-builder-evaluation-owner-token'
  const host = new Host(machine, {token, limits: {calls: 8, steps: 16, concurrency: 2, timeout: 30000}}, new SystemClock())
  const api = new Api({url: await host.listen(), token}, fetch), signal = AbortSignal.timeout(10000)
  t.after(async () => {await host.close(); await code.close(); await rm(directory, {recursive: true, force: true})})
  const prepare = async (entry: string, prefix: string) => {
    const source = buildComposition([{path: 'implementation.md', content: `---
name: ${entry}
description: Normalize an input title.
language: javascript
---
export default input => ${JSON.stringify(prefix)} + input.trim().toUpperCase()`}], entry)
    const bytes = packageBundle(source, {name: 'test/title-helper', version: entry},
      {title_helper: {title: 'Title helper', description: 'Normalize titles.', entry}})
    return (await api.prepare(await api.admit(bytes, signal), [], signal)).root
  }
  const first = await prepare('title_helper.uppercase_note', 'NOTE: ')
  const selected = await api.selectInstallation('title-helper', 0, first, signal)
  const second = await prepare('formatting.title', 'TITLE: ')
  await api.selectInstallation('title-helper', selected.version, second, signal)
  await assert.rejects(api.invoke(first, 'title_helper', 'wrong-export', signal, ' Berry works '), /Unknown installed export/)
  for (const [root, entry, expected, request] of [
    [second, 'formatting.title', 'TITLE: BERRY WORKS', 'current'],
    [first, 'title_helper.uppercase_note', 'NOTE: BERRY WORKS', 'retained'],
  ] as const) {
    const observed = await agentEntry({api}, root, 'title_helper', signal)
    assert.equal(observed, entry)
    const execution = await api.invoke(root, observed, request, signal, ' Berry works ')
    assert.deepEqual(await machine.run(execution), {status: 'completed', content: expected})
  }
  await assert.rejects(agentEntry({api}, first, 'title_helper.uppercase_note', signal), /has no public entry/)
})
