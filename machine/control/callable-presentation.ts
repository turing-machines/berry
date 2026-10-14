import type {Target} from './call.ts'

export type CallablePresentation = Readonly<{
  category: 'platform' | 'components' | 'models' | 'compositions' | 'internal'
  group: string
  kind: Target['kind']
}>

// Display metadata for retained platform identities. This neither aliases a
// callable nor changes its definition, version, accepted grants or authority.
const retainedPlatform = new Map<string, Pick<CallablePresentation, 'category' | 'group'>>([
  ['ui', ['show_ui', 'inspect_ui', 'unpublish_ui', 'request_user_input', 'request_user_interaction', 'request_user_terminal']],
  ['instance', ['get_instance_context', 'get_instance_state', 'set_instance_state']],
  ['service', ['serve', 'start_service', 'replace_service', 'connect_service', 'write_service', 'inspect_services', 'stop_service']],
  ['schedule', ['create_schedule', 'inspect_schedules', 'pause_schedule', 'authorize_schedule', 'resume_schedule', 'update_schedule', 'next_schedule']],
  ['execution', ['list_executions', 'inspect_execution', 'start_execution', 'open_agent', 'present_work', 'send_message', 'subscribe_execution', 'unsubscribe_execution', 'read_call', 'send_call', 'cancel_call']],
  ['state', ['get_state', 'set_state']], ['context', ['get_context']], ['machine', ['get_machine']],
  ['secrets', ['list_secrets']], ['notification', ['notify']],
].flatMap(([group, names]) => (names as string[]).map(name => [name, {category: 'platform' as const, group: group as string}] as const)))
for (const name of ['update_ui', 'send_instance_input', 'ui_action', 'submit_user_input', 'submit_user_interaction'])
  retainedPlatform.set(name, {category: 'internal', group: 'ui'})

// Presentation of the declared callable surface, never a permission resolver.
// Canonical platform and component names expose their existing owner. Models
// are classified by their descriptor at the catalog, not inferred from names.
export function callablePresentation(target: Target): CallablePresentation {
  const parts = target.id.split('.')
  const retained = target.kind === 'tool' ? retainedPlatform.get(target.id) : undefined
  return {kind: target.kind, ...(retained ?? ('visibility' in target.definition && target.definition.visibility === 'contextual'
    ? {category: 'internal' as const, group: parts.slice(0, -1).join('.') || target.id}
    : parts[0] === 'machine' ? {category: 'platform' as const, group: parts.slice(1, -1).join('.')}
    : target.kind === 'step' ? {category: 'compositions' as const, group: 'Unpackaged'}
    : {category: 'components' as const, group: parts.slice(0, -1).join('.') || target.id}))}
}
