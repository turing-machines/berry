import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {Json} from '../machine/memory/value.ts'
import {address, immutable} from '../machine/memory/value.ts'
import {isReference, reference} from '../machine/memory/memory.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import type {ServiceHandle} from '../machine/services.ts'
import {Site} from '../server/site.ts'
import {htmlFiles} from '../server/files.ts'
import {readContentResources} from '../machine/content-resources.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {sessionPresentation, retiredInput, type HostedServiceDriver} from '../machine/service-driver.ts'
import {InvocationAccess, readInvocationAuthority} from '../machine/invocation-authority.ts'
import type {Tool} from '../machine/control/tool.ts'

export const web: ToolDefinition = immutable({ name: "machine.service.serve", description: 'Serve packaged HTML, CSS, JavaScript and media from an installed composition as an ordinary local website. Optional public native exports are callable over its scoped HTTP API. Returns a durable service identity. No model or conversation is required. Serving continues after Berry or the computer restarts until machine.service.stop; closing its view does not stop it. Inspect the returned service and open its actual URL to verify readiness and behavior. A listening HTTP service alone does not prove that the interface renders or that its application actions work.',
  input: {type: 'object', properties: {name: {type: 'string'}, root: {type: 'string', description: "Accepted sha256: installation root containing the site resources, not a workspace path. Use machine.service.start for a workspace server."},
    index: {type: 'string', description: 'Exact packaged HTML URI, e.g. file:///index.html.'}, scope: sessionPresentation}, required: ['name', 'root', 'index'], additionalProperties: false}, output: {type: 'object'} })
const exportAuthority = 'admitted-exports'

export class HttpServiceDriver implements HostedServiceDriver {
  readonly name = 'http'
  readonly definition = web
  readonly version: string
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #access: InvocationAccess
  // The identity names what governs serving, not the Tool's text.
  constructor(machine: Machine, clock: Clock, accepted: Json = {implementation: 'http-service-v2', authority: exportAuthority}) {
    this.#machine = machine; this.#clock = clock; this.#access = new InvocationAccess(machine); this.version = address(accepted)
  }
  // The predecessor identity hashed the Tool text it was offered with; History
  // keeps that text in the retained serve Target, not a driver preimage.
  retained(captured: Json | undefined, _ceiling: readonly string[] | undefined, offered?: ToolDefinition): HttpServiceDriver | undefined {
    if (address(captured ?? null) === this.version) return this
    if (offered?.name !== web.name) return
    return new HttpServiceDriver(this.#machine, this.#clock, {implementation: 'http-service-v1', definition: offered, authority: exportAuthority})
  }
  #installed(root: string) {
    const found = this.#machine.installations.find(item => item.root === root)
    if (!found?.available) throw new Error(found?.reason ?? 'Unknown site installation')
    return found.installation
  }
  #configuration(configuration: Json) {
    if (!isObject(configuration) || !isReference(configuration.root!)) throw new Error('Site requires an installation reference')
    const {authority, ...source} = retiredInput(configuration)
    const decoded = {...source, root: configuration.root.$ref}
    validateInput(web, decoded)
    if (!Array.isArray(authority) || authority.length > 4096) throw new Error('Site requires captured export authority')
    const admitted = authority.map(item => {
      if (!isObject(item) || !hasKeys(item, ['entry', 'authority']) || typeof item.entry !== 'string' || !item.entry)
        throw new Error('Invalid site export authority')
      return {entry: item.entry, authority: readInvocationAuthority(item.authority)}
    })
    if (new Set(admitted.map(item => item.entry)).size !== admitted.length) throw new Error('Duplicate site export authority')
    return {root: configuration.root.$ref, index: source.index as string, authority: admitted}
  }
  async #content(configuration: Json) {
    const {root, index, authority} = this.#configuration(configuration)
    const source = this.#installed(root), graph = importBundle(await this.#machine.export(source.composition.$ref))
    if (authority.length !== source.exports.length || authority.some(item => !source.exports.some(entry => entry.name === item.entry)))
      throw new Error('Site authority must cover exactly its prepared exports')
    for (const item of authority) await this.#access.verify(root, item.entry, item.authority)
    const resources = this.#machine.installations.find(item => item.root === root)!.description.resources ?? []
    return htmlFiles(readContentResources(ref => graph.memory.get(ref), resources), index)
  }
  async prepare(input: Json, call: Parameters<Tool['execute']>[1]): Promise<Json> {
    input = immutable(input)
    validateInput(web, isObject(input) ? retiredInput(input) : input)
    const root = reference((input as {root: string}).root), source = this.#installed(root.$ref)
    const authority = []
    for (const entry of source.exports) authority.push({entry: entry.name,
      authority: await this.#access.authorize(root.$ref, entry.name, {kind: 'call', call: call.id})})
    call.signal.throwIfAborted()
    return {...input as Record<string, Json>, root, authority}
  }
  async validate(configuration: Json): Promise<void> {await this.#content(configuration)}
  async recover() {return {stopped: {reason: 'The site listener belonged to the previous machine runtime'}}}
  async start(id: string, configuration: Json, _signal?: AbortSignal, serviceId = id): Promise<ServiceHandle> {
    const {root, authority} = this.#configuration(configuration)
    const files = await this.#content(configuration)
    const prefix = `site:${address(serviceId).slice(7, 39)}:`
    let admitting = 0
    const site = new Site({...files,
      call: async (name, input, requestId) => {
        const permission = authority.find(entry => entry.entry === name)
        if (!permission || !this.#installed(root).exports.some(entry => entry.name === name)) throw new Error('Site export is not granted')
        const within = await this.#access.verify(root, name, permission.authority)
        let active = 0, after = 0
        for (;;) {
          const page = this.#machine.queries.list({active: true, roots: true, after, limit: 128})
          active += page.items.filter(item => item.requestId?.startsWith(prefix)).length
          if (!page.more) break
          after = page.cursor
        }
        const receipt = prefix + address(requestId).slice(7)
        if (active + admitting >= 8 && !this.#machine.queries.request(receipt)) throw new Error('Site execution capacity reached')
        admitting++
        try {
          const executionId = await this.#machine.invoke(root, name, input,
            {calls: 64, steps: 192, concurrency: 2, deadline: this.#clock.now() + 300000}, receipt, undefined, undefined, within)
          return {executionId}
        } finally { admitting-- }
      },
      inspect: async id => {
        const execution = this.#machine.inspect(id)
        if (!execution.requestId?.startsWith(prefix)) throw new Error('Execution is outside this site')
        return {executionId: id, outcome: execution.outcome ? await this.#machine.outcome(execution.outcome) : null}
      },
    })
    try { const url = await site.listen(); return {endpoint: {protocol: 'http', url}, read: () => ({url, presentation: 'web/1', status: 'listening'}), close: () => site.close()} }
    catch (error) { await site.close(); throw error }
  }
}
