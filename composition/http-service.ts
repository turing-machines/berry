import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {Json} from '../machine/memory/value.ts'
import {address} from '../machine/memory/value.ts'
import {isReference, reference} from '../machine/memory/memory.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import type {ServiceHandle} from '../machine/services.ts'
import {Site} from '../server/site.ts'
import {htmlFiles} from '../server/files.ts'
import {readContentResources} from '../machine/content-resources.ts'
import {isObject} from '../utils/object.ts'
import {instancePresentation, type HostedServiceDriver} from '../machine/service-driver.ts'

export const web: ToolDefinition = { name: 'serve', description: 'Serve packaged HTML, CSS, JavaScript and media from an installed composition as an ordinary local website. Optional public native exports are callable over its scoped HTTP API. Returns a durable service identity. No model or conversation is required. Closing its view does not stop serving. Inspect the returned service and open its actual URL to verify readiness and behavior. A listening HTTP service alone does not prove that the interface renders or that its application actions work.',
  input: {type: 'object', properties: {name: {type: 'string'}, root: {type: 'string', description: 'Accepted sha256: installation root containing the site resources, not a workspace path. Use start_service for a workspace server.'},
    index: {type: 'string', description: 'Exact packaged HTML URI, e.g. file:///index.html.'}, scope: instancePresentation, restore: {type: 'boolean', description: 'Restore serving after host restart; defaults to true.'}}, required: ['name', 'root', 'index'], additionalProperties: false}, output: {type: 'object'} }

export class HttpServiceDriver implements HostedServiceDriver {
  readonly name = 'http'
  readonly definition = web
  readonly version = address({implementation: 'http-service-v1', definition: web})
  readonly recoverable = true
  readonly restoreDefault = true
  readonly #machine: Machine
  readonly #clock: Clock
  constructor(machine: Machine, clock: Clock) {this.#machine = machine; this.#clock = clock}
  #installed(root: string) {
    const found = this.#machine.installations.find(item => item.root === root)
    if (!found?.available) throw new Error(found?.reason ?? 'Unknown site installation')
    return found.installation
  }
  #configuration(configuration: Json) {
    if (!isObject(configuration) || !isReference(configuration.root!)) throw new Error('Site requires an installation reference')
    const decoded = {...configuration, root: configuration.root.$ref}
    validateInput(web, decoded)
    return decoded as {root: string; index: string}
  }
  async #content(configuration: Json) {
    const {root, index} = this.#configuration(configuration)
    const source = this.#installed(root), graph = importBundle(await this.#machine.export(source.composition.$ref))
    const resources = this.#machine.installations.find(item => item.root === root)!.description.resources ?? []
    return htmlFiles(readContentResources(ref => graph.memory.get(ref), resources), index)
  }
  async prepare(input: Json): Promise<Json> {return {...input as Record<string, Json>, root: reference((input as {root: string}).root)}}
  async validate(configuration: Json): Promise<void> {await this.#content(configuration)}
  async start(id: string, configuration: Json): Promise<ServiceHandle> {
    const {root} = this.#configuration(configuration)
    const files = await this.#content(configuration)
    const prefix = `site:${address(id).slice(7, 39)}:`
    let admitting = 0
    const site = new Site({...files,
      call: async (name, input, requestId) => {
        if (!this.#installed(root).exports.some(entry => entry.name === name)) throw new Error('Site export is not granted')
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
            {calls: 64, steps: 192, concurrency: 2, deadline: this.#clock.now() + 300000}, receipt)
          return {executionId}
        } finally { admitting-- }
      },
      inspect: id => {
        const execution = this.#machine.inspect(id)
        if (!execution.requestId?.startsWith(prefix)) throw new Error('Execution is outside this site')
        return {executionId: id, outcome: execution.outcome}
      },
    })
    try { const url = await site.listen(); return {read: () => ({url, presentation: 'web/1', status: 'listening'}), close: () => site.close()} }
    catch (error) { await site.close(); throw error }
  }
}
