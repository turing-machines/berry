import {readFile} from 'node:fs/promises'
import {basename} from 'node:path'
import {parse as parseYaml} from 'yaml'
import {isModelSlotName} from '../../runtime/control/call/telemetry.ts'
import type {Schema} from '../../runtime/linking/contract.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {createClassificationExecutor} from '../../runtime/routines/classification.ts'
import {createGenerationExecutor} from '../../runtime/routines/generation.ts'
import type {RoutineSpec} from '../../runtime/routines/spec.ts'
import {isObject} from '../../utils/object.ts'
import {confinePath, type Executor, type Operation, type Runner} from './contract.ts'

export type MarkdownRoutine = RoutineSpec & Readonly<{
  name: string
  description: string
  tools: readonly string[]
  deferredTools: readonly string[]
  modelSlot?: string
  provider?: string
  model?: string
  inputSchema: Schema
}>

function parseToolList(raw: unknown, field: string): readonly string[] {
  if (!Array.isArray(raw)) return []
  return Object.freeze(raw.map(item => {
    if (typeof item !== 'string' || !item.trim()) throw new Error(`Each ${field} entry in frontmatter must be a non-empty string.`)
    return item.trim()
  }))
}

export function parseMarkdownRoutine(source: string, fallbackName: string): MarkdownRoutine {
  let frontmatter: Record<string, unknown> = {}
  let body = source
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (match) {
    const parsed = parseYaml(match[1]!)
    if (parsed !== null && parsed !== undefined) {
      if (!isObject(parsed)) throw new Error('Markdown frontmatter must be a YAML mapping.')
      frontmatter = parsed
    }
    body = source.slice(match[0].length)
  }

  const kind = frontmatter.kind ?? 'generation'
  if (kind !== 'generation' && kind !== 'classification') throw new Error('Unsupported Markdown routine kind: ' + kind)
  const name = typeof frontmatter.name === 'string' && frontmatter.name.trim()
    ? frontmatter.name.trim()
    : fallbackName
  const description = typeof frontmatter.description === 'string' ? frontmatter.description.trim() : ''
  const tools = parseToolList(frontmatter.tools, 'tool')
  const deferredTools = parseToolList(frontmatter.deferredTools, 'deferredTool')
  const eager = new Set(tools)
  const overlap = deferredTools.find(item => eager.has(item))
  if (overlap) throw new Error(`Markdown frontmatter tool cannot be both eager and deferred: ${overlap}`)
  const stream = frontmatter.stream === true
  const interactive = frontmatter.interactive === true
  let modelSlot: string | undefined
  if (frontmatter.modelSlot !== undefined) {
    if (!isModelSlotName(frontmatter.modelSlot)) {
      throw new Error(`Invalid frontmatter modelSlot: ${String(frontmatter.modelSlot)}`)
    }
    modelSlot = frontmatter.modelSlot
  }
  const hasProvider = frontmatter.provider !== undefined
  const hasModel = frontmatter.model !== undefined
  if (hasProvider !== hasModel) {
    throw new Error('Markdown frontmatter requires both provider and model together when pinning a model.')
  }
  let provider: string | undefined
  let model: string | undefined
  if (hasProvider && hasModel) {
    if (typeof frontmatter.provider !== 'string' || !frontmatter.provider.trim()
      || typeof frontmatter.model !== 'string' || !frontmatter.model.trim()) {
      throw new Error('Markdown frontmatter provider and model must be non-empty strings.')
    }
    provider = frontmatter.provider.trim()
    model = frontmatter.model.trim()
  }
  if (modelSlot !== undefined && model !== undefined) {
    throw new Error('Markdown frontmatter cannot specify both modelSlot and provider/model.')
  }
  const config = isObject(frontmatter.config) ? frontmatter.config as Readonly<Record<string, Value>> : undefined
  const inputSchema = isObject(frontmatter.inputSchema) ? frontmatter.inputSchema as Schema : {}
  const outputSchema = isObject(frontmatter.outputSchema) ? frontmatter.outputSchema as Schema : undefined

  if (kind === 'classification' && (tools.length || deferredTools.length || stream || interactive)) throw new Error('Classification is a finite decision and does not accept tools, streaming or interaction')
  return Object.freeze({
    kind, name,
    description,
    instructions: body.trim(),
    tools,
    deferredTools,
    stream,
    interactive,
    ...(modelSlot !== undefined && {modelSlot}),
    ...(provider !== undefined && {provider}),
    ...(model !== undefined && {model}),
    ...(config !== undefined && {config}),
    inputSchema,
    ...(outputSchema !== undefined && {outputSchema}),
  })
}

export class MarkdownRunner implements Runner {
  readonly name = 'md-v1'

  async #read(rootDir: string, target: string): Promise<MarkdownRoutine> {
    const abs = await confinePath(rootDir, target)
    const raw = await readFile(abs, 'utf8')
    return parseMarkdownRoutine(raw, basename(target, '.md'))
  }

  async describe(rootDir: string, target: string, exports: readonly string[], signal?: AbortSignal): Promise<readonly Operation[]> {
    if (exports.length !== 1 || exports[0] !== 'default') throw new Error('Markdown routines have one default operation')
    signal?.throwIfAborted()
    const routine = await this.#read(rootDir, target)
    return [Object.freeze({
      id: routine.name,
      description: routine.description,
      input: routine.inputSchema,
      output: routine.outputSchema ?? {},
    })]
  }

  async executor(rootDir: string, target: string, signal?: AbortSignal): Promise<Executor> {
    signal?.throwIfAborted()
    const routine = await this.#read(rootDir, target)
    return routine.kind === 'classification' ? createClassificationExecutor(routine) : createGenerationExecutor(routine)
  }
}
