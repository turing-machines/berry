import {validateTools, validateNext, toolNames, type ToolLink, type Next} from './links.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { parseYaml } from '../utils/yaml.ts'
import { codeBytes, moduleName } from './code.ts'
import { parse, type AnyNode } from 'acorn'
import { immutable, type Json } from '../machine/memory/value.ts'
import { validateDefinition, type ToolDefinition } from '../machine/control/tool-definition.ts'
import { validateSelection, type ModelSelection } from '../machine/models/catalog.ts'
import { readQuestions } from '../machine/models/classification.ts'
import { readCompactionOptions } from '../machine/context/compaction.ts'
import { validatePort, type PortDefinition } from '../machine/ports/port.ts'
import { parseTemplate } from '../utils/template.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import {UnavailableBinding} from '../machine/control/bindings.ts'
import { isRoutine, type RoutineDefinition, type ModelRoutineDefinition, type CodeRoutineDefinition, type Instructions, type SourceDefinition } from './definition.ts'

export function readCodeRoutine(value: Json): CodeRoutineDefinition {
  const raw = immutable(value) as CodeRoutineDefinition
  if (!isObject(raw)
    || Object.keys(raw).some(key => !['definition', 'language', 'code', 'tools', 'forward', 'port', 'module', 'modules', 'next'].includes(key))
    || raw.language !== 'javascript' || typeof raw.code !== 'string' || !raw.code.trim()) throw new Error('Invalid JavaScript routine')
  validateTools(raw.tools)
  if (raw.next !== undefined) validateNext(raw.next)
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
  if (!isRoutine(definition)) throw new Error('Routine requires a model or code implementation; reusable instructions are not callable')
  return definition
}

export function parseSource(source: string): SourceDefinition {
  const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source)
  if (!match) throw new Error('Native source requires YAML frontmatter followed by its body. Supply the complete Markdown source, including opening and closing --- lines; a code or instructions field from inspection is only the body, not a source file.')
  const raw = immutable(parseYaml(match[1]!, 'Invalid native source YAML')) as Record<string, Json>
  if (!isObject(raw)) throw new Error('Native source frontmatter must be an object')
  const fields = ['name', 'title', 'description', 'input', 'output', 'model', 'tools', 'forward', 'questions', 'compaction', 'port', 'conversation', 'language', 'next']
  const unsupported = Object.keys(raw).find(key => !fields.includes(key))
  if (unsupported !== undefined) throw new Error(`$.${unsupported}: unsupported native source field; expected one of: ${fields.join(', ')}. Model settings belong inside model, alongside select.`)
  if (Object.hasOwn(raw, 'language')) {
    const { language, tools = [], next, forward, port, ...definition } = raw
    return readCodeRoutine({ definition, language: language!, tools, code: match[2]!, ...(next === undefined ? {} : {next}), ...(forward === undefined ? {} : {forward}), ...(port === undefined ? {} : { port }) })
  }
  if (!Object.hasOwn(raw, 'model')) {
    const { tools, ...definition } = raw
    return readInstructions({ definition, instructions: match[2]!, ...(tools === undefined ? {} : { tools }) })
  }
  const { model, tools = [], next, forward, questions, compaction, port, conversation, ...definition } = raw
  return readModelRoutine({ definition, model: model ?? null, tools, instructions: match[2]!, ...(next === undefined ? {} : {next}), ...(forward === undefined ? {} : {forward}),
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
  if (data.tools !== undefined) validateTools(data.tools)
  return data
}

export function readModelRoutine(value: Json): ModelRoutineDefinition {
  const raw = immutable(value) as ModelRoutineDefinition
  if (!isObject(raw)
    || Object.keys(raw).some(key => !['definition', 'model', 'tools', 'forward', 'instructions', 'questions', 'compaction', 'port', 'conversation', 'next'].includes(key))) {
    throw new Error('Unsupported routine field')
  }
  const { definition, model, tools, next, forward, instructions, questions, compaction, port, conversation } = raw
  validateDefinition(definition as ToolDefinition)
  validateName((definition as ToolDefinition).name)
  validateSelection(model as ModelSelection)
  validateTools(tools)
  if (next !== undefined) validateNext(next)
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
  if (parsed ? tools.length > 0 || ((definition as ToolDefinition).output?.type !== undefined && (definition as ToolDefinition).output?.type !== 'object')
    : operation === 'classification') throw new Error('Classification routines require questions and no tools; an explicit output type must be object')
  return immutable({ definition: definition as ToolDefinition, model: model as ModelSelection, tools: tools as ToolLink[], instructions, ...(next === undefined ? {} : {next: next as Next}), ...(forward === undefined ? {} : {forward}),
    ...(parsed === undefined ? {} : { questions: parsed }), ...(window === undefined ? {} : { compaction: window }),
    ...(port === undefined ? {} : { port: port as PortDefinition }), ...(conversation === undefined ? {} : { conversation: true }) })
}

function validateName(name: string): void {
  if (name.startsWith('env.')) throw new Error('Native source names cannot use the reserved env. namespace')
}

// Forwarding is an explicit port connection, independent of UI or result schemas.
function validateForward(source: {forward?: readonly string[]; tools: readonly ToolLink[]; port?: PortDefinition}): void {
  if (source.forward === undefined) return
  if (!Array.isArray(source.forward) || new Set(source.forward).size !== source.forward.length
    || source.forward.some(name => typeof name !== 'string' || !toolNames(source).includes(name))
    || !source.port?.output) throw new Error('forward requires an output port and distinct names declared in tools')
}
