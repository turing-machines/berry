import type {Json} from '../../../machine/memory/value.ts'
import type {Api} from '../../shared/api.ts'
import type {SurfaceReference} from '../../../machine/ui/content.ts'
import type {ResolvedSurface} from '../../../server/observations.ts'
import type {Part} from '../../../machine/ports/content.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {readUIReference} from './ui-reference.ts'

type Identity = {machineId: string; generation: number}
type CatalogContext = {api: Api; source: SurfaceReference; opened: boolean; value: ResolvedSurface | undefined;
  machine: Identity | undefined; current(): Identity | undefined;
  onInstance: ((id: string, kind?: 'instance' | 'execution') => void) | undefined;
  onFile: ((part: Exclude<Part, {text: string}>) => void) | undefined}

// Integration of trusted installed catalog controls with application services.
// Generic surface publication, rendering and action delivery own no grant policy.
export function catalogAction(command: unknown, context: CatalogContext): Promise<Json> | undefined {
  if (!isObject(command) || command.operation !== 'open_reference' && command.operation !== 'describe_reference') return
  return apply(command, context)
}
async function apply(command: unknown, context: CatalogContext): Promise<Json> {
  const {api, onInstance, onFile} = context
  // A referenced instance's state as its card shows it: the work runs, has
  // answered and waits for the person, or ended.
  if (isObject(command) && command.operation === 'describe_reference') {
    if (!hasKeys(command, ['operation', 'reference']) || !context.opened || context.value?.format !== 'json-render' || !context.machine)
      throw new Error('Reference state requires an opened catalog interface')
    const reference = readUIReference(command.reference)
    if (reference.kind === 'file') return {status: null}
    const instance = await api.workspace(reference.id, AbortSignal.timeout(15000))
    return {status: instance.status === 'running' ? 'working' : instance.status === 'idle' ? 'ready'
      : instance.status === 'unknown' ? 'unknown' : instance.outcome?.status === 'completed' ? 'done'
      : instance.outcome?.status === 'cancelled' ? 'stopped' : 'failed'}
  }
  if (isObject(command) && command.operation === 'open_reference') {
    if (!hasKeys(command, ['operation', 'reference']) || !context.opened || context.value?.format !== 'json-render' || !context.machine)
      throw new Error('Reference navigation requires an opened catalog interface')
    const reference = readUIReference(command.reference), expected = context.machine
    const signal = AbortSignal.timeout(15000)
    const instance = reference.kind === 'instance' ? (await api.instances(signal)).find(item => item.id === reference.id)
      : reference.kind==='execution' ? await api.workspace(reference.id,signal) : undefined
    const observed = await api.info(signal)
    if (context.current() !== expected || observed.machineId !== expected.machineId || observed.generation !== expected.generation)
      throw new Error('This reference belongs to a different machine generation')
    if (reference.kind !== 'file') {
      if (!onInstance) throw new Error('Agent workspaces are unavailable in this view')
      if (!instance) throw new Error('The referenced agent instance is unavailable')
      onInstance(reference.id,reference.kind)
    } else {
      if (!onFile) throw new Error('File previews are unavailable in this view')
      onFile(reference.part)
    }
    return {opened: true}
  }
  throw new Error('Unsupported catalog action')
}
