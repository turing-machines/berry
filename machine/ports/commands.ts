import {hasKeys, isObject} from '../../utils/object.ts'

export type ConversationCommand = Readonly<{name: string; description: string; hint?: string}>

// Suggestions for ordinary conversation text, not executable actions or grants.
export function readConversationCommands(value: unknown): readonly ConversationCommand[] | undefined {
  if (!isObject(value) || !hasKeys(value, ['type', 'commands']) || value.type !== 'conversation.commands'
    || !Array.isArray(value.commands) || value.commands.length > 64) return undefined
  const names = new Set<string>()
  for (const command of value.commands) {
    if (!isObject(command) || !hasKeys(command, ['name', 'description'], ['hint'])
      || typeof command.name !== 'string' || !/^[^\s/\u0000-\u001f\u007f]{1,128}$/u.test(command.name) || names.has(command.name)
      || typeof command.description !== 'string' || command.description.length > 512
      || command.hint !== undefined && (typeof command.hint !== 'string' || command.hint.length > 200)) return undefined
    names.add(command.name)
  }
  return value.commands as readonly ConversationCommand[]
}
