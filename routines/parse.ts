import { parseDocument } from 'yaml'
import { parse } from 'acorn'
import { immutable, type Json } from '../machine/memory/value.ts'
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

export type Instructions = Readonly<{ definition: Readonly<{ name: string; description: string }>; instructions: string }>
export type CodeDefinition = Readonly<{
  definition: ToolDefinition
  language: 'javascript'
  code: string
  tools: readonly string[]
  port?: PortDefinition
}>
export type CallableDefinition = RoutineDefinition | CodeDefinition
export type SourceDefinition = CallableDefinition | Instructions

export function isCallable(source: SourceDefinition): source is CallableDefinition {
  return 'model' in source || 'code' in source
}

export function readCode(value: Json): CodeDefinition {
  const raw = immutable(value) as CodeDefinition
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).some(key => !['definition', 'language', 'code', 'tools', 'port'].includes(key))
    || raw.language !== 'javascript' || typeof raw.code !== 'string' || !raw.code.trim()
    || !Array.isArray(raw.tools) || raw.tools.some(id => typeof id !== 'string' || !id)
    || new Set(raw.tools).size !== raw.tools.length) throw new Error('Invalid JavaScript routine')
  validateDefinition(raw.definition)
  if (raw.port !== undefined) validatePort(raw.port)
  if (new TextEncoder().encode(raw.code).length > 1024 * 1024) throw new Error('JavaScript source limit exceeded')
  const program = parse(raw.code, { ecmaVersion: 2023, sourceType: 'module' })
  if (program.body.some(node => node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration'
    || node.type === 'ExportNamedDeclaration' && node.source)) throw new Error('JavaScript modules use routine imports, not host imports')
  if (!program.body.some(node => node.type === 'ExportNamedDeclaration' && node.declaration?.type === 'FunctionDeclaration'
    && node.declaration.id?.name === 'step' && !node.declaration.async && !node.declaration.generator)) {
    throw new Error('JavaScript module must export a synchronous function step(input)')
  }
  return raw
}

export function parseRoutine(source: string): RoutineDefinition {
  const definition = parseSource(source)
  if (!('model' in definition)) throw new Error('Routine requires a model')
  return definition
}

export function parseSource(source: string): SourceDefinition {
  const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source)
  if (!match) throw new Error('Routine requires YAML frontmatter followed by instructions')
  const document = parseDocument(match[1]!, { version: '1.2', uniqueKeys: true, stringKeys: true, merge: false })
  if (document.errors.length || document.warnings.length) throw new Error('Invalid routine YAML')
  const raw = immutable(document.toJS({ maxAliasCount: 0 })) as Record<string, Json>
  if (!raw || Array.isArray(raw) || typeof raw !== 'object'
    || Object.keys(raw).some(k => !['name', 'description', 'input', 'output', 'model', 'tools', 'questions', 'context', 'port', 'conversation', 'language'].includes(k))) {
    throw new Error('Unsupported routine field')
  }
  if (Object.hasOwn(raw, 'language')) {
    const { language, tools = [], port, ...definition } = raw
    return readCode({ definition, language: language!, tools, code: match[2]!, ...(port === undefined ? {} : { port }) })
  }
  if (!Object.hasOwn(raw, 'model')) return readInstructions({
    definition: raw, instructions: match[2]!,
  })
  const { model, tools = [], questions, context, port, conversation, ...definition } = raw
  return readRoutine({ definition, model: model ?? null, tools, instructions: match[2]!,
    ...(questions === undefined ? {} : { questions }), ...(context === undefined ? {} : { context }),
    ...(port === undefined ? {} : { port }), ...(conversation === undefined ? {} : { conversation }) })
}

export function readInstructions(value: Json): Instructions {
  const data = immutable(value) as Instructions
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).sort().join() !== 'definition,instructions'
    || !data.definition || Object.keys(data.definition).sort().join() !== 'description,name'
    || typeof data.instructions !== 'string' || !data.instructions.trim()) throw new Error('Invalid reusable instructions')
  validateDefinition(data.definition)
  return data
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
