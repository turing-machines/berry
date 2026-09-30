import { hasKeys, isObject } from '../utils/object.ts'
import { parseYaml } from '../utils/yaml.ts'
import { codeBytes, moduleName } from './code.ts'
import { parse, type AnyNode } from 'acorn'
import { immutable, type Json } from '../machine/memory/value.ts'
import { validateDefinition, type ToolDefinition } from '../machine/control/tool-definition.ts'
import { validateSelection, type ModelSelection } from '../machine/models/catalog.ts'
import { readQuestions, type Questions } from '../machine/models/classification.ts'
import { readCompactionOptions, type CompactionOptions } from '../machine/context/compaction.ts'
import { validatePort, type PortDefinition } from '../machine/ports/port.ts'
import { parseTemplate } from '../utils/template.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import {UnavailableBinding} from '../machine/control/bindings.ts'

export type RoutineDefinition = Readonly<{
  definition: ToolDefinition
  model: ModelSelection
  tools: readonly string[]
  forward?: readonly string[]
  instructions: string
  questions?: Questions
  compaction?: CompactionOptions
  port?: PortDefinition
  conversation?: true
}>

export type Instructions = Readonly<{ definition: Readonly<Pick<ToolDefinition, 'name' | 'title' | 'description'>>; instructions: string; tools?: readonly string[] }>
export type CodeDefinition = Readonly<{
  definition: ToolDefinition
  language: 'javascript'
  code: string
  tools: readonly string[]
  forward?: readonly string[]
  port?: PortDefinition
  module?: string
  modules?: Readonly<Record<string, string>>
}>
export type CallableDefinition = RoutineDefinition | CodeDefinition
export type SourceDefinition = CallableDefinition | Instructions

export function isCallable(source: SourceDefinition): source is CallableDefinition {
  return 'model' in source || 'code' in source
}

export function readCode(value: Json): CodeDefinition {
  const raw = immutable(value) as CodeDefinition
  if (!isObject(raw)
    || Object.keys(raw).some(key => !['definition', 'language', 'code', 'tools', 'forward', 'port', 'module', 'modules'].includes(key))
    || raw.language !== 'javascript' || typeof raw.code !== 'string' || !raw.code.trim()
    || !Array.isArray(raw.tools) || raw.tools.some(id => typeof id !== 'string' || !id)
    || new Set(raw.tools).size !== raw.tools.length) throw new Error('Invalid JavaScript routine')
  validateDefinition(raw.definition)
  validateName(raw.definition.name)
  if (raw.port !== undefined) validatePort(raw.port)
  validateForward(raw)
  if (new TextEncoder().encode(raw.code).length > codeBytes) throw new Error('JavaScript source limit exceeded')
  if (/^\s*(?:`{3,}|~{3,})[^\r\n]*[\r\n]/.test(raw.code)) {
    throw new Error('JavaScript routine body is wrapped in a Markdown code fence. Remove the opening and closing fence lines; keep the YAML frontmatter and directly export default function(input, tools).')
  }
  const program = parse(raw.code, { ecmaVersion: 2023, sourceType: 'module' })
  if (!program.body.some(defaultExport)) throw new UnavailableBinding('JavaScript module must export a default function')
  moduleImports(raw.code)
  if (raw.module !== undefined || raw.modules !== undefined) {
    if (typeof raw.module !== 'string' || moduleName(raw.module) !== raw.module || !isObject(raw.modules)) throw new Error('Invalid packaged code modules')
    let bytes = new TextEncoder().encode(raw.code).length
    for (const [name, body] of Object.entries(raw.modules)) {
      if (moduleName(name) !== name || name === raw.module || typeof body !== 'string') throw new Error('Invalid packaged module')
      bytes += new TextEncoder().encode(body).length
      if (bytes > codeBytes) throw new Error('JavaScript source limit exceeded')
    }
    const visited = new Set<string>(), pending = [[raw.module, raw.code]]
    while (pending.length) {
      const [name, body] = pending.pop()!
      for (const specifier of moduleImports(body!)) {
        const target = moduleName(specifier, name)
        if (target === raw.module || visited.has(target)) continue
        if (!Object.hasOwn(raw.modules, target)) throw new Error('Module is not packaged: ' + target)
        visited.add(target)
        pending.push([target, raw.modules[target]!])
      }
    }
    if (visited.size !== Object.keys(raw.modules).length) throw new Error('Packaged code contains unreachable modules')
  }
  return raw
}

function defaultExport(node: AnyNode): boolean {
  return node.type === 'ExportDefaultDeclaration' || node.type === 'ExportNamedDeclaration'
    && node.specifiers.some(item => ('name' in item.exported ? item.exported.name : item.exported.value) === 'default')
}

// Static finite module graphs keep runtime independent of host resolution.
export function moduleImports(source: string): readonly string[] {
  const program = parse(source, {ecmaVersion: 2023, sourceType: 'module'})
  const imports: string[] = []
  for (const node of program.body) if ((node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration'
    || node.type === 'ExportNamedDeclaration') && node.source) {
    const name = String(node.source.value)
    if (!name.startsWith('.')) moduleName(name)
    imports.push(name)
  }
  const walk = (value: unknown, insideFunction = false): void => {
    if (!value || typeof value !== 'object') return
    const node = value as {type?: string; [key: string]: unknown}
    if (node.type === 'ImportExpression') throw new Error('Dynamic import is unavailable; declare a static packaged import')
    if (node.type === 'AwaitExpression' && !insideFunction) throw new Error('Top-level await is unavailable; await inside the default function')
    const nested = insideFunction || ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type ?? '')
    for (const child of Object.values(node)) if (Array.isArray(child)) child.forEach(item => walk(item, nested)); else if (child && typeof child === 'object') walk(child, nested)
  }
  walk(program)
  return imports
}

export function parseRoutine(source: string): RoutineDefinition {
  const definition = parseSource(source)
  if (!('model' in definition)) throw new Error('Routine requires a model')
  return definition
}

export function parseSource(source: string): SourceDefinition {
  const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source)
  if (!match) throw new Error('Routine requires YAML frontmatter followed by its body. Supply the complete Markdown source, including opening and closing --- lines; a code or instructions field from inspection is only the body, not a source file.')
  const raw = immutable(parseYaml(match[1]!, 'Invalid routine YAML')) as Record<string, Json>
  if (!isObject(raw)) throw new Error('Routine frontmatter must be an object')
  const fields = ['name', 'title', 'description', 'input', 'output', 'model', 'tools', 'forward', 'questions', 'compaction', 'port', 'conversation', 'language']
  const unsupported = Object.keys(raw).find(key => !fields.includes(key))
  if (unsupported !== undefined) throw new Error(`$.${unsupported}: unsupported routine field; expected one of: ${fields.join(', ')}. Model settings belong inside model, alongside select.`)
  if (Object.hasOwn(raw, 'language')) {
    const { language, tools = [], forward, port, ...definition } = raw
    return readCode({ definition, language: language!, tools, code: match[2]!, ...(forward === undefined ? {} : {forward}), ...(port === undefined ? {} : { port }) })
  }
  if (!Object.hasOwn(raw, 'model')) {
    const { tools, ...definition } = raw
    return readInstructions({ definition, instructions: match[2]!, ...(tools === undefined ? {} : { tools }) })
  }
  const { model, tools = [], forward, questions, compaction, port, conversation, ...definition } = raw
  return readRoutine({ definition, model: model ?? null, tools, instructions: match[2]!, ...(forward === undefined ? {} : {forward}),
    ...(questions === undefined ? {} : { questions }), ...(compaction === undefined ? {} : { compaction }),
    ...(port === undefined ? {} : { port }), ...(conversation === undefined ? {} : { conversation }) })
}

export function readInstructions(value: Json): Instructions {
  const data = immutable(value) as Instructions
  if (!isObject(data)
    || !hasKeys(data, ['definition', 'instructions', ...(data.tools === undefined ? [] : ['tools'])])
    || !data.definition || !hasKeys(data.definition, ['description', 'name', ...(data.definition.title === undefined ? [] : ['title'])])
    || typeof data.instructions !== 'string' || !data.instructions.trim()) throw new Error('Invalid reusable instructions')
  validateDefinition(data.definition)
  validateName(data.definition.name)
  parseTemplate(data.instructions, 'env', bundleLimits.bytes)
  if (data.tools !== undefined && (!Array.isArray(data.tools) || data.tools.some(name => typeof name !== 'string' || !name)
    || new Set(data.tools).size !== data.tools.length)) throw new Error('Instruction tools must be distinct binding IDs')
  return data
}

export function readRoutine(value: Json): RoutineDefinition {
  const raw = immutable(value) as RoutineDefinition
  if (!isObject(raw)
    || Object.keys(raw).some(key => !['definition', 'model', 'tools', 'forward', 'instructions', 'questions', 'compaction', 'port', 'conversation'].includes(key))) {
    throw new Error('Unsupported routine field')
  }
  const { definition, model, tools, forward, instructions, questions, compaction, port, conversation } = raw
  validateDefinition(definition as ToolDefinition)
  validateName((definition as ToolDefinition).name)
  validateSelection(model as ModelSelection)
  if (!Array.isArray(tools) || tools.some(t => typeof t !== 'string' || !t) || new Set(tools).size !== tools.length) {
    throw new Error('Routine tools must be distinct configured binding IDs')
  }
  if (typeof instructions !== 'string' || !instructions.trim()) throw new Error('Routine instructions are empty')
  parseTemplate(instructions, 'env', bundleLimits.bytes)
  const parsed = questions === undefined ? undefined : readQuestions(questions)
  const window = compaction === undefined ? undefined : readCompactionOptions(compaction)
  if (window && parsed) throw new Error('Generation compaction options cannot be used for classification')
  if (port !== undefined) {
    validatePort(port as PortDefinition)
    if (parsed) throw new Error('Native routine ports require generation')
  }
  validateForward(raw)
  if (conversation !== undefined && (conversation !== true || parsed || !(port as PortDefinition | undefined)?.input
    || !(port as PortDefinition | undefined)?.output)) throw new Error('Conversation requires generation and both input and output ports')
  const operation = (model as ModelSelection).select?.operation
  if (parsed && operation === 'generation') throw new Error('questions declare classification and cannot be combined with model.select.operation: generation. For generated structured data, remove questions and declare output; for classification, select operation: classification.')
  if (parsed ? tools.length > 0 || (definition as ToolDefinition).output?.type !== 'object'
    : operation === 'classification') throw new Error('Classification routines require questions, object output, and no tools')
  return immutable({ definition: definition as ToolDefinition, model: model as ModelSelection, tools: tools as string[], instructions, ...(forward === undefined ? {} : {forward}),
    ...(parsed === undefined ? {} : { questions: parsed }), ...(window === undefined ? {} : { compaction: window }),
    ...(port === undefined ? {} : { port: port as PortDefinition }), ...(conversation === undefined ? {} : { conversation: true }) })
}

function validateName(name: string): void {
  if (name.startsWith('env.')) throw new Error('Native source names cannot use the reserved env. namespace')
}

// Forwarding is an explicit port connection, independent of UI or result schemas.
function validateForward(source: {forward?: readonly string[]; tools: readonly string[]; port?: PortDefinition}): void {
  if (source.forward === undefined) return
  if (!Array.isArray(source.forward) || new Set(source.forward).size !== source.forward.length
    || source.forward.some(name => typeof name !== 'string' || !source.tools.includes(name))
    || !source.port?.output) throw new Error('forward requires an output port and distinct names declared in tools')
}
