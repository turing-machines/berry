import {utf8Length} from '../utils/utf8.ts'
import {frontmatter} from '../utils/markdown.ts'
import {validateTools, validatePermissions, validateNext, toolNames, connection, connectionPresentation, type ToolLink, type Next} from './links.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import {readFrontmatter, type SourceReference} from './references.ts'
import { codeBytes, moduleName } from '../machine/code.ts'
import { parse, type AnyNode } from 'acorn'
import { immutable, type Json } from '../machine/memory/value.ts'
import { validateDefinition, type ToolDefinition } from '../machine/control/tool-definition.ts'
import { validateSelection, type ModelSelection } from '../machine/models/catalog.ts'
import { readCompactionOptions } from '../machine/context/compaction.ts'
import { validatePort, type PortDefinition } from '../machine/ports/port.ts'
import { InstructionTemplate } from './template.ts'
import {UnavailableBinding} from '../machine/control/bindings.ts'
import { sourceFields, isRoutine, type RoutineDefinition, type ModelRoutineDefinition, type CodeRoutineDefinition, type Instructions, type SourceDefinition } from './definition.ts'

export function readCodeRoutine(value: Json): CodeRoutineDefinition {
  const raw = immutable(value) as CodeRoutineDefinition
  if (!isObject(raw)
    || Object.keys(raw).some(key => !['definition', 'language', 'code', 'tools', 'permissions', 'port', 'conversation', 'module', 'modules', 'next', 'catalog'].includes(key))
    || raw.language !== 'javascript' || typeof raw.code !== 'string' || !raw.code.trim()) throw new Error('Invalid JavaScript routine')
  validateTools(raw.tools)
  validatePermissions(raw.permissions)
  if(raw.catalog!==undefined && raw.catalog!==true)throw new Error('Code catalog must be explicitly enabled with true')
  if (raw.next !== undefined) validateNext(raw.next)
  validateDefinition(raw.definition)
  validateName(raw.definition.name)
  if (raw.port !== undefined) validatePort(raw.port)
  if (raw.conversation !== undefined && (raw.conversation !== true || !raw.port?.input || !raw.port.output))
    throw new Error('Conversation requires both input and output ports')
  validateConnections(raw)
  if (utf8Length(raw.code) > codeBytes) throw new Error('JavaScript source limit exceeded')
  if (/^\s*(?:`{3,}|~{3,})[^\r\n]*[\r\n]/.test(raw.code)) {
    throw new Error('JavaScript routine body is wrapped in a Markdown code fence. Remove the opening and closing fence lines; keep the YAML frontmatter and directly export default function(input, tools).')
  }
  const program = module(raw.code)
  if (!program.body.some(defaultExport)) throw new UnavailableBinding('JavaScript module must export a default function')
  moduleImports(raw.code)
  if (raw.module !== undefined || raw.modules !== undefined) {
    if (typeof raw.module !== 'string' || moduleName(raw.module) !== raw.module || !isObject(raw.modules)) throw new Error('Invalid packaged code modules')
    let bytes = utf8Length(raw.code)
    for (const [name, body] of Object.entries(raw.modules)) {
      if (moduleName(name) !== name || name === raw.module || typeof body !== 'string') throw new Error('Invalid packaged module')
      bytes += utf8Length(body)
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

// The parser reports only a position. Show the line it refused: the usual cause
// is prose or Markdown in a body that must contain JavaScript alone.
function module(source: string) {
  try { return parse(source, {ecmaVersion: 2023, sourceType: 'module'}) }
  catch (error) {
    const place = (error as {loc?: {line: number; column: number}}).loc
    if (!(error instanceof SyntaxError) || !place) throw error
    const line = (source.split(/\r?\n/)[place.line - 1] ?? '').trim().slice(0, 160)
    throw new Error(`JavaScript routine body is not a valid ECMAScript 2023 module: ${error.message.replace(/ \(\d+:\d+\)$/, '')} at body line ${place.line}, column ${place.column + 1}: ${JSON.stringify(line)}. The body after the frontmatter contains JavaScript only; write explanations as comments or in description.`)
  }
}

// Static finite module graphs keep runtime independent of host resolution.
export function moduleImports(source: string): readonly string[] {
  const program = module(source)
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

export function parseSource(source: string, references?: SourceReference[]): SourceDefinition {
  const match = frontmatter(source)
  if (!match) throw new Error('Native source requires YAML frontmatter followed by its body. Supply the complete Markdown source, including opening and closing --- lines; a code or instructions field from inspection is only the body, not a source file.')
  const header = readFrontmatter(match.yaml)
  if (header.references.length && !references) throw new Error('Source contains !ref values; compile the complete source closure before binding')
  references?.push(...header.references)
  const raw = header.value as Record<string, Json>
  if (!isObject(raw)) throw new Error('Native source frontmatter must be an object')
  const kind = Object.hasOwn(raw, 'language') ? 'code' : Object.hasOwn(raw, 'model') ? 'model' : 'instructions'
  const fields = sourceFields[kind]
  const unsupported = Object.keys(raw).find(key => !fields.includes(key))
  // The kind is inferred from the frontmatter; a misplaced field is often a missing model or language.
  if (unsupported !== undefined) throw new Error(`$.${unsupported}: unsupported native source field; expected one of: ${fields.join(', ')}. ${kind === 'instructions'
    ? 'This source declares neither model nor language, so it is non-callable instructions. A callable routine declares model with select, or language: javascript.'
    : kind === 'model' ? 'Model settings belong inside model, alongside select.' : 'This source declares language, so it is a code routine.'}`)
  if (Object.hasOwn(raw, 'language')) {
    const { language, tools = [], permissions, next, port, conversation, catalog, ...definition } = raw
    return readCodeRoutine({ definition, language: language!, tools, code: match.body, ...(next === undefined ? {} : {next}),
      ...(permissions === undefined ? {} : {permissions}),
      ...(port === undefined ? {} : { port }), ...(conversation === undefined ? {} : {conversation}), ...(catalog===undefined ? {} : {catalog}) })
  }
  if (!Object.hasOwn(raw, 'model')) {
    const { tools, ...definition } = raw
    return readInstructions({ definition, instructions: match.body, ...(tools === undefined ? {} : { tools }) })
  }
  const { model, tools = [], permissions, next, compaction, port, conversation, configure, route, ...definition } = raw
  return readModelRoutine({ definition, model: model ?? null, tools, instructions: match.body, ...(next === undefined ? {} : {next}),
    ...(permissions === undefined ? {} : {permissions}),
    ...(compaction === undefined ? {} : { compaction }), ...(configure === undefined ? {} : {configure}), ...(route === undefined ? {} : {route}),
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
  new InstructionTemplate(data.instructions)
  if (data.tools !== undefined) validateTools(data.tools)
  return data
}

export function readModelRoutine(value: Json): ModelRoutineDefinition {
  const raw = immutable(value) as ModelRoutineDefinition
  if (!isObject(raw)
    || Object.keys(raw).some(key => !['definition', 'model', 'tools', 'permissions', 'instructions', 'compaction', 'port', 'conversation', 'next', 'configure', 'route'].includes(key))) {
    throw new Error('Unsupported routine field')
  }
  const { definition, model, tools, next, instructions, compaction, port, conversation, configure, route } = raw
  validateDefinition(definition as ToolDefinition)
  validateName((definition as ToolDefinition).name)
  try { validateSelection(model as ModelSelection) }
  catch (error) {
    const hint = isObject(model) && Object.hasOwn(model, 'settings')
      ? ' For example: model: {select: {operation: generation}, max_output_tokens: 4096}.'
      : isObject(model?.select) && Object.hasOwn(model.select, 'structured_output')
        ? ' Declare the routine output schema at top level; it already requires structured-output capability.'
        : isObject(model?.select) && Object.hasOwn(model.select, 'tools')
          ? ' Declare routine tools at top level; their presence already requires model tool support.' : ''
    if (!hint || !(error instanceof Error)) throw error
    throw new Error(error.message + hint, {cause: error})
  }
  validateTools(tools)
  validatePermissions(raw.permissions)
  if (next !== undefined) validateNext(next)
  if (typeof instructions !== 'string' || !instructions.trim()) throw new Error('Routine instructions are empty')
  new InstructionTemplate(instructions)
  const classification = model.select?.operation === 'classification'
  if (configure !== undefined && (!isObject(configure) || !hasKeys(configure, ['routine', 'fields'])
    || typeof configure.routine !== 'string' || !configure.routine.trim() || !Array.isArray(configure.fields) || !configure.fields.length
    || configure.fields.some(field => typeof field !== 'string' || !field.trim())
    || new Set(configure.fields).size !== configure.fields.length || classification)) throw new Error('Generation configure requires a routine and distinct enabled fields')
  const window = compaction === undefined ? undefined : readCompactionOptions(compaction)
  if (window && classification) throw new Error('Generation compaction options cannot be used for classification')
  if (port !== undefined) {
    validatePort(port as PortDefinition)
    // A classifier never waits for input, but its output port makes it a
    // position compatible with the generators of its chain, so that a chain
    // continued from the classifier can still transfer to a publishing position.
    if (classification && (port as PortDefinition).input) throw new Error('A classification routine cannot declare an input port; declare input: false and an output port when the chain needs one')
  }
  validateConnections(raw)
  if (conversation !== undefined && (conversation !== true || classification || !(port as PortDefinition | undefined)?.input
    || !(port as PortDefinition | undefined)?.output)) throw new Error('Conversation requires generation and both input and output ports')
  if (route !== undefined && (conversation !== true || !isObject(route) || !hasKeys(route, ['routine', 'thread'])
    || typeof route.routine !== 'string' || !route.routine.trim() || typeof route.thread !== 'string'
    || !toolNames(raw).includes(route.thread) || connection(raw, route.thread).async !== true))
    throw new Error('A conversation route names its router routine and the asynchronous Tool connection that delivers to a thread')
  if (classification && (tools.length > 0 || definition.output === undefined)) throw new Error('Classification routines require an output schema and no model-directed tools')
  return immutable({ definition: definition as ToolDefinition, model: model as ModelSelection, tools: tools as ToolLink[], instructions, ...(next === undefined ? {} : {next: next as Next}),
    ...(raw.permissions === undefined ? {} : {permissions: raw.permissions}),
    ...(window === undefined ? {} : { compaction: window }), ...(configure === undefined ? {} : {configure}), ...(route === undefined ? {} : {route}),
    ...(port === undefined ? {} : { port: port as PortDefinition }), ...(conversation === undefined ? {} : { conversation: true }) })
}

function validateName(name: string): void {
  if (name.startsWith('env.')) throw new Error('Native source names cannot use the reserved env. namespace')
}

// Output is a property of a call connection, not another target-name list.
function validateConnections(source: {tools: readonly ToolLink[]; port?: PortDefinition; next?: Next}): void {
  if (!source.port?.output && (toolNames(source).some(name => connection(source, name).output || connectionPresentation(source,name)) || typeof source.next === 'object' && source.next.output)) throw new Error('An output connection requires the caller output port')
}
