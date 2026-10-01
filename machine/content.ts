import { address, immutable, type Json } from './memory/value.ts'
import { references } from './memory/memory.ts'
import { closure } from './memory/closure.ts'
import { bundleLimits } from './memory/bundle.ts'
import { validateInput } from './control/tool-definition.ts'
import type { Binding } from './control/step.ts'

// Possession of an address is not authority. The injected root bounds reads;
// this Tool never looks in another installation, user history or host files.
export class Content {
  readonly binding: Binding
  readonly root: string
  readonly #read: (ref: string) => Json
  readonly #allowed: ReadonlySet<string>

  constructor(read: (ref: string) => Json, root: string) {
    this.root = root
    this.#read = read
    this.#allowed = new Set(closure(root, ref => references(read(ref)), bundleLimits.values))
    const definition = immutable({ name: 'load',
      description: 'Read immutable content by its exact advertised address within this composition. Use this to obtain the full instructions, schema or reference material behind a loaded interface before relying on details you have not seen. Retain it in the current context by default; retain:false reads it without keeping it in subsequent requests. Reading never executes code or grants permissions. A hash discovered in another artifact is not automatically readable here.',
      input: { type: 'object' as const, properties: { from: { type: 'string' as const, description: 'Exact content address exposed by this composition. Copy it unchanged; filesystem paths and source names are not substitutes for an address.' }, retain: { type: 'boolean' as const, description: 'Defaults to true. False returns this content now without retaining it for later model decisions; choose it only when later decisions do not need these instructions or facts.' } },
        required: ['from'], additionalProperties: false }, output: { type: 'object' as const } })
    const version = address({ implementation: 'load-v1', root, definition })
    this.binding = { id: `${version}/load`, version, tool: { definition, execute: async (args, call) => {
      call.signal.throwIfAborted()
      try {
        validateInput(definition, args)
        const { from, retain = true } = args as { from: string; retain?: boolean }
        return { isError: false, content: { address: from, value: this.get(from), retain } }
      } catch (error) {
        return { isError: true, content: { error: error instanceof Error ? error.message : 'Content read failed' } }
      }
    } } }
  }

  get(ref: string): Json {
    if (!this.#allowed.has(ref)) throw new Error('Content address is outside the readable graph. An address observed in another artifact is not read authority. Use an explicitly granted reader for that artifact, or declare the content dependency before binding this composition.')
    const value = immutable(this.#read(ref))
    if (address(value) !== ref) throw new Error('Content does not match its address')
    return value
  }
}
