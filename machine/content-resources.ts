import { hasKeys } from '../utils/object.ts'
import { compare } from '../utils/string.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { Memory, reference, isReference, type Reference } from './memory/memory.ts'
import { bundleLimits } from './memory/bundle.ts'
import { MediaType } from '../utils/media-type.ts'
import { validateBase64 } from '../utils/base64.ts'
import type { Binding } from './control/step.ts'
import type { Tool } from './control/tool.ts'
import { validateInput } from './control/tool-definition.ts'

export type ContentResourceData = Readonly<{ uri: string; mimeType: string; blob: string }>
export type ContentResource = Readonly<{ uri: string; mimeType: string; blob: Reference }>

function validate(resource: ContentResourceData, index: number): void {
  if (!resource || !hasKeys(resource, ['blob', 'mimeType', 'uri']) || typeof resource.uri !== 'string') throw new Error('Invalid resource')
  const uri = new URL(resource.uri)
  if (uri.href !== resource.uri || uri.username || uri.password) throw new Error('Resource URI must be canonical and without credentials')
  new MediaType(resource.mimeType, `resources[${index}].mimeType (${resource.uri})`)
  validateBase64(resource.blob, `resources[${index}].blob (${resource.uri})`)
}

export function buildContentResources(memory: Memory, contents: readonly ContentResourceData[]): readonly ContentResource[] {
  if (!Array.isArray(contents) || contents.length > bundleLimits.values) throw new Error('Invalid resource list')
  let bytes = 0
  const resources = contents.map((content, index) => {
    validate(content, index)
    bytes += content.blob.length
    if (bytes > bundleLimits.bytes) throw new Error('Resource content exceeds bundle limit')
    return { uri: content.uri, mimeType: content.mimeType, blob: reference(memory.put(content.blob)) }
  }).sort((a, b) => compare(a.uri, b.uri))
  if (new Set(resources.map(resource => resource.uri)).size !== resources.length) throw new Error('Duplicate resource URI')
  return immutable(resources)
}

export function readContentResources(read: (ref: string) => Json, resources: readonly ContentResource[]): readonly ContentResourceData[] {
  if (!Array.isArray(resources) || !resources.length || resources.length > bundleLimits.values) throw new Error('Invalid composition resources')
  const contents = resources.map((resource, index) => {
    if (!resource || !hasKeys(resource, ['blob', 'mimeType', 'uri']) || !isReference(resource.blob)) throw new Error('Invalid resource reference')
    const blob = read(resource.blob.$ref)
    if (typeof blob !== 'string') throw new Error('Resource blob must contain base64 text')
    const content = { uri: resource.uri, mimeType: resource.mimeType, blob }
    validate(content, index)
    return content
  })
  if (contents.some((content, index) => index > 0 && compare(contents[index - 1]!.uri, content.uri) >= 0)) throw new Error('Resource URIs must be unique and sorted')
  return immutable(contents)
}

// A URI selects admitted content. It never resolves a host path or fetches a URL.
export class ContentResourceReader implements Tool {
  readonly definition
  readonly #contents: ReadonlyMap<string, ContentResourceData>
  readonly #resources: readonly ContentResource[]

  constructor(read: (ref: string) => Json, resources: readonly ContentResource[]) {
    this.#resources = immutable(resources)
    const contents = readContentResources(read, this.#resources)
    this.#contents = new Map(contents.map(content => [content.uri, immutable(content)]))
    this.definition = immutable({ name: 'read_resource', description: 'Read the exact immutable packaged resource selected by an advertised URI. Use encoding:utf8 to inspect text, JSON or source; base64 returns native media content with the packaged MIME type. The URI identifies retained bytes and does not fetch a URL or read a host path. Reading a script does not execute it. Follow packaged relative references through their corresponding admitted resource URIs.',
      input: { type: 'object' as const, properties: {
        uri: { type: 'string' as const, enum: contents.map(content => content.uri), description: 'Copy one of the exact available URIs. A similar filename or a guessed relative path does not select this resource.' },
        encoding: { type: 'string' as const, enum: ['utf8', 'base64'], description: 'Defaults to base64. UTF-8 decoding rejects invalid text.' },
      }, required: ['uri'], additionalProperties: false }, output: { type: 'object' as const } })
  }

  binding(): Binding {
    const version = address({ implementation: 'resources-v1', resources: this.#resources, definition: this.definition })
    return { id: `${version}/read_resource`, version, tool: this }
  }

  async execute(args: unknown, call: Parameters<Tool['execute']>[1]) {
    call.signal.throwIfAborted()
    try {
      validateInput(this.definition, args)
      const { uri, encoding } = args as { uri: string; encoding?: string }
      const resource = this.#contents.get(uri)!
      const content = encoding === 'utf8'
        ? { parts: [{ text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(resource.blob, 'base64')) }] }
        : { parts: [{ mediaType: resource.mimeType, raw: resource.blob }] }
      return { isError: false, content }
    } catch (error) {
      return { isError: true, content: { error: error instanceof Error ? error.message : 'Resource read failed' } }
    }
  }
}
