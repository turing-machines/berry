import type { Machine } from '../machine/machine.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Tool } from '../machine/control/tool.ts'
import { validateInput, type Schema } from '../machine/control/tool-definition.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import { buildComposition, readComposition, exportedReference } from './build.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import type { Source } from './compile.ts'
import type { ResourceContent } from './resources.ts'
import { readResources } from './resources.ts'
import { readContent } from '../machine/ports/content.ts'

export const developmentNames = Object.freeze(['build_agent', 'install_agent', 'start_agent', 'inspect_agent', 'select_agent'])

// Inspection describes retained media; it does not copy binary payloads into a
// coordinator or a text classifier. The exact original stays with the call.
function inspectionContent(value: Json): Json {
  const content = readContent(value)
  if (!content) return value
  return {parts: content.parts.map(part => 'text' in part ? part : {text: JSON.stringify({
    recorded_media: {mediaType: part.mediaType, ...(part.filename ? {filename: part.filename} : {}),
      ...('raw' in part ? {bytes: Buffer.from(part.raw, 'base64').length} : {url: part.url})},
    notice: 'Original media is retained in the execution history. This descriptor is not a recognition result.',
  })})}
}

export type DevelopmentAccess = Readonly<Pick<Machine, 'installations' | 'selections' | 'selectInstallation' | 'admit' | 'install' | 'export' | 'startInstalled' | 'inspect'> & {
  observe: Machine['queries']['observe']
  atCall: Machine['queries']['atCall']
}>

// Starting an agent creates separate bounded work and returns its receipt. It
// never holds a scheduler slot waiting for that work or claims to be a child call.
export function developmentTools(machine: DevelopmentAccess, permissions: readonly string[],
  allowance: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>, clock: Clock,
  defaults: readonly string[] = permissions): readonly Binding[] {
  const grants = immutable(permissions), limits = immutable(allowance), defaultGrants = immutable(defaults)
  validateLimits({ ...limits, deadline: limits.timeout }, 0)
  if (new Set(grants).size !== grants.length || defaultGrants.some(id => !grants.includes(id))) throw new Error('Invalid development grants')
  const version = address({ implementation: 'development-v1', grants, limits, defaults: defaultGrants })
  const strings: Schema = { type: 'array', items: { type: 'string' } }
  const authorized = (root: string) => {
    const installed = machine.installations.find(item => item.root === root)?.installation
    if (!installed || installed.permissions.some(id => !grants.includes(id))) throw new Error('Installation is outside the development grant')
    return installed
  }
  function binding(name: string, description: string, properties: Readonly<Record<string, Schema>>, required: readonly string[],
    execute: (args: Record<string, Json>, call: Parameters<Tool['execute']>[1]) => Json | Promise<Json>): Binding {
    const definition = immutable({ name, description, input: { type: 'object' as const, properties, required, additionalProperties: false },
      output: { type: 'object' as const } })
    return { id: name, version, tool: { definition, async execute(args, call) {
      call.signal.throwIfAborted()
      try {
        validateInput(definition, args)
        return { isError: false, content: await execute(args as Record<string, Json>, call) }
      } catch (error) {
        return { isError: true, content: { error: error instanceof Error ? error.message : 'Development operation failed' } }
      }
    } } }
  }
  return [
    binding('build_agent', 'Build and retain a native agent or routine library. Returns a composition root; does not install or run it.', {
      sources: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'], additionalProperties: false } },
      entry: { type: 'string', description: 'Native entry name. Omit for a library with explicit exports.' },
      exports: strings, requirements: strings,
      resources: { type: 'array', items: { type: 'object', properties: {
        uri: { type: 'string' }, mimeType: { type: 'string' }, blob: { type: 'string', description: 'Canonical base64 file content. No host path or network lookup.' },
        text: {type: 'string', description: 'UTF-8 text content for HTML, CSS, JavaScript, JSON or other text. Supply exactly one of text or blob; do not generate base64 for text files.'},
      }, required: ['uri', 'mimeType'], additionalProperties: false } },
      imports: { type: 'array', items: { type: 'object', properties: {
        name: { type: 'string' }, root: { type: 'string', description: 'Accepted library installation root.' }, export: { type: 'string' },
      }, required: ['name', 'root', 'export'], additionalProperties: false } },
    }, ['sources'], async args => ({ root: await machine.admit(buildComposition(args.sources as readonly Source[],
      args.entry as string | undefined ?? null, args.exports as readonly string[] | undefined ?? [],
      args.requirements as readonly string[] | undefined ?? [],
      await Promise.all((args.imports as readonly Readonly<{ name: string; root: string; export: string }>[] | undefined ?? []).map(async item => ({
        name: item.name, export: item.export, bundle: await machine.export(authorized(item.root).composition.$ref),
      }))), (args.resources as readonly (ResourceContent & {text?: string})[] | undefined ?? []).map(resource => {
        if ((resource.text === undefined) === (resource.blob === undefined)) throw new Error('Resource requires exactly one of text or blob')
        return {uri: resource.uri, mimeType: resource.mimeType, blob: resource.text === undefined ? resource.blob : Buffer.from(resource.text, 'utf8').toString('base64')}
      }))) })),
    binding('install_agent', 'Bind a retained composition to permitted machine resources for execution and testing. Returns an immutable installation. Does not select it for the launcher.', {
      root: { type: 'string' }, permissions: {...strings, description: 'Optional complete grant set, including model connection IDs. Omit to use host defaults. Supplying only ordinary Tool names excludes model access.'},
    }, ['root'], async args => {
      const requested = args.permissions as readonly string[] | undefined ?? defaultGrants
      if (requested.some(id => !grants.includes(id))) throw new Error('Requested permissions exceed the development grant')
      const bytes = await machine.export(args.root as string)
      const content = importBundle(bytes)
      const source = readComposition(ref => content.memory.get(ref), content.root)
      const exports = [...source.exports, ...source.routines.filter(value => value.definition.name === source.definition.entry)]
      const values = [...new Map(exports.map(value => [value.definition.name, value])).values()]
        .map(value => ({ address: exportedReference(source, value.definition.name)!, ...value.definition }))
      const root = await machine.install(bytes, requested)
      return { root, exports: machine.installations.find(item => item.root === root)!.installation.exports,
        content: values }
    }),
    binding('select_agent', 'Select an accepted installation for use, replace an explicitly identified selection, or remove it with root:null. New selections use version:0. Does not alter retained installations, instances or data.', {
      id: {type: 'string', description: 'Stable local selection ID. For a new selection, use its first installation root; updates retain the inspected ID.'},
      version: {type: 'integer', minimum: 0, description: 'Expected version returned by inspection or prior selection; 0 creates a selection.'},
      root: {description: 'Accepted installation root, or null to remove the selection.'},
    }, ['id', 'version', 'root'], async args => {
      if (args.root !== null && typeof args.root !== 'string') throw new Error('Selection root must be an installation address or null')
      const previous = machine.selections.find(item => item.id === args.id)
      if (previous?.root) authorized(previous.root)
      if (args.root !== null) authorized(args.root)
      return machine.selectInstallation(args.id as string, args.version as number, args.root)
    }),
    binding('start_agent', 'Start an installed export as separate bounded work. Returns immediately; inspect its execution to obtain the result.', {
      root: { type: 'string' }, entry: { type: 'string' },
      input: { description: 'Invocation argument: pass the actual JSON value matching the export input schema. Do not stringify an object. Omit only when the export accepts no argument.' },
    }, ['root', 'entry'], async (args, call) => {
      authorized(args.root as string)
      const { timeout, ...budget } = limits
      const executionId = await machine.startInstalled(args.root as string, args.entry as string, args.input,
        { ...budget, deadline: clock.now() + timeout }, `agent:${address(call.id).slice(7)}`)
      return { executionId }
    }),
    binding('inspect_agent', 'Inspect an installation for retained sources/resources, a started execution for recorded tests, or your own child execution for its recorded work. Execution inspection waits up to 30 seconds for active IO and releases its slot for queued work. Reading never restarts work.', {
      target: { type: 'string', description: 'Accepted installation root, execution ID returned by start_agent, or a child execution ID from your own calls.' },
      after: { type: 'integer', description: 'Continue the bounded call listing from a previous cursor when more is true.' },
    }, ['target'], async (args, call) => {
      const installation = machine.installations.find(item => item.root === args.target)
      if (installation) {
        authorized(installation.root)
        const graph = importBundle(await machine.export(installation.installation.composition.$ref))
        const source = readComposition(ref => graph.memory.get(ref), graph.root)
        return { root: installation.root, available: installation.available,
          selections: machine.selections.filter(item => item.root === installation.root),
          ...(installation.available ? {} : { reason: installation.reason }),
          composition: source.definition, sources: [...source.sources].map(([address, value]) => ({ address, ...value.source })),
          resources: source.definition.resources ? readResources(ref => graph.memory.get(ref), source.definition.resources).map(resource => {
            const {blob, ...metadata} = resource
            return /^(text\/|application\/(javascript|json|xml)|image\/svg\+xml)/.test(resource.mimeType)
              ? {...metadata, text: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Buffer.from(blob, 'base64'))}
              : resource
          }) : [] }
      }
      const execution = machine.inspect(args.target as string)
      if (!execution.requestId?.startsWith('agent:')) {
        const caller = await machine.atCall(call.id)
        if (!caller.calls.some(item => item.childId === execution.id)) throw new Error('Execution is not an owned child or a test started through start_agent')
        // Current artifacts and reported tests are inspected separately. Keep
        // work identities/statuses, but avoid copying every authoring revision
        // and nested inspection into the coordinator again.
        const view = await machine.observe(execution.id, {signal: call.signal, details: {exclude: [
          'generate', 'classify', 'build_agent', 'install_agent', 'inspect_agent', 'start_agent',
          'write_file', 'edit_file', 'read_text_file', 'create_directory', 'list_directory',
        ]}, ...(args.after === undefined ? {} : {after: args.after as number})})
        return {...view, calls: view.calls.map(call => ({...call, ...(call.outcome ? {
          outcome: {...call.outcome, content: inspectionContent(call.outcome.content)},
        } : {})}))}
      }
      const installed = machine.installations.find(item => item.installation.exports.some(entry => entry.target === execution.target.id))
      if (!installed) throw new Error('Execution has no installed export')
      authorized(installed.root)
      return { root: installed.root, ...await machine.observe(execution.id, { signal: call.signal, wait: 30000, details: {exclude: ['generate', 'classify']},
        ...(args.after === undefined ? {} : { after: args.after as number }) }) }
    }),
  ]
}
