import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'

// Check retained records and configured packages against an exact candidate,
// using an exported snapshot; never open or stop the running user's machine.
const [candidate, bundle, output, ...extra] = process.argv.slice(2)
if (!candidate || !bundle || !output || extra.length) throw Error('Usage: desktop-profile-check.mjs <distribution> <history.bundle> <new-receipt.json>')
const load = name => import(pathToFileURL(join(candidate, 'resources/runtime/host', name)).href)
const [{BundleStore}, {History}, {State}, {Bindings}, {Installations}, {ComponentManager}, {distribution}] = await Promise.all([
  'adapters/stores/bundle.ts', 'machine/history/history.ts', 'machine/history/state.ts', 'machine/control/bindings.ts',
  'machine/installations.ts', 'machine/components.ts', 'composition/distribution.ts'].map(load))
const bytes = await readFile(bundle)
const store = await BundleStore.open((async function* () {yield bytes})(), {bytes: 134217728, values: 200000})
const history = await History.open(store, () => {throw Error('Expected retained History')})
try {
  const state = new State(history), bindings = new Bindings([])
  const installations = await Installations.open(history, bindings, state)
  const components = new ComponentManager(state, distribution.types.map(type => type.package))
  await components.open()
  const selected = [...await components.plan()].map(([id, plan]) => ({id, enabled: plan.record.selection?.enabled === true,
    available: plan.available, reason: plan.reason ?? null}))
  assert.ok(selected.every(item => !item.enabled || item.available), JSON.stringify(selected.filter(item => item.enabled && !item.available)))
  const receipt = {at: new Date().toISOString(), candidate: 'sha256:' + createHash('sha256').update(await readFile(join(candidate, '.berry-desktop-files.json'))).digest('hex'),
    machineId: history.machineId, generation: history.generation, revision: history.revision, preparations: installations.entries.length, components: selected,
    scope: 'Read-only exported History and package availability. Final delivery still performs its offline runtime inspection.'}
  await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
  console.log(JSON.stringify({candidate: receipt.candidate, revision: receipt.revision, preparations: receipt.preparations, available: true}))
} finally {await history.close()}
