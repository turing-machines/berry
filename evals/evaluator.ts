import {dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPackageManifest} from '../host/package-manifest.ts'
import {evaluationProgram} from './reviewer.ts'
import {randomUUID} from 'node:crypto'
import {SystemClock} from '../adapters/clock/system.ts'
import {executionLimits, historyLimits} from '../host/execution-limits.ts'
import type {Extension} from '../adapters/extension.ts'
import {Host} from '../host/host.ts'
import {HostStorage} from '../host/host-storage.ts'
import {packageLimits} from '../host/package-limits.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import type {Value} from '../runtime/memory/value.ts'
import {interrupted} from '../utils/promise.ts'

// Runs an evaluator program in an isolated Host with explicit bindings & models.
export async function runEvaluator(
  database: string,
  requestId: string,
  name: 'evaluate' | 'review',
  facilities: ReadonlyMap<string, BindingDefinition>,
  routines: readonly BindingDefinition[],
  input: Value,
  deadline: number,
  signal: AbortSignal,
  models: readonly Extension<BindingDefinition>[],
) {
  const id = 'evaluation', bytes = packageLimits.valueBytes
  const rootDir = fileURLToPath(new URL('./agent/', import.meta.url))
  const manifest = await readPackageManifest(rootDir)
  const target = name === 'evaluate' ? manifest.main : manifest.entries?.[name]
  if (!target) throw new Error('Missing evaluator entry: ' + name)
  const imports = Object.fromEntries([...facilities].map(([key, binding]) => [key.replace('evaluation.', 'eval_'), binding.id]))
  const program = await evaluationProgram({manifest, rootDir}, new Map([[name, target]]), id, imports, dirname(database), signal)
  const entry = program.plan.root
  const bindings = [...program.composition.bindings, ...facilities.values(), ...routines]
  const storage = new HostStorage(id, database, historyLimits(bytes).valueBytes)
  const host = await Host.open({
    extensions: [storage, ...models],
    configure: context => ({
      id,
      identify: randomUUID,
      clock: new SystemClock(),
      history: context.get(storage),
      limits: executionLimits(1, bytes),
      bindings: [...bindings, ...models.map(model => context.get(model))],
    }),
  }, signal)
  try {
    const permissions = [...new Set(bindings.flatMap(binding => [binding.id, ...Object.values(binding.imports ?? {})]))]
    const client = host.runtime.connect({scope: id, entries: [entry], permissions, deadline})
    try {
      const admission = await client.startSession({binding: entry, input, requestId, persist: true}, signal, {attach: true})
      const result = admission.attachment ? (await interrupted(admission.attachment.done, signal)).thread.call.outcome
        : (await client.readSession(admission.sessionId, signal)).call.outcome
      if (result?.status !== 'completed') throw new Error('Evaluator ' + (result?.status ?? 'unloaded') + ': ' + JSON.stringify(result?.value))
      return result.value
    } finally {client.dispose()}
  } finally {await host.close()}
}
