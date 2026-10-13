import {address, encode, immutable, type Json} from '../machine/memory/value.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import type {Target} from '../machine/control/call.ts'
import {UnavailableBinding} from '../machine/control/bindings.ts'
import {validateDefinition, validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {isObject} from '../utils/object.ts'
import {compare} from '../utils/string.ts'
import {contentToolName, type Dependency} from './content.ts'
import {reference} from '../machine/memory/memory.ts'


// Preparation captures supplier authority. A read selects an exact immutable
// operation from its local catalog; the read receipt owns that contract across
// restart. Selection performs no network access and grants no new authority.
export function toolReader(tools: readonly Binding[], permissions: readonly string[], captures: ReadonlyMap<string, Json>) {
  const retained = [...captures.values()].filter(value => isObject(value)
    && value.implementation === 'tool-reader-v1' && value.authority === 'caller')
  if (retained.length > 1 || captures.size && !retained.length) throw new UnavailableBinding('Missing or ambiguous retained Tool reader construction')
  const available = new Map(tools.filter(binding => permissions.includes(binding.id)).map(binding => [binding.id, binding]))
  const targets = retained.length ? (retained[0] as {targets: readonly Target[]}).targets : [...available.values()].map(targetOf).sort((a, b) => compare(a.id, b.id))
  if (!Array.isArray(targets) || new Set(targets.map(target => target?.id)).size !== targets.length
    || targets.some(target => !target || target.kind !== 'tool' || target.selection !== undefined))
    throw new UnavailableBinding('Retained Tool reader requires its exact granted implementations')
  const changed = targets.find(target => !available.has(target.id) || address(targetOf(available.get(target.id)!)) !== address(target))
  if (changed) throw new UnavailableBinding('Retained Tool reader requires its exact granted implementations; supplier unavailable or changed: ' + changed.id)
  const catalogs = targets.filter(target => {const binding = available.get(target.id)!; return 'tool' in binding && binding.tool.catalog}).map(target => target.id)
  const values = new Map<string, Json>(), interfaces = new Map<string, readonly Dependency[]>(), selections = new Map<string, string>()
  const captureValue = (value: Json) => {value = immutable(value); const ref = address(value); values.set(ref, value); return ref}
  const callable = (target: Target, operation?: string) => {
    validateDefinition(target.definition)
    for (const asynchronous of [false, true]) for (const output of [false, true]) {
      if (output && !target.port?.output) continue
      const ref = captureValue({tool: target.id, version: target.version, name: contentToolName(target, asynchronous, output),
        async: asynchronous, ...(output ? {output: true} : {}), definition: encode(target.definition)})
      interfaces.set(ref, [{target, permissions: [], ...(asynchronous ? {async: true} : {}), ...(output ? {output: true} : {})}])
      selections.set(JSON.stringify([target.id, operation ?? null, asynchronous, output]), ref)
    }
  }
  for (const target of targets) {
    if (!catalogs.includes(target.id)) callable(target)
  }
  const refused = () => ({isError: true, content: {error: 'Tool operation is unavailable in the local catalog or outside the admitted workflow permissions. Loading cannot grant access.'}})
  const definition: ToolDefinition = immutable({name: 'load_tool', description: 'Load an exact Tool permitted by this workflow and the current call. Nested work inherits admitted permissions; restrictions only narrow them. Use an id from machine.catalog.read. A provider catalog returns a local page of operations: supply operation to load its callable business schema, or after for the next page. Loading performs no external IO and grants no access. Set output:true to forward a publishing Tool into this conversation (required for machine.ui.publish). Set async:true for background execution; a receipt-only batch waits silently for completion or new user input. Selected contracts remain exact in the recorded read; a later selection can see newly connected operations.',
    input: {type: 'object', properties: {id: {type: 'string'}, operation: {type: 'string'}, after: {type: 'integer', minimum: 0, maximum: 1024}, async: {type: 'boolean'}, output: {type: 'boolean'}}, required: ['id'], additionalProperties: false},
    output: {type: 'object'}})
  const capture = immutable({implementation: 'tool-reader-v1', authority: 'caller', targets, catalogs, definition, documents: [...values.keys()].map(reference)})
  if (retained.length && address(retained[0]) !== address(capture)) throw new UnavailableBinding('Retained Tool reader construction changed')
  const version = address(capture), binding: Binding = {id: `${version}/load_tool`, version, tool: {definition,
    execute: async (args, call) => {
      call.signal.throwIfAborted(); validateInput(definition, args)
      const {id, operation, after = 0, async: asynchronous = false, output = false} = args as {id: string; operation?: string; after?: number; async?: boolean; output?: boolean}
      if (!call.permissions?.includes(id)) return refused()
      if (catalogs.includes(id)) {
        const parent = available.get(id)!, catalog = 'tool' in parent && parent.tool.catalog
        if (!catalog) return refused()
        const entries = catalog.list()
        if (entries.length > 1024 || new Set(entries.map(entry => entry.name)).size !== entries.length) throw new Error('Invalid Tool catalog')
        if (operation === undefined && after % 16 === 0 && after < Math.max(1, entries.length)) {
          const value = immutable({tool: id, operations: entries.slice(after, after + 16).map(entry => ({name: entry.name,
            description: entry.definition.description.slice(0, 512)})), total: entries.length,
            ...(after + 16 < entries.length ? {after: after + 16} : {}),
            instruction: 'Use load_tool with this id and an exact operation name to read its original callable schema locally.'})
          return {isError: false, content: {address: address(value), value, retain: true}}
        }
        const entry = after === 0 ? entries.find(entry => entry.name === operation) : undefined
        if (!entry || output && !parent.port?.output) return refused()
        validateDefinition(entry.definition)
        const target = {...targetOf(parent), selection: entry.selection, definition: entry.definition}
        const value = immutable({tool: id, version: target.version, name: contentToolName(target, asynchronous, output),
          async: asynchronous, ...(output ? {output: true} : {}), definition: encode(entry.definition), selection: entry.selection})
        return {isError: false, content: {address: address(value), value, retain: true}}
      }
      const ref = after === 0 ? selections.get(JSON.stringify([id, operation ?? null, asynchronous, output])) : undefined
      return ref ? {isError: false, content: {address: ref, value: values.get(ref)!, retain: true}} : refused()
    }}}
  const select = (value: Json): readonly Dependency[] => {
    const known = interfaces.get(address(value))
    if (known) return known
    if (!isObject(value) || typeof value.tool !== 'string' || !catalogs.includes(value.tool)) throw new Error('Read is outside the captured supplier authority')
    if (!('selection' in value)) {
      if (!Array.isArray(value.operations) || !Number.isSafeInteger(value.total)) throw new Error('Invalid local catalog read')
      return []
    }
    if (typeof value.selection !== 'string' || !value.selection || value.selection.length > 4096 || typeof value.definition !== 'string' || typeof value.async !== 'boolean' || value.output !== undefined && value.output !== true) throw new Error('Invalid selected Tool read')
    const parent = targets.find(item => item.id === value.tool)!
    const target: Target = {...parent, selection: value.selection, definition: JSON.parse(value.definition)}
    if (value.version !== parent.version || value.definition !== encode(target.definition)
      || typeof value.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.name)
      || value.output && !target.port?.output) throw new Error('Selected Tool escaped its captured supplier authority')
    validateDefinition(target.definition)
    // Replay the name in this original completed read. Recomputing a provider
    // label would reinterpret retained calls when presentation changes.
    return [{target, name: value.name, permissions: [], ...(value.async ? {async: true} : {}), ...(value.output ? {output: true} : {})}]
  }
  const observe = (permissions: readonly string[], output = false): readonly Dependency[] => catalogs.filter(id => permissions.includes(id)).flatMap(id => {
    const parent = available.get(id)!, catalog = 'tool' in parent && parent.tool.catalog
    if (!catalog) return []
    const entries = catalog.list()
    if (entries.length > 1024 || new Set(entries.map(entry => entry.name)).size !== entries.length) throw new Error('Invalid Tool catalog')
    return entries.map(entry => {
      validateDefinition(entry.definition)
      const target = immutable({...targetOf(parent), selection: entry.selection, definition: entry.definition})
      // Discovery supplies contracts, not scheduling policy. Ordinary calls
      // join their batch; an authored/load_tool async connection is explicit.
      const connected = output && target.port?.output === true
      return {target, permissions: [], ...(connected ? {output: true} : {}), name: contentToolName(target, false, connected)}
    })
  })
  return {binding, capture, values, interfaces, selectors: catalogs.length ? new Map([[binding.id, select]]) : new Map(),
    ...(catalogs.length ? {catalogs: observe} : {}), permissions: targets.map(target => target.id)}
}
