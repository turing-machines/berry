import {invoke} from '../machine/control/invoke.ts'
import {toolNames, nextNames, connection, connectionPresentation, continuation} from './links.ts'
import {presentCalls} from './presentation.ts'
import {CodeRoutine} from './code.ts'
import {callProtocol} from '../machine/control/call.ts'
import { compare } from '../utils/string.ts'
import { address, encode, immutable, type Json } from '../machine/memory/value.ts'
import { targetOf, type Binding, type Step, type StepInput } from '../machine/control/step.ts'
import type { CodeRuntime } from '../machine/code.ts'
import type { Target } from '../machine/control/call.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {modelExecution} from '../machine/models/resource.ts'
import type { RoutineDefinition } from './definition.ts'
import { ModelRoutine } from './model.ts'
import {ModelSessionRoutine, modelSessionConnections, validateModelSessionRoutine} from './model-session.ts'
import {contextManagement, type ContextManagement, type ContextPolicy} from '../machine/context/policy.ts'
import { resolveName } from './names.ts'
import type { CompiledSource } from './compile.ts'
import type { Content } from '../machine/content.ts'
import {catalogTools, type Dependency} from './content.ts'
import {availableTools} from './tools.ts'
import { UnavailableBinding, UnavailableResource } from '../machine/control/bindings.ts'
import { generationFeedbackPolicy } from './retry.ts'
import {resourceRetryPolicy} from '../machine/control/retry.ts'
import { renderTemplate } from '../utils/template.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import {GenerationConfiguration} from '../machine/models/configuration.ts'
import {nativeFormat} from './format.ts'
import {InstructionTemplate} from './template.ts'
import {isObject} from '../utils/object.ts'
import type {InstallationConnections} from '../machine/installations.ts'
import {joinOptional, type Optional} from '../machine/permissions.ts'

export type BoundRoutine = Readonly<{ binding: Binding; permissions: readonly string[] }>
export type ImportedBinding = Readonly<{target: Target; permissions: readonly string[]; source?: RoutineDefinition; optional?: Optional}>

export function composeRoutines(management: ContextManagement, definitions: readonly RoutineDefinition[], catalog: ModelCatalog,
  bindings: readonly Binding[], permissions: readonly string[], context: ReadonlyMap<string, ContextPolicy> = new Map(), scoped = false,
  imports: ReadonlyMap<string, ImportedBinding> = new Map(), code?: CodeRuntime,
  content?: Readonly<{ reader: Content; sources: ReadonlyMap<string, CompiledSource>; interfaces: ReadonlyMap<string, readonly Dependency[]>; readers: ReadonlySet<string> }>,
  environment: ReadonlyMap<string, string> = new Map(), captured?: Json, connections?: InstallationConnections, retainedTargets: readonly Target[] = []): Readonly<{
    routines: readonly BoundRoutine[]; bindings: readonly Binding[]; interfaces: ReadonlyMap<string, readonly Dependency[]>; readers: ReadonlySet<string>; capture: Json; dependencies: readonly Binding[]; targets: readonly Target[]
    optional: ReadonlyMap<string, Optional>
  }> {
  management = contextManagement(management)
  if (!definitions.length && !content) throw new Error('Composition requires at least one routine')
  if (bindings.some(binding => !('tool' in binding))) throw new Error('External steps require explicit imported exports and permissions')
  const declared = new Set(definitions.map(source => source.definition.name))
  const external = [...catalog.bindings, ...bindings].filter(binding => !declared.has(binding.id) && !imports.has(binding.id))
  const descriptions = retainedTargets.filter(target => target.kind === 'tool' && permissions.includes(target.id) && !declared.has(target.id) && !imports.has(target.id))
  const targets = new Map(descriptions.map(target => [target.id, immutable(target)]))
  for (const binding of external) targets.set(binding.id, immutable(targetOf(binding)))
  const externalNames = new Map(Object.entries(connections ?? {}))
  if (new Set(external.map(binding => binding.id)).size !== external.length) throw new Error('Duplicate external binding ID')
  for (const [name, id] of externalNames) {
    const target = targets.get(id)
    if (!target || target.kind !== 'tool') throw new UnavailableResource('Selected external connection is unavailable: ' + id)
    targets.set(name, target)
  }
  for (const [name, imported] of imports) {
    targets.set(name, immutable(imported.target))
  }
  const sources = [...definitions].map(immutable).sort((a, b) => compare(a.definition.name, b.definition.name))
  const grants = new Set(permissions)
  if (grants.size !== permissions.length) throw new Error('Duplicate composition permissions')
  const retainedRoutine = (source: RoutineDefinition) => isObject(captured) && Array.isArray(captured.routines)
    ? captured.routines.find(item => isObject(item) && address(item.source) === address(source)) : undefined
  const models = new Map(sources.flatMap(source => {
    if (!('model' in source)) return []
    const needs = {tools: source.tools.length > 0, structured_output: source.definition.output !== undefined}
    const retained = retainedRoutine(source)
    const original = isObject(retained) && isObject(retained.model) && typeof retained.model.connection === 'string'
      ? retained.model.connection : undefined
    const allowed = original === undefined ? grants : new Set(grants.has(original) ? [original] : [])
    const model = source.model.select?.interaction === 'session'
      ? catalog.resolve(source.model, {...needs, operation: 'generation', interaction: 'session'}, allowed)
      : source.model.provider ? catalog.resolve(source.model, {...needs, interaction: 'any'}, allowed)
      : catalog.resolve(source.model, needs, allowed)
    return [[source.definition.name, model] as const]
  }))
  const offeredNames = (source: RoutineDefinition) => toolNames(source).filter(name => {
    const binding = external.find(binding => binding.id === (externalNames.get(name) ?? name))
    return !binding || !('tool' in binding) || !binding.tool.catalog
  })
  const available = availableTools(bindings)
  // A listed optional tool may also be a model operation, such as image generation.
  const listedAvailable = availableTools([...bindings, ...catalog.bindings])
  // Supplied Tools within this preparation's grants, for routines acting within any.
  const lent = bindings.map(binding => binding.id).filter(id => grants.has(id))
  const templates = new Map(sources.flatMap(source => 'model' in source ? [[source.definition.name, new InstructionTemplate(source.instructions)] as const] : []))
  const names = new Set(sources.map(source => source.definition.name))
  if (names.size !== sources.length || [...names].some(name => targets.has(name))) throw new Error('Duplicate routine or external binding ID')
  const policies = new Map(context)
  const readable = (source: RoutineDefinition): readonly string[] => {
    if (!content || ![...toolNames(source), ...nextNames(source.next)].includes('load')) return []
    const root = [...content.sources].find(([, value]) => value.source.definition.name === source.definition.name)?.[0]
    const pending = root ? [root] : [], visited = new Set<string>(), dependencies = new Set<string>()
    while (pending.length) {
      const ref = pending.pop()!
      if (visited.has(ref)) continue
      visited.add(ref)
      const value = content.sources.get(ref)
      if (value) {
        for (const id of toolNames(value.source)) dependencies.add(id)
        pending.push(...value.references.map(ref => ref.$ref))
      } else if (content.interfaces.has(ref)) {
        for (const dependency of content.interfaces.get(ref)!) {
          const name = [...imports].find(([, value]) => value.target.id === dependency.target.id)?.[0]
          if (!name) throw new Error('Referenced interface has no composed binding')
          dependencies.add(name)
        }
        // An imported interface is keyed by its already validated compiled source.
        pending.push(...(content.reader.get(ref) as CompiledSource).references.map(ref => ref.$ref))
      }
    }
    return [...dependencies]
  }
  const dependencies = (source: RoutineDefinition) => [...new Set([...toolNames(source), ...nextNames(source.next), ...readable(source),
    ...(templates.get(source.definition.name)?.dependencies ?? []),
    ...('configure' in source && source.configure ? [source.configure.routine] : []),
    ...('route' in source && source.route ? [source.route.routine] : []),
    ...('compaction' in source && source.compaction?.summary ? [source.compaction.summary] : [])])]
  for (const [name, policy] of policies) {
    if (!names.has(name) || typeof policy.version !== 'string' || !policy.version.trim() || typeof policy.select !== 'function') {
      throw new Error('Invalid routine context policy')
    }
  }
  if (environment.has('machine.models')) throw new Error('env.machine.models is supplied by the model catalog, not an environment override')
  if (environment.has('native.format')) throw new Error('env.native.format is supplied by the native implementation, not an environment override')
  if (environment.has('machine.tools')) throw new Error('env.machine.tools is supplied by accepted Tool definitions, not an environment override')
  const snapshot = new Map(environment)
  const nodes = sources.map(source => {
    const retained = retainedRoutine(source)
    if (captured !== undefined && !isObject(retained)) throw new UnavailableBinding('Retained native source does not match its construction')
    const held = isObject(retained) ? retained.environment ?? {} : undefined
    if (held !== undefined && (!isObject(held) || Object.values(held).some(value => typeof value !== 'string'))) throw new UnavailableBinding('Invalid retained native environment')
    for (const id of [...offeredNames(source), ...nextNames(source.next), ...readable(source)]) if (!names.has(id) && !targets.has(id)) throw new UnavailableResource(`ModelRoutine tool is unavailable: ${id}`)
    if ('code' in source) {
      if (!code) throw new UnavailableResource('JavaScript runtime is unavailable')
      if (policies.has(source.definition.name)) throw new Error('Generation context policy cannot be used for code')
      return {source, retained, model: undefined, configuration: undefined, environment: undefined,
        instructions: undefined, template: undefined, templateParts: undefined}
    }
    if (source.compaction && policies.has(source.definition.name)) throw new Error('A routine has one context policy')
    if (source.compaction?.summary) {
      const summary = sources.find(candidate => candidate.definition.name === source.compaction!.summary) ?? imports.get(source.compaction.summary)?.source
      if (!summary || !('model' in summary) || summary.model.select?.operation === 'classification' || summary.tools.length || summary.compaction || summary.port || summary.definition.input || summary.definition.output
        || policies.has(summary.definition.name)) throw new Error('Summary must name a plain text generation routine without tools or context policy')
    }
    const model = models.get(source.definition.name)!
    if ('session' in model) validateModelSessionRoutine(source, model.descriptor, toolNames(source).map(name => connection(source, name)))
    if ('session' in model && (templates.get(source.definition.name)!.paths.size || policies.has(source.definition.name)))
      throw new Error('The bounded session profile requires instructions resolved at preparation and provider-owned context without compaction')
    for (const id of 'session' in model ? modelSessionConnections(model.descriptor) : []) if (names.has(id) || imports.has(id) || targets.get(id)?.kind !== 'tool')
      throw new UnavailableBinding('Model session requires its granted external connection: ' + id)
    if (names.has(model.descriptor.connection) || imports.has(model.descriptor.connection)) throw new UnavailableBinding('Selected model resource collides with a local definition; use distinct explicit names')
    if (source.configure && (!('generation' in model) || !names.has(source.configure.routine) && !imports.get(source.configure.routine)?.source)) {
      throw new Error('Generation configuration requires a bound routine')
    }
    const configuration = source.configure && 'generation' in model
      ? new GenerationConfiguration(catalog, source.model, model, source.configure.fields, grants) : undefined
    if ('classification' in model) {
      if (policies.has(source.definition.name)) throw new Error('Generation context policy cannot be used for classification')
      if (source.tools.length || source.port?.input || source.conversation || source.compaction || source.definition.output === undefined) {
        throw new Error('Classification requires an output schema without generation tools, an input port or context policy')
      }
    }
    const template = templates.get(source.definition.name)!, parts = template.parts
    for (const id of template.dependencies) if (names.has(id) || imports.has(id) || targets.get(id)?.kind !== 'tool')
      throw new UnavailableBinding('Runtime template requires its granted external reader: ' + id)
    if (!snapshot.has('machine.models') && parts.some(part => typeof part !== 'string' && part.key === 'env.machine.models')) {
      snapshot.set('machine.models', encode(catalog.summarize(grants)))
    }
    if (!snapshot.has('native.format') && parts.some(part => typeof part !== 'string' && part.key === 'env.native.format')) snapshot.set('native.format', nativeFormat())
    if (!snapshot.has('machine.tools') && parts.some(part => typeof part !== 'string' && part.key === 'env.machine.tools')) {
      snapshot.set('machine.tools', encode(bindings.filter(binding => grants.has(binding.id)).map(binding => {
        const target = targetOf(binding)
        return {id: target.id, definition: target.definition, ...(target.port ? {port: target.port} : {})}
      })))
    }
    let instructions: string, templateParts: ReturnType<InstructionTemplate['bind']>
    const selectedEnvironment = new Map(snapshot)
    // Catalog descriptions and authoring guidance are captured prompt data.
    // Host platform/workspace must still reproduce their original values.
    // Source admission, executable dependencies and the complete reconstructed
    // Target enforce support; prose equality is not a language version gate.
    for (const key of ['machine.tools', 'machine.models', 'native.format'])
      if (isObject(held) && typeof held[key] === 'string') selectedEnvironment.set(key, held[key])
    try {
      templateParts = template.bind(selectedEnvironment)
      instructions = renderTemplate(templateParts, new Map([...template.paths.keys()].map(path => [path, '{{ ' + path + ' }}'])), bundleLimits.bytes)
    }
    catch (error) { throw new UnavailableBinding(`${source.definition.name}: ${error instanceof Error ? error.message : 'Invalid environment'}`) }
    const used = Object.fromEntries(parts.flatMap(part => typeof part === 'string' || !part.key.startsWith('env.') ? [] : [[part.key.slice(4), selectedEnvironment.get(part.key.slice(4))!]]))
    return { source, retained, model, instructions, environment: used, configuration, ...(template.paths.size ? {template, templateParts} : {}) }
  })
  const byName = new Map(nodes.map(node => [node.source.definition.name, node]))
  const declaresTools = (node: typeof nodes[number]) => !!node.model && toolNames(node.source).length > 0
  // A model routine that declares tools may also use its listed permissions;
  // code, and a model routine that declares none, act within any Tool their
  // preparation was granted, or within a listed selection. These declarations
  // are content, so the machine's current Tools are matched at admission.
  const declaredOptional = (node: typeof nodes[number]): Optional => declaresTools(node) ? {listed: node.source.permissions ?? [], granted: false}
    : !node.model || !('classification' in node.model) && node.model.descriptor.tools
      ? node.source.permissions ? {listed: node.source.permissions.filter(id => grants.has(id)), granted: false} : {listed: [], granted: true}
      : {listed: [], granted: false}
  const optional = new Map<string, Optional>()
  const required = new Map<string, readonly string[]>()
  const transferred = new Map(sources.map(source => [source.definition.name,
    [...new Set(nextNames(source.next))].filter(name => targets.get(name)?.kind === 'tool')]))
  const requiredOperations = new Map<string, readonly string[]>()
  for (const node of nodes) {
    // A preparation pins what its content depends on. Earlier preparations also
    // captured the Tools present then; reopening keeps that exact construction.
    const heldPermissions = isObject(node.retained) ? node.retained.permissions : undefined
    if (heldPermissions !== undefined && (!Array.isArray(heldPermissions) || heldPermissions.some(id => typeof id !== 'string')
      || new Set(heldPermissions).size !== heldPermissions.length)) throw new UnavailableBinding('Invalid retained native permissions')
    const needed = new Set<string>(heldPermissions as readonly string[] | undefined), operations = new Set<string>()
    const declared: Optional[] = []
    const visited = new Set<string>()
    const pending = [node.source.definition.name]
    while (pending.length) {
      const name = pending.pop()!
      if (visited.has(name)) continue
      visited.add(name)
      const current = byName.get(name)!
      declared.push(declaredOptional(current))
      if (current.model) needed.add(current.model.descriptor.connection)
      if (current.model && 'session' in current.model) for (const id of modelSessionConnections(current.model.descriptor)) needed.add(id)
      for (const id of current.configuration?.connections ?? []) needed.add(id)
      for (const target of transferred.get(name)!) operations.add(name + ':' + target)
      for (const id of dependencies(current.source)) {
        const imported = imports.get(id)
        if (imported) {
          for (const permission of [imported.target.id, ...imported.permissions]) needed.add(permission)
          declared.push(imported.optional ?? {listed: [], granted: false})
        } else needed.add(externalNames.get(id) ?? id)
        if (byName.has(id)) pending.push(id)
      }
    }
    for (const id of needed) if (!grants.has(id)) throw new UnavailableBinding(`ModelRoutine dependency is not granted: ${id}`)
    const selection = declaresTools(node) ? undefined : node.source.permissions
    const externalTools = new Set(bindings.map(binding => binding.id))
    required.set(node.source.definition.name, Object.freeze([...needed].filter(id =>
      selection === undefined || !externalTools.has(id) || selection.includes(id)).sort()))
    requiredOperations.set(node.source.definition.name, [...operations].sort())
    // A listed selection on code or a tool-less routine bounds everything it calls.
    const joined = joinOptional(declared)
    optional.set(node.source.definition.name, selection === undefined ? joined : {listed: joined.listed.filter(id => selection.includes(id)), granted: false})
  }
  const referenced = new Set(nodes.flatMap(node => [...(node.model ? [node.model.descriptor.connection] : []),
    ...(node.model && 'session' in node.model ? modelSessionConnections(node.model.descriptor) : []),
    ...(node.configuration?.connections ?? []), ...dependencies(node.source)]))
  // A model connection is bound by its connection ID. A reopened construction
  // keeps the description it was accepted with, so a refreshed catalog entry (a
  // new context length, say) neither renames its routines nor strands their
  // conversations, while requests use the connection's current description.
  const connectionIds = new Set([...models.values()].map(model => model.descriptor.connection))
  const accepted = new Map((isObject(captured) && Array.isArray(captured.tools) ? captured.tools : []).flatMap(item =>
    isObject(item) && typeof item.id === 'string' && connectionIds.has(item.id) ? [[item.id, item as Target] as const] : []))
  const described = ({model, retained}: typeof nodes[number]): Readonly<{model: Json; settings: Json}> =>
    isObject(retained) && isObject(retained.model) && retained.model.connection === model!.descriptor.connection
      ? {model: retained.model as Json, settings: retained.settings as Json} : {model: modelExecution(model!.descriptor), settings: model!.settings}
  const composition = immutable({ implementation: 'routine-v1', connections: 'values-and-calls-v1', calls: callProtocol,
    authority: 'workflow',
    catalogs: 'direct-tools-v1',
    context: management,
    retry: resourceRetryPolicy,
    feedback: generationFeedbackPolicy,
    ...(content ? { content: content.reader.root } : {}),
    routines: nodes.map(node => {
      const { source, model, environment, configuration, template } = node
      return { source, ...(model ? described(node) : { runtime: code!.version }),
        ...(template ? {templates: 'singular-jsonpath'} : {}),
        ...(configuration ? {configuration: configuration.snapshot} : {}),
        ...(environment && Object.keys(environment).length ? { environment } : {}),
        permissions: required.get(source.definition.name)!,
        ...(policies.has(source.definition.name) ? { context: { version: policies.get(source.definition.name)!.version } } : {}) }
    }),
    tools: [...new Map([...targets].filter(([name]) => referenced.has(name)).map(([, target]) => [target.id, accepted.get(target.id) ?? target])).values()]
      .sort((a, b) => compare(a.id, b.id)),
    ...(connections ? {externalConnections: immutable(connections)} : {}),
    ...(imports.size ? { imports: [...imports].map(([name, item]) => ({ name, target: item.target, permissions: item.permissions }))
      .sort((a, b) => compare(a.name, b.name)) } : {}),
  })
  const version = address(composition)
  const identity = (name: string): string => imports.get(name)?.target.id ?? (scoped && names.has(name) ? `${version}/${name}` : externalNames.get(name) ?? name)
  const operationId = (key: string) => `${version}/call/${key}`
  const granted = (name: string): readonly string[] => imports.get(name)?.permissions ?? [...(required.get(name) ?? []).map(id => names.has(id) ? identity(id) : id),
    ...(requiredOperations.get(name) ?? []).map(operationId)]
  for (const source of sources) targets.set(source.definition.name, immutable({ id: identity(source.definition.name),
    version, kind: 'step', definition: source.definition,
    ...(source.port === undefined ? {} : { port: source.port }) } satisfies Target))
  const operations = new Map<string, Binding>()
  for (const source of sources) {
    for (const name of offeredNames(source)) if (connection(source, name).output && !targets.get(name)?.port?.output) {
      throw new UnavailableBinding('Connected dependency has no output port: ' + name)
    }
    const output = typeof source.next === 'object' && source.next.output
    for (const name of nextNames(source.next)) {
      const target = targets.get(name)!
      if (output && target.kind !== 'tool') throw new Error('A routine transfer shares the existing endpoint; output belongs only to a Tool call connection')
      if (output && !target.port?.output) throw new UnavailableBinding('Connected dependency has no output port: ' + name)
      if (target.kind === 'tool') {
        const key = source.definition.name + ':' + name
        operations.set(key, {id: operationId(key), version, definition: target.definition,
          ...(output ? {port: source.port!} : {}),
          step: input => invoke(input, {target, permissions: granted(name),
            ...(input.input === undefined ? {} : {args: input.input}), ...(output ? {output: true} : {})})})
      }
    }
  }
  // A composed reader returns an exact known read on every successful terminal
  // path. Local returns and non-read exits invalidate the proof. Cycles are safe:
  // they either reach a read, keep executing within the budget, or fail.
  const readers = new Set(content?.readers)
  const candidates = new Set(sources.filter(source => source.next && !(typeof source.next === 'object'
    && source.next.cases && Object.values(source.next.cases).includes(null))).map(source => source.definition.name))
  for (let changed = true; changed;) {
    changed = false
    for (const name of candidates) if (nextNames(byName.get(name)!.source.next).some(target =>
      !readers.has(targets.get(target)!.id) && !candidates.has(target))) {
      candidates.delete(name)
      changed = true
    }
  }
  for (const name of candidates) readers.add(targets.get(name)!.id)
  const interfaces = new Map(content?.interfaces)
  for (const [ref, value] of content?.sources ?? []) {
    const tools = toolNames(value.source).map(id => {
      const target = targets.get(id)
      if (!target) throw new UnavailableResource(`Content tool is unavailable: ${id}`)
      return { target, permissions: granted(id), ...connection(value.source, id) }
    })
    if (interfaces.has(ref) && address(interfaces.get(ref)) !== address(tools)) throw new Error('Ambiguous content interface')
    interfaces.set(ref, tools)
  }
  const presentation = content ? { content: content.reader, interfaces, readers } : undefined
  const transfer = (source: RoutineDefinition) => (input: Json | undefined, output: Json): Step['next'] => {
    const route = continuation(source.next!, input, output)
    if (!route) return undefined
    const target = targets.get(route.name)
    if (!target) throw new Error('Continuation target is unavailable')
    const adapter = operations.get(source.definition.name + ':' + route.name)
    return {target: adapter ? targetOf(adapter) : target, args: route.args,
      permissions: granted(adapter ? source.definition.name : route.name)}
  }
  // A model is offered what its routine declares: a declared supplier adds its
  // current catalog entries, a listed permission its granted optional tool.
  // Other authority stays out of the model's request.
  const suppliersOf = (source: RoutineDefinition) => {
    const model = models.get(source.definition.name)
    return 'model' in source && toolNames(source).length
      ? new Set([...toolNames(source).map(name => targets.get(externalNames.get(name) ?? name)?.id ?? name), ...source.permissions ?? [],
        ...model && 'session' in model ? modelSessionConnections(model.descriptor) : []]) : undefined
  }
  // Everything a routine can ever be offered: a model that declares tools adds
  // the tools of content it can load; others add their optional permissions.
  // Readers of machine metadata present only these as callable.
  const offers = (node: typeof nodes[number]): readonly string[] => {
    const suppliers = suppliersOf(node.source), rule = declaredOptional(node)
    return [...new Set(suppliers ? [...suppliers, ...toolNames(node.source).includes('load') ? [...interfaces.values()].flat().map(item => item.target.id) : []]
      : [...offeredNames(node.source).map(name => targets.get(name)!.id), ...rule.listed, ...rule.granted ? lent : []])].sort()
  }
  const routines = nodes.map(({ source, model, instructions, configuration, template, templateParts }): BoundRoutine => {
    const supplied = async (permissions: readonly string[], output = false, join = true, from = available) => (await from(permissions, output, join)).map(dependency => {
      const name = toolNames(source).find(name => targets.get(name)?.id === dependency.target.id)
      return name ? {...dependency, ...connection(source, name)} : dependency
    })
    const declared = new Map<string, Dependency>(offeredNames(source).map(name => [name,
      {target: targets.get(name)!, permissions: granted(name), ...connection(source, name)}]))
    const suppliers = suppliersOf(source)
    const declaredSupply = (permissions: readonly string[], output = false, join = true) =>
      suppliers ? supplied(permissions.filter(id => suppliers.has(id)), output, join, listedAvailable) : supplied(permissions, output, join)
    if ('code' in source) return new CodeRoutine(source, async input => {
      // The replay program and its callable vocabulary share one invocation
      // snapshot. Restart never resolves a recorded name against a new catalog.
      const saved = input.state as {catalogs: readonly Dependency[]; replay: Json} | null
      const catalogs = saved?.catalogs ?? catalogTools(await supplied(input.permissions ?? granted(source.definition.name), source.port?.output === true), declared)
      const offered = new Map<string, Dependency>([...declared, ...catalogs.map(dependency => [dependency.name!, dependency] as const)])
      const names = new Set(offered.keys()), aliases = new Map<string, string>()
      for (const name of names) {
        const short = name.split('.').at(-1)!
        try {if (resolveName(short, names, source.definition.name) === name) aliases.set(short, name)} catch { /* Keep ambiguous names qualified. */ }
      }
      const compiled = code!.compile(source.code, {tools: [...new Set([...names, ...aliases.keys()])],
        ...(source.next ? {continuation: true} : {}), ...(source.port ? {port: source.port} : {}),
        ...(source.catalog ? {catalog: [...offered].map(([name, dependency]) => ({...dependency.target.definition, name,
          binding: dependency.target.id, operation: dependency.operation ?? dependency.target.definition.name}))} : {}),
        ...(source.module === undefined ? {} : {module: source.module, modules: source.modules})})
      const step = await compiled({...input, state: saved?.replay ?? null})
      return {...step, state: {catalogs, replay: step.state} as Json, calls: step.calls.map(call => {
        if (typeof call.target !== 'string' || call.permissions !== undefined) throw new Error('Code must call an offered Tool without overriding its authority')
        const dependency = offered.get(aliases.get(call.target) ?? call.target)
        if (!dependency) throw new Error('Code Tool is outside its invocation catalog: ' + call.target)
        const {name: _name, operation: _operation, ...connection} = dependency
        return {...call, ...connection}
      })}
    }, identity(source.definition.name), version, granted(source.definition.name), source.next ? transfer(source) : undefined)
    if (!('model' in source) || !model) throw new Error('Invalid native routine implementation')
    if ('session' in model) return {permissions: granted(source.definition.name), binding: {
      id: identity(source.definition.name), version, definition: source.definition, ...(source.port ? {port: source.port} : {}),
      step: async (input: StepInput): Promise<Step> => {
        const saved = input.state as {catalogs: readonly Dependency[]; session: Json} | null
        const catalogs = saved?.catalogs ?? catalogTools(model.descriptor.tools ? await declaredSupply(input.permissions ?? granted(source.definition.name)) : [], declared)
        const routine = new ModelSessionRoutine(immutable({...source, instructions: instructions!}), model, composition,
          [...[...declared].map(([name, dependency]) => ({...dependency, name})), ...catalogs],
          granted(source.definition.name), identity(source.definition.name), targets.get(model.descriptor.connection)!, targets.get('machine.call.read')!, targets.get('machine.call.send')!, targets.get('machine.call.cancel'))
        const step = await ('step' in routine.binding ? routine.binding.step({...input, state: saved?.session ?? null}) : Promise.reject(new Error('Invalid session binding')))
        return {...step, state: {catalogs, session: step.state} as Json}
      },
    }}
    return new ModelRoutine(management, immutable({ ...source, instructions: instructions! }), model, composition,
    offeredNames(source).map(id => ({ target: targets.get(id)!, permissions: granted(id), ...connection(source, id), ...(imports.has(id) || externalNames.has(id) ? { name: id } : {}) })),
    granted(source.definition.name), policies.get(source.definition.name), source.compaction?.summary
      ? { target: targets.get(source.compaction.summary)!, permissions: granted(source.compaction.summary) } : undefined,
    identity(source.definition.name), presentation, source.next ? transfer(source) : undefined,
    configuration && source.configure ? {policy: configuration, dependency: {target: targets.get(source.configure.routine)!,
      permissions: granted(source.configure.routine)}} : undefined,
    template ? {definition: template, parts: templateParts!, readers: template.reads.map(read => ({target: targets.get(read.target)!, permissions: []}))} : undefined,
    source.next && nextNames(source.next).some(name => targets.get(name)!.kind === 'tool') ? 1 : 0,
    new Map(catalog.bindings.map(binding => [binding.id, targetOf(binding)])), 'generation' in model && model.descriptor.tools
      ? (permissions, output) => declaredSupply(permissions, output, false) : undefined,
    source.route ? {target: targets.get(source.route.routine)!, permissions: granted(source.route.routine)} : undefined)
  })
  const presented = routines.map((routine, index) => {
    const source = nodes[index]!.source
    const declarations = toolNames(source).flatMap(name => {
      const presentation = connectionPresentation(source, name)
      return presentation ? [{target: targets.get(name)!, presentation}] : []
    })
    if (!declarations.length) return routine
    if (!toolNames(source).includes("machine.ui.publish")) throw new Error("Connection presentation requires an explicit machine.ui.publish catalog grant")
    const capability=targets.get("machine.ui.publish")!,binding=external.find(binding=>address(targetOf(binding))===address(capability))
    const content=binding && 'tool' in binding ? binding.tool.content : undefined
    const catalogIndex=content?.get(content.root)
    if(!isObject(catalogIndex) || !Array.isArray(catalogIndex.formats))throw new Error('Connection presentation requires captured UI catalog documentation')
    const formats=catalogIndex.formats.map(item=>{
      if(!isObject(item) || typeof item.format!=='string' || !Array.isArray(item.catalogs))throw new Error('Invalid UI format documentation')
      return {format:item.format,catalogs:item.catalogs.map(catalog=>{
        if(!isObject(catalog) || typeof catalog.id!=='string' || typeof catalog.version!=='string')throw new Error('Invalid UI catalog identity')
        return {id:catalog.id,version:catalog.version}
      })}
    })
    return {permissions: routine.permissions, binding: presentCalls(routine.binding, declarations,capability,formats)}
  })
  // Control supplies the admitted grant; the preparation's pinned permissions
  // and the routine's declared optional ones bound it. Intersect at every native
  // boundary, including transfers, so a shared or imported worker cannot recover
  // rights removed by its caller. A delegate receives what its call names plus
  // its own optional permissions that the caller holds now.
  const matches = (rule: Optional, id: string) => rule.listed.includes(id) || rule.granted && lent.includes(id)
  const delegated = new Map<string, Optional>([...nodes.map(node => [identity(node.source.definition.name), optional.get(node.source.definition.name)!] as const),
    ...[...imports.values()].flatMap(item => item.optional === undefined ? [] : [[item.target.id, item.optional] as const])])
  const admitted = presented.map((routine, index) => {
    const binding = routine.binding
    if ('tool' in binding) return routine
    const source = nodes[index]!.source, rule = optional.get(source.definition.name)!, tools = offers(nodes[index]!)
    const admits = (id: string) => routine.permissions.includes(id) || matches(rule, id)
    // A direct host that supplies no grant lends the whole bound authority.
    const bound = [...new Set([...routine.permissions, ...[...lent, ...catalog.bindings.map(item => item.id)]
      .filter(id => grants.has(id) && matches(rule, id))])]
    const inputFor = <T extends StepInput>(input: T): T => ({...input, permissions: (input.permissions ?? bound).filter(admits)})
    return {...routine, binding: {...binding, tools,
      ...(binding.resume ? {resume: (input: Parameters<NonNullable<typeof binding.resume>>[0]) => binding.resume!(inputFor(input))} : {}),
      ...(binding.interrupt ? {interrupt: (input: Parameters<NonNullable<typeof binding.interrupt>>[0]) => binding.interrupt!(inputFor(input))} : {}),
      step: (input: StepInput): Step | Promise<Step> => {
        const current = inputFor(input)
        // A delegate's grant is a subset of the caller's, in the caller's order.
        const restrict = (permissions: readonly string[] | undefined, target: string | Target) => {
          const rule = delegated.get(typeof target === 'string' ? target : target.id)
          return current.permissions!.filter(id => (permissions ?? current.permissions!).includes(id) || rule !== undefined && matches(rule, id))
        }
        const finish = (step: Step): Step => ({...step, calls: step.calls.map(call => ({...call, permissions: restrict(call.permissions, call.target)})),
          ...(step.next ? {next: {...step.next, permissions: restrict(step.next.permissions, step.next.target)}} : {})})
        const step = binding.step(current)
        return step instanceof Promise ? step.then(finish) : finish(step)
      },
    }}
  })
  if (captured !== undefined && address(captured) !== version) {
    const changed = isObject(captured) && Array.isArray(captured.tools) ? captured.tools.find(item => {
      if (!isObject(item)) return false
      const current = composition.tools.find(target => target.id === item.id)
      return current === undefined || address(item) !== address(current)
    }) : undefined
    throw new UnavailableBinding(isObject(changed) && typeof changed.id === 'string'
      ? 'Installed resource is unavailable or changed: ' + changed.id
      : 'Retained native construction is unavailable or changed')
  }
  return Object.freeze({ routines: Object.freeze(admitted), bindings: Object.freeze([...admitted.map(routine => routine.binding), ...operations.values()]), interfaces, readers, capture: composition,
    dependencies: Object.freeze(external.filter(binding => composition.tools.some(target => address(target) === address(targetOf(binding))))),
    targets: Object.freeze(composition.tools), optional })
}
