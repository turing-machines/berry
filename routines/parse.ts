import { parseDocument } from 'yaml'
import { immutable, type Json } from '../machine/history/value.ts'
import { validateDefinition, type ToolDefinition } from '../machine/control/tool-definition.ts'
import { validateSelection, type ModelSelection } from '../machine/models/catalog.ts'
import { readQuestions, type Questions } from '../machine/models/classification.ts'
import { readContextOptions, type ContextOptions } from './context.ts'
import { validatePort, type PortDefinition } from '../machine/ports/port.ts'

export type RoutineDefinition = Readonly<{
  definition: ToolDefinition
  model: ModelSelection
  tools: readonly string[]
  instructions: string
  questions?: Questions
  context?: ContextOptions
  port?: PortDefinition
  conversation?: true
}>

export function parseRoutine(source: string): RoutineDefinition {
  const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source)
  if (!match) throw new Error('Routine requires YAML frontmatter followed by instructions')
  const document = parseDocument(match[1]!, { version: '1.2', uniqueKeys: true, stringKeys: true, merge: false })
  if (document.errors.length || document.warnings.length) throw new Error('Invalid routine YAML')
  const raw = immutable(document.toJS({ maxAliasCount: 0 })) as Record<string, Json>
  if (!raw || Array.isArray(raw) || typeof raw !== 'object'
    || Object.keys(raw).some(k => !['name', 'description', 'input', 'output', 'model', 'tools', 'questions', 'context', 'port', 'conversation'].includes(k))) {
    throw new Error('Unsupported routine field')
  }
  const { model, tools = [], questions, context, port, conversation, ...definition } = raw
  return readRoutine({ definition, model: model ?? null, tools, instructions: match[2]!,
    ...(questions === undefined ? {} : { questions }), ...(context === undefined ? {} : { context }),
    ...(port === undefined ? {} : { port }), ...(conversation === undefined ? {} : { conversation }) })
}

export function readRoutine(value: Json): RoutineDefinition {
  const raw = immutable(value) as RoutineDefinition
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).some(key => !['definition', 'model', 'tools', 'instructions', 'questions', 'context', 'port', 'conversation'].includes(key))) {
    throw new Error('Unsupported routine field')
  }
  const { definition, model, tools, instructions, questions, context, port, conversation } = raw
  validateDefinition(definition as ToolDefinition)
  validateSelection(model as ModelSelection)
  if (!Array.isArray(tools) || tools.some(t => typeof t !== 'string' || !t) || new Set(tools).size !== tools.length) {
    throw new Error('Routine tools must be distinct configured binding IDs')
  }
  if (typeof instructions !== 'string' || !instructions.trim()) throw new Error('Routine instructions are empty')
  const parsed = questions === undefined ? undefined : readQuestions(questions)
  const window = context === undefined ? undefined : readContextOptions(context)
  if (window && parsed) throw new Error('Generation context options cannot be used for classification')
  if (port !== undefined) {
    validatePort(port as PortDefinition)
    if (parsed) throw new Error('Native routine ports require generation')
  }
  if (conversation !== undefined && (conversation !== true || parsed || !(port as PortDefinition | undefined)?.input
    || !(port as PortDefinition | undefined)?.output)) throw new Error('Conversation requires generation and both input and output ports')
  const operation = (model as ModelSelection).select?.operation
  if (parsed ? tools.length > 0 || (definition as ToolDefinition).output?.type !== 'object' || operation === 'generation'
    : operation === 'classification') throw new Error('Classification routines require questions, object output, and no tools')
  return immutable({ definition: definition as ToolDefinition, model: model as ModelSelection, tools: tools as string[], instructions,
    ...(parsed === undefined ? {} : { questions: parsed }), ...(window === undefined ? {} : { context: window }),
    ...(port === undefined ? {} : { port: port as PortDefinition }), ...(conversation === undefined ? {} : { conversation: true }) })
}
