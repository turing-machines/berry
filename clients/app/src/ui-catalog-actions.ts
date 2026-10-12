import type {Json} from '../../../machine/memory/value.ts'
import type {Api} from '../../shared/api.ts'
import type {SurfaceReference} from '../../../machine/ui/content.ts'
import {readResolvedSurface, type ResolvedSurface} from '../../../server/observations.ts'
import type {Part} from '../../../machine/ports/content.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {readUIReference} from './ui-reference.ts'
import type {Destination} from '../../shared/destination.ts'

type Identity = {machineId: string; generation: number}
type CatalogContext = {api: Api; source: SurfaceReference; opened: boolean; value: ResolvedSurface | undefined;
  machine: Identity | undefined; current(): Identity | undefined;
  onInstance: ((id: string, kind?: 'instance' | 'execution') => void) | undefined;
  onFile: ((part: Exclude<Part, {text: string}>) => void) | undefined;
  onConversationAccess: ((target: Extract<Destination, {kind: 'instance'}>) => void) | undefined}

// Integration of trusted installed catalog controls with application services.
// Generic surface publication, rendering and action delivery own no grant policy.
export function catalogAction(command: unknown, context: CatalogContext): Promise<Json> | undefined {
  if (!isObject(command) || !['conversation_settings', 'configure_conversation', 'open_conversation_access', 'open_reference'].includes(String(command.operation))) return
  return apply(command, context)
}
async function apply(command: unknown, context: CatalogContext): Promise<Json> {
  const {api, source, onInstance, onFile} = context
  if (isObject(command) && ['conversation_settings', 'configure_conversation', 'open_conversation_access'].includes(String(command.operation))) {
    const write = command.operation === 'configure_conversation'
    if (!hasKeys(command, write ? ['operation', 'version', 'permissions'] : ['operation'])
      || !context.opened || context.value?.format !== 'json-render' || !context.value.current || !context.machine)
      throw new Error('Conversation settings require an opened current catalog interface')
    if (write && (!Number.isSafeInteger(command.version) || Number(command.version) < 0 || !Array.isArray(command.permissions)
      || command.permissions.length > 512 || command.permissions.some(id => typeof id !== 'string' || !id || id.length > 1024)))
      throw new Error('Invalid conversation permission selection')
    const expected = context.machine, signal = AbortSignal.timeout(30000)
    const observed = await api.info(signal)
    const resolved = readResolvedSurface(await api.resource('ui', signal, {operation: 'resolve', source}), source)
    if (context.current() !== expected || observed.machineId !== expected.machineId || observed.generation !== expected.generation
      || !resolved.current || resolved.format !== 'json-render' || !resolved.instanceId || resolved.instanceId !== context.value!.instanceId)
      throw new Error('This settings card no longer belongs to the current conversation')
    if (command.operation === 'open_conversation_access') {
      if (!context.onConversationAccess) throw new Error('The tool chooser is unavailable in this view')
      context.onConversationAccess({...expected, kind: 'instance', id: resolved.instanceId})
      return {opened: true}
    }
    return write ? api.configureConversation(resolved.instanceId, Number(command.version), command.permissions as string[], signal, expected)
      : api.conversationSettings(resolved.instanceId, signal)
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
