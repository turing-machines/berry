import {address, encode, immutable, type Json} from '../machine/memory/value.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import type {Target} from '../machine/control/call.ts'
import {UnavailableBinding} from '../machine/control/bindings.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {isObject} from '../utils/object.ts'
import {compare} from '../utils/string.ts'
import {contentToolName, type Dependency} from './content.ts'
import {reference} from '../machine/memory/memory.ts'

// The accepted preparation supplies authority and exact implementations. This
// reader only exposes their interfaces through Native's existing content path;
// it never discovers a live binding, executes another Tool or grants access.
export function toolReader(tools: readonly Binding[], permissions: readonly string[], captures: ReadonlyMap<string, Json>) {
  const retained = [...captures.values()].filter(value => isObject(value)
    && value.implementation === 'tool-reader-v1' && value.authority === 'caller')
  if (retained.length > 1 || captures.size && !retained.length) throw new UnavailableBinding('Missing or ambiguous retained Tool reader construction')
  const available = new Map(tools.filter(binding => permissions.includes(binding.id)).map(binding => [binding.id, targetOf(binding)]))
  const targets = retained.length ? (retained[0] as {targets: readonly Target[]}).targets : [...available.values()].sort((a, b) => compare(a.id, b.id))
  if (!Array.isArray(targets) || new Set(targets.map(target => target?.id)).size !== targets.length
    || targets.some(target => !target || target.kind !== 'tool'))
    throw new UnavailableBinding('Retained Tool reader requires its exact granted implementations')
  const changed = targets.find(target => !available.has(target.id) || address(available.get(target.id)) !== address(target))
  if (changed) throw new UnavailableBinding('Retained Tool reader requires its exact granted implementations: ' + changed.id)
  const values = new Map<string, Json>(), interfaces = new Map<string, readonly Dependency[]>(), selections = new Map<string, string>()
  for (const target of targets) for (const asynchronous of [false, true]) for (const output of [false, true]) {
    if (output && !target.port?.output) continue
    // Foreign JSON Schema references are text, never edges in Berry's content graph.
    const value = immutable({tool: target.id, version: target.version, name: contentToolName(target, asynchronous, output),
      async: asynchronous, ...(output ? {output: true} : {}), definition: encode(target.definition)})
    const ref = address(value)
    values.set(ref, value)
    interfaces.set(ref, [{target, permissions: [], ...(asynchronous ? {async: true} : {}), ...(output ? {output: true} : {})}])
    selections.set(JSON.stringify([target.id, asynchronous, output]), ref)
  }
  const definition: ToolDefinition = immutable({name: 'load_tool', description: "Load the callable schema of one Tool permitted by the workflow and the current call. Nested work inherits the admitted permissions; explicit restrictions can only narrow them. Use an exact Tool id from machine.catalog.read. Loading does not call the resource, connect an account or grant permission. The returned name becomes callable on the next model decision. Set output:true to explicitly forward a publishing Tool’s output into this conversation (required for machine.ui.publish calls). Set async:true for slow work; its call then returns an ordinary receipt and completion notification instead of blocking the conversation. The captured Tool remains exact until an explicit preparation update.",
    input: {type: 'object' as const, properties: {id: {type: 'string' as const}, async: {type: 'boolean' as const}, output: {type: 'boolean' as const}}, required: ['id'], additionalProperties: false},
    output: {type: 'object' as const}})
  const capture = immutable({implementation: 'tool-reader-v1', authority: 'caller', targets, definition, documents: [...values.keys()].map(reference)})
  if (retained.length && address(retained[0]) !== address(capture)) throw new UnavailableBinding('Retained Tool reader construction changed')
  const version = address(capture), binding: Binding = {id: `${version}/load_tool`, version, tool: {definition,
    execute: async (args, call) => {
      call.signal.throwIfAborted()
      validateInput(definition, args)
      const {id, async: asynchronous = false, output = false} = args as {id: string; async?: boolean; output?: boolean}
      const ref = call.permissions?.includes(id) ? selections.get(JSON.stringify([id, asynchronous, output])) : undefined
      return ref ? {isError: false, content: {address: ref, value: values.get(ref)!, retain: true}}
        : {isError: true, content: {error: 'Tool is outside the admitted workflow permissions or its explicit restriction, or unavailable. Loading cannot grant access.'}}
    }}}
  return {binding, capture, values, interfaces, permissions: targets.map(target => target.id)}
}
