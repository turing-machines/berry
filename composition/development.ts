import type { Machine } from '../machine/machine.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import {targetOf, type Binding } from '../machine/control/step.ts'
import type { Tool } from '../machine/control/tool.ts'
import { validateInput, type Schema } from '../machine/control/tool-definition.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import { readComposition, exportedReference } from '../native/build.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import { readContentResources } from '../machine/content-resources.ts'
import { textEvidence } from '../machine/context/evidence.ts'
import { MediaType } from '../utils/media-type.ts'
import { packageContent, packageMetadataSchema, readPackageMetadata } from '../machine/package.ts'
import { decodePackage, packageFormats } from './package.ts'
import { buildManifest, type BuildInput } from './build.ts'
import { createHash } from 'node:crypto'
import {hasKeys, isObject} from '../utils/object.ts'
import {decodeUtf8} from '../utils/utf8.ts'
import type {Target} from '../machine/control/call.ts'
import { readDirectory, type Directory } from '../adapters/workspace/directory.ts'
import {retainedExports} from '../machine/installations.ts'
import {InvocationAccess} from '../machine/invocation-authority.ts'

export const developmentNames = Object.freeze(['build_agent', 'import_package', 'prepare_agent', 'start_agent', 'inspect_agent', 'check_installation', 'install_agent'])

function compositionEvidence(source: ReturnType<typeof readComposition>, read: (ref: string) => Json) {
  return {composition: source.definition, sources: [...source.sources].map(([address, value]) => ({address, ...value.source})),
    resources: source.definition.resources ? readContentResources(read, source.definition.resources).map(resource => {
      const {blob, ...metadata} = resource
      const mime = new MediaType(resource.mimeType)
      return mime.textual
        && (mime.parameters.charset === undefined || ['utf-8', 'utf8'].includes(mime.parameters.charset.toLowerCase()))
        ? {...metadata, text: decodeUtf8(Buffer.from(blob, 'base64'))}
        : resource
    }) : []}
}

// Optional scoped file input. Compilation still receives only captured content;
// paths never become executable imports or authority in the resulting bundle.
export type BuildFiles = BuildInput & Readonly<{
  version: string
  maxBytes: number
  read(path: string, signal: AbortSignal): Promise<Readonly<{content: Uint8Array; version: string}>>
}>

export type DevelopmentAccess = Readonly<Pick<Machine, 'installations' | 'selections' | 'selectInstallation' | 'checkInstallation' | 'admit' | 'prepare' | 'export' | 'invoke' | 'inspect' | 'executionOrigin'> & {
  observe: Machine['queries']['observe']
  queries: Pick<Machine['queries'], 'atCall' | 'request'>
}>

// Starting an agent creates separate bounded work and returns its receipt. It
// never holds a scheduler slot waiting for that work or claims to be a child call.
export class Development {
  readonly bindings: readonly Binding[]
  readonly configuration: Readonly<{implementation: 'development-v1'; grants: readonly string[]; limits: Omit<Limits, 'deadline'> & {timeout: number}; defaults: readonly string[]}>
  readonly #machine: DevelopmentAccess
  readonly #clock: Clock
  readonly #files: BuildFiles | undefined
  readonly #restored = new Map<string, Binding>()

  constructor(machine: DevelopmentAccess, permissions: readonly string[],
  allowance: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>, clock: Clock,
  defaults: readonly string[] = permissions, files?: BuildFiles) {
    this.#machine = machine; this.#clock = clock; this.#files = files
    const grants = immutable(permissions), limits = immutable(allowance), defaultGrants = immutable(defaults)
    validateLimits({ ...limits, deadline: limits.timeout }, 0)
    if (new Set(grants).size !== grants.length || defaultGrants.some(id => !grants.includes(id))) throw new Error('Invalid development grants')
    this.configuration = immutable({ implementation: 'development-v1', grants, limits, defaults: defaultGrants })
    const version = address(this.configuration)
    const access = new InvocationAccess(machine)
    const delegation = immutable({permissions: grants, defaults: defaultGrants})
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
      const content = await machine.export(root).catch(error => {
        // Nothing was prepared or started. Name the kinds of address that are roots; a guessed one is not repaired.
        if (error instanceof Error && error.message.startsWith('Unknown value')) throw new Error(`No retained composition at ${root}. This Tool accepts a content root returned by build_agent or import_package, or an exact prepared root returned by prepare_agent. The address of a routine, a source, or the prefix of an export target is not a composition root. Copy the root unchanged from its receipt; nothing was prepared or started.`)
        throw error
      })
      return machine.prepare(content, requested).catch(error => {
        // An explicit list replaces the default grant; a list of Tool names alone leaves the routine's model unreachable.
        if (permissions !== undefined && error instanceof Error && error.message.startsWith('Matching model connections are outside the supplied permissions')) {
          throw new Error(`${error.message} The supplied permissions ${JSON.stringify(permissions)} are the complete grant set and include no matching model connection. Omit permissions to prepare under the host defaults, or add the model connection IDs to them. Nothing was prepared or started.`, {cause: error})
        }
        throw error
      })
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
        tool: {definition, execute: invoke,
          ...(['prepare_agent', 'start_agent', 'install_agent'].includes(name) ? {delegation} : {}),
          ...(name !== 'install_agent' ? {recover: invoke} : {})}}
    }
    this.bindings = Object.freeze([
      binding('build_agent', 'Compile and retain a native bundle from its workspace manifest. The manifest owns public agent IDs, titles and descriptions, independently of technical routine names; it may supply agents and reusable exports together. Imports capture exact dependencies, resources capture files, and interfaces use the shared interface contract. External Tool names are resolved against the granted build catalog; requirements are derived. Returns a content root without preparation, installation or execution. Reuse unchanged successful artifacts.'
        + (files ? ` Each captured workspace file is limited to ${files.maxBytes} bytes.` : ' Workspace capture is unavailable on this host.'), {
        manifest: {type: 'string', description: 'Workspace path to package.yaml. Declare kind: agent, name: vendor/helper, version: "1", title, description and entry directly. One package is one agent; entry names its callable routine. Libraries use kind: library with exports. Components use kind: component and their component declaration. Optional native fields: requires, imports, resources, interfaces, welcome. No agents map, package wrapper, machine permissions or limits. Source and resource paths resolve against the package directory.'},
        version: {type: 'string', description: 'Optional expected manifest file version. A mismatch refuses capture; source and resource files are captured as they are read.'},
      }, ['manifest'], async (args, call) => {
        if (!files) throw new Error('Workspace manifest capture is unavailable')
        const built = await buildManifest(args.manifest as string, {...files, content: async root => {
          const prepared = machine.installations.find(item => item.root === root)
          return machine.export(prepared ? authorized(root).package?.$ref ?? authorized(root).composition.$ref : root)
        }}, grants, call.signal, args.version as string | undefined)
        return {root: await machine.admit(built)}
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
      binding('install_agent', 'Select retained content, replace an explicitly identified installation, or remove it with root:null. A package declaring public agents requires the exact prepared root returned by prepare_agent. Its accepted capabilities stay pinned. The receipt returns the selected content root, optional preparation identity, and agents: the public agent IDs now listed for this selection. Libraries, data and removals return agents:[]. To deliver an agent, select its prepared root and check the returned public agent name, derived from the package name. Package updates retain their distribution name. New installations use version:0. Selection never starts, stops or modifies existing work or data.', {
        id: {type: 'string', description: 'Stable local selection ID. For a new selection, use a short stable name or its first installation root; updates retain the inspected ID.'},
        version: {type: 'integer', minimum: 0, description: 'Expected version returned by inspection or prior selection; 0 creates a selection.'},
        root: {description: 'Retained content/package root, exact accepted prepared root to also expose its capabilities, or null to remove the selection.'},
      }, ['id', 'version', 'root'], async args => {
        if (args.root !== null && typeof args.root !== 'string') throw new Error('Selection root must be an installation address or null')
        const previous = machine.selections.find(item => item.id === args.id)
        if (previous?.preparation) authorized(previous.preparation)
        if (args.root !== null && machine.installations.some(item => item.root === args.root)) authorized(args.root)
        const selection = await machine.selectInstallation(args.id as string, args.version as number, args.root)
        const agents = Object.keys(machine.installations.find(item => item.root === selection.preparation)?.agents ?? {})
        return {...selection, agents}
      }),
      binding('check_installation', 'Check the exact proposed install_agent selection without changing membership. Packages declaring agents require an accepted prepared root; updates keep the distribution name and the current selection version (0 for a new ID). Returns selection: the unchanged {id, version, root} arguments to install; recorded: its selected content root and optional preparation; and agents: the public agent names it would list, or [] for library/data content. Use this receipt to verify that the intended agent will be installed. No work is started and no selection is changed.', {
        id: {type: 'string', description: 'Stable local selection ID, as for install_agent.'},
        version: {type: 'integer', minimum: 0, description: 'Expected current version of that selection; 0 for a selection that does not exist yet.'},
        root: {type: 'string', description: 'Retained content/package root or exact accepted prepared root, copied unchanged from its receipt.'},
      }, ['id', 'version', 'root'], async args => {
        if (machine.installations.some(item => item.root === args.root)) authorized(args.root as string)
        const checked = await machine.checkInstallation(args.id as string, args.version as number, args.root as string)
        const agents = Object.keys(machine.installations.find(item => item.root === checked.preparation)?.agents ?? {})
        // The receipt of an installation names the content root as root. A
        // selection to report is the checked arguments, so they are returned
        // apart from what would be recorded and cannot be confused with it.
        return {selection: {id: args.id as string, version: args.version as number, root: args.root as string},
          recorded: {root: checked.root, ...(checked.preparation === undefined ? {} : {preparation: checked.preparation})}, agents, installed: false}
      }),
      binding('start_agent', 'Start an export from a built composition or exact prepared root as separate bounded work. Resource binding is recorded before execution; no installation in Agents is required or created. Returns the prepared root and execution receipt immediately. Inspect that executionId for its result; admission does not mean the application has finished or passed verification. Do not start another invocation merely to wait for this one. Set open:true to expose this instance in the sidebar; it remains independently inspectable after completion.', {
        root: { type: 'string' }, entry: { type: 'string' }, permissions: permissionSchema,
        agent: {type: 'string', description: 'Public manifest agent ID for this opening. Its declared entry must match entry. Omit when exactly one agent declares this entry, or when testing a technical export without an agent declaration.'},
        open: {type: 'boolean', description: 'Open this instance in the shared UI, independently of installation. Defaults to false for execution-only calls. Conversation support comes from the export; finite work is inspectable in Activity.'},
        input: { description: 'Invocation argument: pass the actual JSON value matching the export input schema. Do not stringify an object. Omit only when the export accepts no argument.' },
      }, ['root', 'entry'], async (args, call) => {
        const root = await prepare(args.root as string, args.permissions as readonly string[] | undefined)
        const declarations = machine.installations.find(item => item.root === root)!.agents
        const matches = Object.entries(declarations).filter(([id, agent]) => agent.entry === args.entry && (args.agent === undefined || id === args.agent))
        if (args.agent !== undefined && matches.length !== 1 || matches.length > 1) throw new Error('Choose the public manifest agent ID whose declared entry matches this invocation')
        const origin = matches.length ? {preparation: reference(root), agent: matches[0]![0]} : undefined
        const { timeout, ...budget } = limits
        const requestId = `${args.open === true ? 'instance' : 'agent'}:${address(call.id).slice(7)}`
        // A lost acknowledgement can read its already accepted invocation after
        // the caller ends. Creating new work still requires an active call.
        const authority = await access.authorize(root, args.entry as string, {kind: 'delegation', call: call.id},
          machine.queries.request(requestId) === undefined)
        const executionId = await machine.invoke(root, args.entry as string, args.input,
          { ...budget, deadline: clock.now() + timeout }, requestId, origin)
        return { root, compositionRoot: authorized(root).composition.$ref, ...packageInfo(root), executionId, authority,
          ...(args.open === true ? {instanceId: executionId} : {}) }
      }),
      binding('inspect_agent', 'Inspect an installation for retained sources/resources, a started execution for recorded tests, or your own child execution for its recorded work. Execution inspection waits up to 30 seconds for active IO and releases its slot for queued work. Reading never restarts work. Preserve the inspected identity across pages and follow cursor while more is true. A receipt, partial evidence page or implementation summary alone cannot certify the candidate; compare actual outcomes against the specific requirement.', {
        target: { type: 'string', description: 'Copy an exact prepared root, executionId from start_agent/endpoint receipt, or calls[].childId from an inspection. A content/build/package root lists its already accepted preparations, or shows its retained sources when none exists, without preparing or starting anything. IDs are opaque: never reconstruct them. Descendants of an authorized invocation and your own direct children are inspectable. Your current routine, its parent and sibling workers are not child-inspection targets; their IDs in execution feedback identify provenance, not inspection grants. Use supplied reports and your own Tool results. Prepared artifact grants must remain within the development grant. A retained directory root, as import_directory returns and a service program names, lists its files with sizes and SHA-256 digests.' },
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
            bindings: installation.installation.bindings.map(({id, version, kind, delegation}) => ({id, version, kind,
              ...(delegation === undefined ? {} : {delegation})})),
            selections: machine.selections.filter(item => item.preparation === installation.root),
            ...(installation.available ? {} : { reason: installation.reason }),
            ...compositionEvidence(source, ref => graph.memory.get(ref)) }
        }
        if (String(args.target).startsWith('sha256:')) {
          const target = reference(args.target as string).$ref
          const matches = machine.installations.filter(item => (item.installation.composition.$ref === target || item.installation.package?.$ref === target)
            && item.installation.permissions.every(id => grants.includes(id)))
          if (!matches.length) {
            // A build root that nobody prepared is still readable composition content:
            // an observer without authoring Tools reads the candidate's sources here.
            // Reading binds nothing and grants nothing.
            const bytes = await machine.export(target).catch(() => undefined)
            const retained = bytes ? (() => { try { return importBundle(bytes) } catch { return undefined } })() : undefined
            const composition = retained ? (() => { try {
              const read = (ref: string) => retained.memory.get(ref), content = packageContent(read, retained.root)
              return {...content, source: readComposition(read, content.root)}
            } catch { return undefined } })() : undefined
            const source = composition?.source
            // A service's program root is a retained directory. An observer asked
            // for it to compare what runs with the files it had read, and was
            // refused; its files are listed with their digests instead.
            const snapshot = bytes && !source ? (() => { try { return readDirectory(bytes).directory } catch { return undefined } })() : undefined
            if (snapshot) {
              const files: {path: string; bytes: number; sha256: string}[] = []
              const walk = (directory: Directory, prefix: string) => {
                for (const child of directory.children) {
                  if (child.value.type === 'directory') { walk(child.value, prefix + child.name + '/'); continue }
                  const data = Buffer.from(child.value.blob, 'base64')
                  files.push({path: prefix + child.name, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex')})
                }
              }
              walk(snapshot, '')
              return {directoryRoot: target, files,
                notice: 'This root is a retained directory snapshot, as import_directory returns and a service program names. Each file is listed with its size and SHA-256 digest; compare them with the workspace files. Nothing is bound, installed or started.'}
            }
            if (!source) {
              // An observer copied the routine-graph prefix of an export target or
              // permission (`sha256:…/name`) as if it were a root; name the roots.
              const owners = machine.installations.filter(item => item.installation.exports.some(entry => entry.target.startsWith(target + '/'))
                && item.installation.permissions.every(id => grants.includes(id)))
              throw new Error('No authorized preparation matches this exact address, and it is not a retained composition root. '
                + (owners.length ? `It is the routine graph of export targets such as ${owners[0]!.installation.exports[0]!.target}; inspect the prepared root instead: ${owners.map(item => item.root).join(', ')}. `
                  : 'If it is a build root, prepare_agent or start_agent can bind it. If you intended a prepared root, copy it unchanged from the receipt. ')
                + 'Inspection never prepares content or selects a similar address.')
            }
            return {contentRoot: target, compositionRoot: composition!.root,
              ...(composition!.package ? {package: {root: target, ...composition!.package}} : {}),
              preparations: [], cursor: 0, more: false, ...compositionEvidence(source, ref => retained!.memory.get(ref)),
              notice: 'This content root has no accepted preparation. Its sources are shown as retained; nothing is bound, installed or started.'}
          }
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
        let caller: Awaited<ReturnType<DevelopmentAccess['queries']['atCall']>> | undefined
        try { caller = await machine.queries.atCall(call.id) } catch { /* A direct host invocation may have no recorded caller. */ }
        if (caller?.calls.some(item => item.childId === execution.id)) {
          // Ownership permits the same complete Tool evidence as an authorized
          // invocation. A file read or nested inspection can be the observation
          // itself; its name is not a reason to hide its arguments and result.
          const view = await machine.observe(execution.id, {signal: call.signal,
            details: {exclude: ['generate', 'classify']},
            ...(args.after === undefined ? {} : {after: args.after as number})})
          return args.evidence !== false ? present(view) : view
        }
        const origin = machine.executionOrigin(rootExecution.id)
        const original = retainedExports(machine.installations, {...rootExecution, ...(origin === undefined ? {} : {origin})})
        if (!original.length) throw new Error('Execution is not an owned child or an invocation of a prepared export. Inspection did not start or change work. Use a prepared root or the exact executionId from an authorized start receipt. Your current execution, parent and sibling IDs in feedback are provenance, not inspection authority; use the supplied report and your recorded Tool results instead.')
        const permitted = original.filter(({prepared}) => prepared.installation.permissions.every(id => grants.includes(id)))
        if (!permitted.length) throw new Error('The execution\'s original preparation is outside the development grant. Use get_machine for current public activity; a matching callable in another preparation does not grant inspection.')
        const view = await machine.observe(execution.id, { signal: call.signal, wait: 30000, details: {exclude: ['generate', 'classify']},
          ...(args.after === undefined ? {} : { after: args.after as number }) })
        const roots = [...new Set(permitted.map(item => item.prepared.root))]
        return {...(roots.length === 1 ? {root: roots[0]!} : {preparations: roots}), ...(args.evidence !== false ? present(view) : view)}
      }),
    ])
  }

  // Constructor inputs are immutable content, not another grant selection.
  async retain(content: Pick<Machine, 'value' | 'admit' | 'installations'>): Promise<void> {
    const memory = new Memory(), roots: ReturnType<typeof reference>[] = []
    const capture = (owner: Development) => {
      const version = memory.put(owner.configuration)
      roots.push(reference(version))
      if (owner.#files) roots.push(reference(memory.put({version, files: owner.#files.version})))
    }
    capture(this)
    const read = async (id: string) => content.value(id).catch(error => {
      if (error instanceof Error && error.message.startsWith('Unknown value')) return undefined
      throw error
    })
    const expected = new Map(content.installations.flatMap(item => item.installation.bindings)
      .filter(target => developmentNames.includes(target.id)).map(target => [address(target), target]))
    for (const [key, target] of expected) {
      if (this.bindings.some(binding => address(targetOf(binding)) === key)) continue
      let data = await read(target.version)
      if (isObject(data) && hasKeys(data, ['version', 'files']) && typeof data.version === 'string'
        && data.files === this.#files?.version) data = await read(data.version)
      if (!isObject(data) || !hasKeys(data, ['implementation', 'grants', 'limits', 'defaults'])
        || data.implementation !== 'development-v1' || !Array.isArray(data.grants) || !Array.isArray(data.defaults)
        || data.grants.some(id => typeof id !== 'string' || !this.configuration.grants.includes(id))
        || data.defaults.some(id => typeof id !== 'string' || !(data.grants as readonly Json[]).includes(id))
        || !isObject(data.limits)) continue
      let owner: Development
      try {owner = new Development(this.#machine, data.grants as string[],
        data.limits as Development['configuration']['limits'], this.#clock, data.defaults as string[], this.#files)}
      catch {continue}
      const binding = owner.bindings.find(binding => address(targetOf(binding)) === key)
      if (!binding) continue
      this.#restored.set(key, binding)
      capture(owner)
    }
    await content.admit(exportBundle(memory, memory.put([...new Map(roots.map(root => [root.$ref, root])).values()])))
  }

  resources(resources: readonly Binding[], expected: readonly Target[] = []): readonly Binding[] {
    const selected = new Map(expected.map(target => [target.id, target]))
    return resources.map(binding => {
      const target = selected.get(binding.id)
      return target ? this.#restored.get(address(target)) ?? binding : binding
    })
  }
}

// This is the actual injected object, not a type assertion over owner access.
// Authoring has no close, reconciliation, arbitrary start or input authority.
export function developmentAccess(machine: Machine): DevelopmentAccess {
  return Object.freeze({
    get installations() { return machine.installations },
    get selections() { return machine.selections },
    selectInstallation: machine.selectInstallation.bind(machine),
    checkInstallation: machine.checkInstallation.bind(machine),
    admit: machine.admit.bind(machine), prepare: machine.prepare.bind(machine),
    export: machine.export.bind(machine), invoke: machine.invoke.bind(machine),
    inspect: machine.inspect.bind(machine), observe: machine.queries.observe,
    queries: Object.freeze({atCall: machine.queries.atCall, request: machine.queries.request}),
    executionOrigin: machine.executionOrigin.bind(machine),
  })
}
