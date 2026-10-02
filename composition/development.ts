import type { Machine } from '../machine/machine.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Tool } from '../machine/control/tool.ts'
import { validateInput, type Schema } from '../machine/control/tool-definition.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import { buildComposition, readComposition, exportedReference } from '../native/build.ts'
import { importBundle, bundleLimits } from '../machine/memory/bundle.ts'
import {reference} from '../machine/memory/memory.ts'
import type { Source } from '../native/compile.ts'
import type { ResourceContent } from '../machine/resources.ts'
import { readResources } from '../machine/resources.ts'
import { interfacesSchema, type InterfaceOffer } from '../machine/interfaces.ts'
import { textEvidence } from '../machine/context/evidence.ts'
import { MediaType } from '../utils/media-type.ts'
import { packageBundle, packageMetadataSchema, readPackageMetadata } from '../machine/package.ts'
import { decodePackage, packageFormats } from './package.ts'

export const developmentNames = Object.freeze(['build_agent', 'import_package', 'prepare_agent', 'start_agent', 'inspect_agent', 'install_agent'])

// Optional scoped file input. Compilation still receives only captured content;
// paths never become executable imports or authority in the resulting bundle.
export type BuildFiles = Readonly<{
  version: string
  maxBytes: number
  read(path: string, signal: AbortSignal): Promise<Readonly<{content: Uint8Array; version: string}>>
}>

export type DevelopmentAccess = Readonly<Pick<Machine, 'installations' | 'selections' | 'selectInstallation' | 'admit' | 'prepare' | 'export' | 'invoke' | 'inspect'> & {
  observe: Machine['queries']['observe']
  atCall: Machine['queries']['atCall']
}>

// Starting an agent creates separate bounded work and returns its receipt. It
// never holds a scheduler slot waiting for that work or claims to be a child call.
export function developmentTools(machine: DevelopmentAccess, permissions: readonly string[],
  allowance: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>, clock: Clock,
  defaults: readonly string[] = permissions, files?: BuildFiles): readonly Binding[] {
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
  const packageInfo = (root: string) => {
    const item = machine.installations.find(item => item.root === root)!
    return item.package ? {package: {root: item.installation.package!.$ref, ...item.package}} : {}
  }
  const permissionSchema: Schema = {...strings, description: 'Optional complete grant set, including model connection IDs. Omit to use host defaults. Supplying only ordinary Tool names excludes model access. A prepared root keeps its exact grants.'}
  const prepare = async (root: string, permissions?: readonly string[]) => {
    const existing = machine.installations.find(item => item.root === root)
    if (existing) {
      const accepted = authorized(root)
      if (!existing.available) throw new Error(existing.reason ?? 'Prepared resources are unavailable')
      if (permissions !== undefined && address([...permissions].sort()) !== address([...accepted.permissions].sort())) {
        throw new Error(`A prepared root keeps its accepted permissions; prepare the content root to change grants. Content root: ${accepted.package?.$ref ?? accepted.composition.$ref}. Accepted permissions: ${JSON.stringify(accepted.permissions)}. Omit permissions to use this prepared root unchanged.`)
      }
      return root
    }
    const requested = permissions ?? defaultGrants
    if (requested.some(id => !grants.includes(id))) throw new Error('Requested permissions exceed the development grant')
    return machine.prepare(await machine.export(root), requested)
  }
  function binding(name: string, description: string, properties: Readonly<Record<string, Schema>>, required: readonly string[],
    execute: (args: Record<string, Json>, call: Parameters<Tool['execute']>[1]) => Json | Promise<Json>): Binding {
    const definition = immutable({ name, description, input: { type: 'object' as const, properties, required, additionalProperties: false },
      output: { type: 'object' as const } })
    const invoke: Tool['execute'] = async (args, call) => {
      call.signal.throwIfAborted()
      try {
        validateInput(definition, args)
        return { isError: false, content: await execute(args as Record<string, Json>, call) }
      } catch (error) {
        return { isError: true, content: { error: error instanceof Error ? error.message : 'Development operation failed' } }
      }
    }
    // Reads/content admission are repeatable. start_agent also reuses its
    // original call-derived start receipt, including the accepted deadline.
    return {id: name, version: ['build_agent', 'import_package'].includes(name) && files ? address({version, files: files.version}) : version,
      tool: {definition, execute: invoke, ...(name !== 'install_agent' ? {recover: invoke} : {})}}
  }
  return [
    binding('build_agent', 'Build and retain a native agent or routine library. Returns a content root; optional package metadata gives it a distribution identity. Does not install or run it. Keep content/build roots separate from prepared roots and execution IDs: prepare_agent binds resources; start_agent invokes an export; install_agent selects a prepared revision. Fix reported source or reference errors before rebuilding, and reuse unchanged successful artifacts.'
      + (files ? ` Existing workspace files can be captured directly: omit source content or supply a resource path. Each file is limited to ${files.maxBytes} bytes. No model copying is needed; the bundle retains exact bytes.` : ''), {
      sources: { type: 'array', items: { type: 'object', properties: { path: { type: 'string', description: files
        ? 'Source label; when content is omitted, read this file inside the configured workspace.' : 'Source label only; supply content.' },
        content: { type: 'string', description: 'Complete routine Markdown with YAML frontmatter and body, or plain JavaScript for a .js/.mjs module dependency.' },
        ...(files ? {version: {type: 'string' as const, description: 'Optional expected file version when reading path. A mismatch refuses the build.'}} : {}) },
        required: files ? ['path'] : ['path', 'content'], additionalProperties: false } },
      entry: { type: 'string', description: 'Exact declared routine name, including its namespace, for the launcher entry. This is not a source path. Omit for a library with explicit exports; filenames do not implicitly define native names.' },
      package: packageMetadataSchema,
      interfaces: interfacesSchema,
      exports: {...strings, description: 'Exact declared routine names exposed for external invocation/import, including namespaces. Include intended library entry points; internal helper routines can remain private.'}, requirements: {...strings, description: 'External machine Tool IDs used by any routine, e.g. ["get_state", "set_state"]. Routine tools lists declare calls; requirements declares which names come from the machine instead of the supplied sources/imports. This does not grant permissions.'},
      resources: { type: 'array', items: { type: 'object', properties: {
        uri: { type: 'string', description: 'Canonical credential-free packaged identifier, such as file:///index.html. This labels supplied bytes; it does not read a workspace file or fetch a network URL.' }, mimeType: { type: 'string', description: 'MIME type, e.g. text/html; charset=utf-8, text/css, application/javascript or image/png. Type and parameter names are case-insensitive. Parameters are retained. With text, an explicit charset must be UTF-8.' }, blob: { type: 'string', description: 'Canonical base64 file content. No host path or network lookup.' },
        text: {type: 'string', description: `UTF-8 text content for HTML, CSS, JavaScript, JSON or other text. Supply exactly one of ${files ? 'text, blob or path' : 'text or blob'}; do not generate base64 for text files.`},
        ...(files ? {path: {type: 'string' as const, description: 'Read exact binary or text bytes from this workspace file instead of supplying text/blob. URI remains the packaged identifier.'},
          version: {type: 'string' as const, description: 'Optional expected file version when reading path.'}} : {}),
      }, required: ['uri', 'mimeType'], additionalProperties: false } },
      imports: { type: 'array', items: { type: 'object', properties: {
        name: { type: 'string', description: 'Local explicit name for the imported content or library export. Use this name in native references; directory paths do not create aliases.' }, root: { type: 'string', description: 'Without export: exact retained content root, including a directory snapshot with program files. With export: exact accepted prepared library root. Copies the complete selected closure, without executing it or granting authority.' }, export: { type: 'string', description: 'Optional exact public library export. Omit to retain opaque content, referenced with !ref name; opaque content cannot be called as a routine. Inspect library exports before selecting one.' },
      }, required: ['name', 'root'], additionalProperties: false } },
    }, ['sources'], async (args, call) => {
      const sources = args.sources as readonly (Source & {version?: string})[]
      const resources = args.resources as readonly (ResourceContent & {text?: string; path?: string; version?: string})[] | undefined ?? []
      if (sources.length + resources.length > bundleLimits.values) throw new Error('Build input count exceeds bundle limit')
      for (const [index, resource] of resources.entries()) {
        if ([resource.text, resource.blob, resource.path].filter(value => value !== undefined).length !== 1)
          throw new Error(`resources[${index}] (${resource.uri}): supply exactly one of ${files ? 'text, blob or path' : 'text or blob'}; a URI alone does not load file content`)
        if (resource.version !== undefined && resource.path === undefined) throw new Error(`resources[${index}].version requires path`)
      }
      const captured = new Map<string, Awaited<ReturnType<BuildFiles['read']>>>()
      let bytes = 0
      const read = async (path: string, version?: string) => {
        if (!files) throw new Error('Workspace file input is unavailable')
        let value = captured.get(path)
        if (!value) {
          value = await files.read(path, call.signal)
          bytes += value.content.byteLength
          if (bytes > bundleLimits.bytes) throw new Error('Captured file content exceeds bundle byte limit')
          captured.set(path, value)
        }
        if (version !== undefined && value.version !== version) throw new Error(`${path}: file version changed; read the current file before building`)
        return value.content
      }
      const loaded: Source[] = []
      for (const source of sources) {
        if (source.content !== undefined && source.version !== undefined) throw new Error(`${source.path}: version requires file input without content`)
        let content = source.content
        if (content === undefined) {
          const bytes = await read(source.path, source.version)
          try { content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes) }
          catch { throw new Error(`${source.path}: source must be UTF-8 text`) }
        }
        loaded.push({path: source.path, content})
      }
      const contents: ResourceContent[] = []
      for (const [index, resource] of resources.entries()) {
        const mime = new MediaType(resource.mimeType, `resources[${index}].mimeType (${resource.uri})`)
        if (resource.text !== undefined && mime.parameters.charset !== undefined
          && !['utf-8', 'utf8'].includes(mime.parameters.charset.toLowerCase())) {
          throw new Error(`resources[${index}].mimeType: text is encoded as UTF-8; use charset=utf-8 or supply blob with bytes matching the declared charset`)
        }
        const blob = resource.path !== undefined ? Buffer.from(await read(resource.path, resource.version)).toString('base64')
          : resource.text === undefined ? resource.blob : Buffer.from(resource.text, 'utf8').toString('base64')
        contents.push({uri: resource.uri, mimeType: resource.mimeType, blob})
      }
      call.signal.throwIfAborted()
      const built = buildComposition(loaded,
      args.entry as string | undefined ?? null, args.exports as readonly string[] | undefined ?? [],
      args.requirements as readonly string[] | undefined ?? [],
      await Promise.all((args.imports as readonly Readonly<{ name: string; root: string; export?: string }>[] | undefined ?? []).map(async item => ({
        name: item.name, ...(item.export === undefined ? {} : {export: item.export}),
        bundle: await machine.export(item.export === undefined ? item.root : authorized(item.root).composition.$ref),
      }))), contents, args.interfaces as readonly InterfaceOffer[] | undefined ?? [])
      return {root: await machine.admit(args.package === undefined ? built : packageBundle(built, readPackageMetadata(args.package)))}
    }),
    binding('import_package', 'Capture a package file from the configured workspace and retain its validated closure. Requires workspace file access. Supports native bundles, Agent Skills ZIP files and the skills-only Agent Plugins profile. No execution, installation, dependency download or permission grant occurs.', {
      path: {type: 'string'}, version: {type: 'string', description: 'Optional expected workspace file version.'},
      format: {type: 'string', enum: packageFormats}, package: packageMetadataSchema,
      integrity: {type: 'string', description: 'Optional SHA-256 of the exact file bytes, as sha256:<64 lowercase hex digits>.'},
    }, ['path', 'format'], async (args, call) => {
      if (!files) throw new Error('Workspace file input is unavailable')
      const file = await files.read(args.path as string, call.signal)
      if (file.content.byteLength > files.maxBytes) throw new Error('Package file exceeds workspace capture limit')
      if (args.version !== undefined && file.version !== args.version) throw new Error('Package file version changed; read the current version before importing')
      const bytes = await decodePackage(file.content, {format: args.format as typeof packageFormats[number],
        ...(args.package === undefined ? {} : {package: readPackageMetadata(args.package)}),
        ...(args.integrity === undefined ? {} : {integrity: args.integrity as string})}, call.signal)
      return {root: await machine.admit(bytes)}
    }),
    binding('prepare_agent', 'Bind a retained composition to permitted machine resources. Returns an exact prepared root for invocation, imports or hosting. Does not install it in Agents or start work.', {
      root: { type: 'string' }, permissions: permissionSchema,
    }, ['root'], async args => {
      const root = await prepare(args.root as string, args.permissions as readonly string[] | undefined)
      const bytes = await machine.export(authorized(root).composition.$ref)
      const content = importBundle(bytes)
      const source = readComposition(ref => content.memory.get(ref), content.root)
      const exports = [...source.exports, ...source.routines.filter(value => value.definition.name === source.definition.entry)]
      const values = [...new Map(exports.map(value => [value.definition.name, value])).values()]
        .map(value => ({ address: exportedReference(source, value.definition.name)!, ...value.definition }))
      return { root, compositionRoot: authorized(root).composition.$ref, ...packageInfo(root), permissions: authorized(root).permissions,
        exports: machine.installations.find(item => item.root === root)!.installation.exports,
        content: values, ...(source.definition.interfaces ? {interfaces: source.definition.interfaces} : {}) }
    }),
    binding('install_agent', 'Select retained content in the user environment, replace an explicitly identified installation, or remove it with root:null. A content or package root installs without binding or execution. An exact accepted prepared root also pins its existing capabilities; Agents lists its declared launcher entry. Returns the selected content root and optional preparation identity separately. Package updates retain their distribution name. New installations use version:0. Does not start, stop or modify instances or data.', {
      id: {type: 'string', description: 'Stable local selection ID. For a new selection, use its first installation root; updates retain the inspected ID.'},
      version: {type: 'integer', minimum: 0, description: 'Expected version returned by inspection or prior selection; 0 creates a selection.'},
      root: {description: 'Retained content/package root, exact accepted prepared root to also expose its capabilities, or null to remove the selection.'},
    }, ['id', 'version', 'root'], async args => {
      if (args.root !== null && typeof args.root !== 'string') throw new Error('Selection root must be an installation address or null')
      const previous = machine.selections.find(item => item.id === args.id)
      if (previous?.preparation) authorized(previous.preparation)
      if (args.root !== null && machine.installations.some(item => item.root === args.root)) authorized(args.root)
      return machine.selectInstallation(args.id as string, args.version as number, args.root)
    }),
    binding('start_agent', 'Start an export from a built composition or exact prepared root as separate bounded work. Resource binding is recorded before execution; no installation in Agents is required or created. Returns the prepared root and execution receipt immediately. Inspect that executionId for its result; admission does not mean the application has finished or passed verification. Do not start another invocation merely to wait for this one. Set open:true to expose this instance in the sidebar; it remains independently inspectable after completion.', {
      root: { type: 'string' }, entry: { type: 'string' }, permissions: permissionSchema,
      open: {type: 'boolean', description: 'Open this instance in the shared UI, independently of installation. Defaults to false for execution-only calls. Conversation support comes from the export; finite work is inspectable in Activity.'},
      input: { description: 'Invocation argument: pass the actual JSON value matching the export input schema. Do not stringify an object. Omit only when the export accepts no argument.' },
    }, ['root', 'entry'], async (args, call) => {
      const root = await prepare(args.root as string, args.permissions as readonly string[] | undefined)
      const { timeout, ...budget } = limits
      const executionId = await machine.invoke(root, args.entry as string, args.input,
        { ...budget, deadline: clock.now() + timeout }, `${args.open === true ? 'instance' : 'agent'}:${address(call.id).slice(7)}`)
      return { root, compositionRoot: authorized(root).composition.$ref, ...packageInfo(root), executionId, ...(args.open === true ? {instanceId: executionId} : {}) }
    }),
    binding('inspect_agent', 'Inspect an installation for retained sources/resources, a started execution for recorded tests, or your own child execution for its recorded work. Execution inspection waits up to 30 seconds for active IO and releases its slot for queued work. Reading never restarts work. Preserve the inspected identity across pages and follow cursor while more is true. A receipt, partial evidence page or implementation summary alone cannot certify the candidate; compare actual outcomes against the specific requirement.', {
      target: { type: 'string', description: 'Copy an exact prepared root, executionId from start_agent/endpoint receipt, or calls[].childId from an inspection. A content/build/package root lists its already accepted preparations without preparing or starting anything. IDs are opaque: never reconstruct them. Descendants of an authorized invocation and your own direct children are inspectable. Your current routine, its parent and sibling workers are not child-inspection targets; their IDs in execution feedback identify provenance, not inspection grants. Use supplied reports and your own Tool results. Prepared artifact grants must remain within the development grant.' },
      after: { type: 'integer', minimum: 0, description: 'Continue the bounded call or preparation listing from a previous cursor when more is true.' },
      evidence: {type: 'boolean', description: 'For semantic review, describe encoded binary data in recorded execution outputs and call results by identity instead of copying the bytes. Full results remain in History. Includes inspected invocation inputs and call arguments as observations; originals remain unchanged in History. Does not summarize prose or alter artifact sources. Default true; use false only when exact recorded bytes are needed.'},
    }, ['target'], async (args, call) => {
      if (typeof args.target === 'string' && args.target.startsWith('service:')) {
        throw new Error('Target is a service ID, not an execution ID. Use inspect_services for service state; use the executionId from start_agent to inspect a routine invocation.')
      }
      const installation = machine.installations.find(item => item.root === args.target)
      if (installation) {
        authorized(installation.root)
        const graph = importBundle(await machine.export(installation.installation.composition.$ref))
        const source = readComposition(ref => graph.memory.get(ref), graph.root)
        return { root: installation.root, compositionRoot: installation.installation.composition.$ref, ...packageInfo(installation.root),
          permissions: installation.installation.permissions, available: installation.available,
          selections: machine.selections.filter(item => item.preparation === installation.root),
          ...(installation.available ? {} : { reason: installation.reason }),
          composition: source.definition, sources: [...source.sources].map(([address, value]) => ({ address, ...value.source })),
          resources: source.definition.resources ? readResources(ref => graph.memory.get(ref), source.definition.resources).map(resource => {
            const {blob, ...metadata} = resource
            const mime = new MediaType(resource.mimeType)
            return /^(text\/|application\/(javascript|json|xml)|image\/svg\+xml)/.test(mime.essence)
              && (mime.parameters.charset === undefined || ['utf-8', 'utf8'].includes(mime.parameters.charset.toLowerCase()))
              ? {...metadata, text: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Buffer.from(blob, 'base64'))}
              : resource
          }) : [] }
      }
      if (String(args.target).startsWith('sha256:')) {
        const target = reference(args.target as string).$ref
        const matches = machine.installations.filter(item => (item.installation.composition.$ref === target || item.installation.package?.$ref === target)
          && item.installation.permissions.every(id => grants.includes(id)))
        if (!matches.length) throw new Error('No authorized preparation matches this exact address. If it is a build root, prepare_agent or start_agent can bind it. If you intended a prepared root, copy it unchanged from the receipt. Inspection never prepares content or selects a similar address.')
        const after = args.after as number | undefined ?? 0, page = matches.slice(after, after + 16), cursor = after + page.length
        return {contentRoot: target, preparations: page.map(item => ({root: item.root,
          compositionRoot: item.installation.composition.$ref, permissions: item.installation.permissions,
          exports: item.installation.exports, available: item.available, ...(item.reason ? {reason: item.reason} : {})})), cursor, more: cursor < matches.length}
      }
      let execution: Awaited<ReturnType<Machine['inspect']>>
      try { execution = machine.inspect(args.target as string) }
      catch { throw new Error(`Unknown execution: ${String(args.target)}. Copy the exact executionId from a start/endpoint receipt or calls[].childId from inspection. IDs are opaque; do not derive them from a call ID, cursor or sequence.`) }
      const rootExecution = execution.rootId === execution.id ? execution : machine.inspect(execution.rootId)
      const present = (view: Awaited<ReturnType<DevelopmentAccess['observe']>>) => ({...view,
        ...(view.input === undefined ? {} : {input: textEvidence(view.input)}),
        ...(view.outcome ? {outcome: {...view.outcome, content: textEvidence(view.outcome.content)}} : {}),
        ...(view.output === undefined ? {} : {output: textEvidence(view.output)}),
        calls: view.calls.map(call => ({...call, ...(call.args === undefined ? {} : {args: textEvidence(call.args)}), ...(call.outcome ? {
          outcome: {...call.outcome, content: textEvidence(call.outcome.content)},
        } : {})})),
      })
      // The exact prepared export and grants establish inspection scope. The
      // request's transport prefix is an opaque deduplication identity, not
      // authority: site, process and direct starts have the same evidence.
      const installed = machine.installations.find(item => item.installation.exports.some(entry => entry.target === rootExecution.target.id))
      let caller: Awaited<ReturnType<DevelopmentAccess['atCall']>> | undefined
      try { caller = await machine.atCall(call.id) } catch { /* A direct host invocation may have no recorded caller. */ }
      if (caller?.calls.some(item => item.childId === execution.id)) {
        // Current artifacts and reported tests are inspected separately. Keep
        // work identities/statuses, but avoid copying every authoring revision
        // and nested inspection into the coordinator again.
        const view = await machine.observe(execution.id, {signal: call.signal, details: {exclude: [
          'generate', 'classify', 'build_agent', 'prepare_agent', 'inspect_agent',
          'write_file', 'edit_file', 'read_text_file', 'create_directory', 'list_directory',
        ]}, ...(args.after === undefined ? {} : {after: args.after as number})})
        return present(view)
      }
      if (!installed) throw new Error('Execution is not an owned child or an invocation of a prepared export. Inspection did not start or change work. Use a prepared root or the exact executionId from an authorized start receipt. Your current execution, parent and sibling IDs in feedback are provenance, not inspection authority; use the supplied report and your recorded Tool results instead.')
      authorized(installed.root)
      const view = await machine.observe(execution.id, { signal: call.signal, wait: 30000, details: {exclude: ['generate', 'classify']},
        ...(args.after === undefined ? {} : { after: args.after as number }) })
      return {root: installed.root, ...(args.evidence !== false ? present(view) : view)}
    }),
  ]
}

// This is the actual injected object, not a type assertion over owner access.
// Authoring has no close, reconciliation, arbitrary start or input authority.
export function developmentAccess(machine: Machine): DevelopmentAccess {
  return Object.freeze({
    get installations() { return machine.installations },
    get selections() { return machine.selections },
    selectInstallation: machine.selectInstallation.bind(machine),
    admit: machine.admit.bind(machine), prepare: machine.prepare.bind(machine),
    export: machine.export.bind(machine), invoke: machine.invoke.bind(machine),
    inspect: machine.inspect.bind(machine), observe: machine.queries.observe, atCall: machine.queries.atCall,
  })
}
