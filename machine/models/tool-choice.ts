import type {ToolDefinition} from '../control/tool-definition.ts'
import {isObject} from '../../utils/object.ts'

// Selection constrains the next response without changing the tool definitions.
// This profile permits a text answer; it does not force a tool call.
export type ToolChoice = 'auto' | 'none' | Readonly<{type: 'allowed_tools'; tools: readonly string[]}>
export type ToolChoiceMode = 'auto' | 'none' | 'allowed_tools'

// Missing metadata establishes only the existing all/none profile. A proper
// subset requires an explicitly declared, tested connection capability.
export function supportsToolChoice(modes: readonly ToolChoiceMode[] | undefined, mode: ToolChoiceMode): boolean {
  return (modes ?? ['auto', 'none']).includes(mode)
}

export function readToolChoice(value: ToolChoice | undefined, tools: readonly ToolDefinition[]): ToolChoice {
  if (value === undefined || value === 'auto') return 'auto'
  if (value === 'none') return 'none'
  if (!isObject(value) || value.type !== 'allowed_tools' || Object.keys(value).some(key => !['type', 'tools'].includes(key))
    || !Array.isArray(value.tools) || value.tools.some(name => typeof name !== 'string' || !tools.some(tool => tool.name === name))
    || new Set(value.tools).size !== value.tools.length) throw new Error('Tool choice must name distinct declared tools')
  // Canonical order comes from the unchanged declarations, not the policy.
  const names = tools.filter(tool => value.tools.includes(tool.name)).map(tool => tool.name)
  if (names.length === tools.length) return 'auto'
  return names.length ? Object.freeze({type: 'allowed_tools', tools: Object.freeze(names)}) : 'none'
}

export function allowsTool(choice: ToolChoice | undefined, name: string): boolean {
  return choice === undefined || choice === 'auto' || choice !== 'none' && choice.tools.includes(name)
}
