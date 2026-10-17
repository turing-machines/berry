import type {Json} from '../../../machine/memory/value.ts'
import type {Api} from '../../shared/api.ts'
import type {SurfaceReference} from '../../../machine/ui/content.ts'
import type {ResolvedSurface} from '../../../server/observations.ts'
import type {MediaPart} from '../../../machine/ports/content.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {readUIReference} from './ui-reference.ts'
import {executionStatus, threadStatus} from './presentation.ts'
import type {OpenedReference} from './ui-reference.ts'

type Identity = {machineId: string; generation: number}
type CatalogContext = {api: Api; source: SurfaceReference; opened: boolean; value: ResolvedSurface | undefined;
  machine: Identity | undefined; current(): Identity | undefined;
  onReference: ((reference: OpenedReference) => void) | undefined;
  onFile: ((part: MediaPart) => void) | undefined}

// Integration of trusted installed catalog controls with application services.
// Generic surface publication, rendering and action delivery own no grant policy.
export function catalogAction(command: unknown, context: CatalogContext): Promise<Json> | undefined {
  if (!isObject(command) || command.operation !== 'open_reference' && command.operation !== 'describe_reference') return
  return apply(command, context)
}
async function apply(command: unknown, context: CatalogContext): Promise<Json> {
  const {api, onReference, onFile} = context
  // Referenced work as its card shows it: its state in the one thread status,
  // when it last changed and its agent's icons, which are presentation only.
  // A technical execution has neither time nor icons of its own.
  if (isObject(command) && command.operation === 'describe_reference') {
    if (!hasKeys(command, ['operation', 'reference']) || !context.opened || context.value?.format !== 'json-render' || !context.machine)
      throw new Error('Reference state requires an opened catalog interface')
    const reference = readUIReference(command.reference), signal = AbortSignal.timeout(15000)
    if (reference.kind === 'file') return {status: null}
    if (reference.kind === 'execution') {
      const execution = await api.status(reference.id, signal)
      return {status: executionStatus(execution, !!execution.port?.output), updatedAt: null, icons: null}
    }
    const thread = await api.thread(reference.id, signal)
    return {status: threadStatus(thread), updatedAt: thread.updatedAt, icons: thread.icons ?? null}
  }
  if (isObject(command) && command.operation === 'open_reference') {
    if (!hasKeys(command, ['operation', 'reference']) || !context.opened || context.value?.format !== 'json-render' || !context.machine)
      throw new Error('Reference navigation requires an opened catalog interface')
    const reference = readUIReference(command.reference), expected = context.machine
    const signal = AbortSignal.timeout(15000)
    // The referenced work must exist on this machine before anything opens.
    if (reference.kind === 'thread' || reference.kind === 'execution')
      await (reference.kind === 'thread' ? api.thread(reference.id, signal) : api.status(reference.id, signal))
        .catch(() => {signal.throwIfAborted(); throw new Error(`The referenced ${reference.kind} is unavailable`)})
    const observed = await api.info(signal)
    if (context.current() !== expected || observed.machineId !== expected.machineId || observed.generation !== expected.generation)
      throw new Error('This reference belongs to a different machine generation')
    if (reference.kind !== 'file') {
      if (!onReference) throw new Error('Threads cannot be opened in this view')
      onReference({kind: reference.kind, id: reference.id})
    } else {
      if (!onFile) throw new Error('File previews are unavailable in this view')
      onFile(reference.part)
    }
    return {opened: true}
  }
  throw new Error('Unsupported catalog action')
}
