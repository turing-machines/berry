import type {Binding} from '../../machine/control/step.ts'

// Historical Web v1 acceptance, before search access acquired supplier and
// credential scope. This fixture cannot dispatch; current vendors must never
// reconstruct these retired identities as a compatibility execution path.
export function retiredSearchBinding(provider: 'duckduckgo' | 'serper'): Binding {
  return {id: 'web_search', version: provider === 'duckduckgo'
    ? 'sha256:fbdf6537584268bd08bcebba62233adc3d90ff301538184f438bc7f003db29b4'
    : 'sha256:9571d44f2c9df827aaf5cc402d022896af7e0b6d0d6da3722150a388f976541a',
  tool: {definition: {name: 'web_search', description: `Search the public web with ${provider}; returns titles, source URLs and snippets, not full page evidence. Open relevant sources with web_fetch. Provider challenges/failures are errors, never empty results. No cookies or browser interaction. One request, no hidden retry or fallback.`,
    input: {type: 'object', properties: {query: {type: 'string', description: 'Search query, 1–4096 characters.'},
      limit: {type: 'integer', minimum: 1, maximum: 20, description: 'Maximum results, defaults to 10.'}}, required: ['query'], additionalProperties: false}},
    async execute() {throw new Error('Historical search fixtures cannot dispatch external work')},
  }}
}
