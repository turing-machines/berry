import type { StepHandler } from './control/step.ts'
import type {ToolDefinition} from './control/tool-definition.ts'

export const codeBytes = 1024 * 1024

export type CodeOptions = Readonly<{
  tools?: readonly string[]
  catalog?: readonly (ToolDefinition & Readonly<{binding?: string; operation?: string}>)[]
  continuation?: boolean
  port?: Readonly<{input: boolean; output: boolean}>
  module?: string
  modules?: Readonly<Record<string, string>>
}>

// Module identifiers name captured build content, never host paths or URLs.
export function moduleName(specifier: string, from = ''): string {
  if (!specifier || /[:\\?#\u0000]/.test(specifier) || specifier.startsWith('/')) throw new Error('Invalid packaged module specifier: ' + specifier)
  const parts = specifier.startsWith('.') ? from.split('/').slice(0, -1) : []
  for (const part of specifier.split('/')) {
    if (part === '.' || part === '') continue
    if (part === '..') {
      if (!parts.length) throw new Error('Module escapes packaged sources: ' + specifier)
      parts.pop()
    } else parts.push(part)
  }
  if (!parts.length) throw new Error('Invalid packaged module specifier: ' + specifier)
  return parts.join('/')
}

// Code composition requires a host-supplied compiler; Control only sees its
// StepHandler. Compilation cannot perform IO or run authored code.
export type CodeRuntime = Readonly<{ version: string; compile: (source: string, options?: CodeOptions) => StepHandler }>
