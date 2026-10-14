import {hasKeys, isObject} from '../../utils/object.ts'

export type ConversationSetting = Readonly<{id: string; name: string; description?: string}> & (
  Readonly<{type: 'boolean'; value: boolean}> |
  Readonly<{type: 'select'; value: string; choices: readonly Readonly<{value: string; name: string; group?: string; description?: string}>[]}> )
export type ConversationSettings = Readonly<{type: 'conversation.settings'; revision: string | null;
  options: readonly ConversationSetting[]; attachments: readonly ('image' | 'audio' | 'file' | 'text-file' | 'link')[]; notice?: string;
  recovery?: 'agent-settings' | 'new-conversation' | 'restart-session' | 'reconnect-session' | 'blocked-session'}>
export type ConversationConfigure = Readonly<{type: 'conversation.configure'; revision: string; id: string; value: string | boolean}>
export type ConversationRestart = Readonly<{type: 'conversation.restart' | 'conversation.reconnect'}>
export function readConversationRestart(value: unknown): ConversationRestart | undefined {
  return isObject(value) && hasKeys(value, ['type']) && ['conversation.restart', 'conversation.reconnect'].includes(String(value.type)) ? value as ConversationRestart : undefined
}

const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= limit

// Recorded presentation and ordinary input conventions. Neither is an authority
// grant: the owning composition revalidates a choice against its live resource.
export function readConversationSettings(value: unknown): ConversationSettings | undefined {
  if (!isObject(value) || !hasKeys(value, ['type', 'revision', 'options', 'attachments'], ['notice', 'recovery']) || value.type !== 'conversation.settings'
    || value.recovery !== undefined && (typeof value.recovery !== 'string' || !['agent-settings', 'new-conversation', 'restart-session', 'reconnect-session', 'blocked-session'].includes(value.recovery))
    || value.notice !== undefined && !text(value.notice, 1024)
    || value.revision !== null && !text(value.revision, 128) || !Array.isArray(value.options) || value.options.length > 32
    || !Array.isArray(value.attachments) || value.attachments.length > 5
    || value.attachments.some(item => !['image', 'audio', 'file', 'text-file', 'link'].includes(item))
    || new Set(value.attachments).size !== value.attachments.length) return undefined
  const ids = new Set<string>()
  for (const option of value.options) {
    if (!isObject(option) || !hasKeys(option, ['id', 'name', 'type', 'value'], ['description', 'choices'])
      || !text(option.id, 256) || ids.has(option.id) || !text(option.name, 256)
      || option.description !== undefined && !text(option.description, 1024)) return undefined
    ids.add(option.id)
    if (option.type === 'boolean') {if (typeof option.value !== 'boolean' || option.choices !== undefined) return undefined}
    else if (option.type === 'select') {
      if (!text(option.value, 256) || !Array.isArray(option.choices) || option.choices.length > 128) return undefined
      const choices = new Set<string>()
      for (const choice of option.choices) {
        if (!isObject(choice) || !hasKeys(choice, ['value', 'name'], ['group', 'description']) || !text(choice.value, 256) || choices.has(choice.value)
          || !text(choice.name, 256) || choice.group !== undefined && !text(choice.group, 256)
          || choice.description !== undefined && !text(choice.description, 1024)) return undefined
        choices.add(choice.value)
      }
    } else return undefined
  }
  return value as ConversationSettings
}

export function readConversationConfigure(value: unknown): ConversationConfigure | undefined {
  return isObject(value) && hasKeys(value, ['type', 'revision', 'id', 'value']) && value.type === 'conversation.configure'
    && text(value.revision, 128) && text(value.id, 256) && (typeof value.value === 'boolean' || text(value.value, 256))
    ? value as ConversationConfigure : undefined
}
