import {hasKeys, isObject} from '../utils/object.ts'

export type AgentWelcome = Readonly<{text?: string; suggestions?: readonly string[]}>

// Presentation metadata only: suggestions populate a draft and never run work.
export function isAgentWelcome(value: unknown): value is AgentWelcome {
  return isObject(value) && hasKeys(value, [], ['text', 'suggestions'])
    && (value.text === undefined || typeof value.text === 'string' && value.text.length <= 4096)
    && (value.suggestions === undefined || Array.isArray(value.suggestions) && value.suggestions.length <= 8
      && value.suggestions.every(text => typeof text === 'string' && !!text.trim() && text.length <= 512)
      && new Set(value.suggestions).size === value.suggestions.length)
}

