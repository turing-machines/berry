import type {Machine} from '../machine/machine.ts'
import type {ComponentRecord, ComponentObservation} from '../machine/components.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Tool} from '../machine/control/tool.ts'
import {executionPermissions} from '../machine/control/execution.ts'
import {agentId, selectedAgentEntries, describeWork, type WorkScope} from '../machine/agents.ts'
import type {Entry} from '../machine/installations.ts'
import {validateInput} from '../machine/control/tool-definition.ts'
import {address, encode, immutable, type Json} from '../machine/memory/value.ts'
import type {HarnessSnapshot} from '../server/harnesses.ts'
import {SingularPath} from '../utils/json-path.ts'
import {compare} from '../utils/string.ts'

type Sources = Readonly<{
  host: Readonly<{platform: string; architecture: string; mode: 'local' | 'hosted'}>
  environment: ReadonlyMap<string, string>
  components(): Promise<readonly ComponentRecord[]>
  observations(): readonly ComponentObservation[]
  configured?(): readonly Entry[]
  harnesses(signal: AbortSignal): Promise<HarnessSnapshot | undefined>
  now(): number
}>
type List = {items: Json[]; total: number; complete: boolean}
const bytes = (value: Json) => Buffer.byteLength(encode(value))
const limit = 64 * 1024
class DescriptionError extends Error {}

// A bounded view of existing owners. Lists share a fair byte allowance, retain
// complete rows and disclose omissions; there is no inventory or cached grant table.
function lists(groups: readonly (readonly Json[])[], allowance: number, rowLimit = 8192): List[] {
  const result = groups.map(group => ({items: [] as Json[], total: group.length, complete: false}))
  const stopped = new Set<number>()
  let remaining = allowance
  for (let index = 0; index < Math.min(1024, Math.max(0, ...groups.map(group => group.length))); index++) {
    for (const [group, rows] of groups.entries()) {
      if (stopped.has(group)) continue
      const row = rows[index]
      if (row === undefined) continue
      const size = bytes(row) + 1
      if (size <= remaining && size <= rowLimit) {result[group]!.items.push(row); remaining -= size}
      else stopped.add(group)
    }
  }
  for (const list of result) list.complete = list.items.length === list.total
  return result
}

async function describe(machine: Machine, sources: Sources, scope: WorkScope, signal: AbortSignal, workContext: boolean, revision: 2 | 3) {
  const {grants} = scope
  const records = await sources.components(), harnesses = await sources.harnesses(signal)
  signal.throwIfAborted()
  const at = sources.now(), observations = sources.observations()
  const selected = new Map(records.map(record => [record.id, record]))
  const applied = new Map(observations.map(observation => [observation.id, observation]))
  const components: Json[] = [...new Set([...selected.keys(), ...applied.keys()])].sort(compare).map(id => {
    const record = selected.get(id), observation = applied.get(id)
    return {id, selected: record?.selection ? {version: record.version, package: record.selection.package.id,
      revision: record.selection.package.revision, enabled: record.selection.enabled} : null,
    applied: observation ? {version: observation.appliedVersion, revision: observation.revision, status: observation.status} : null,
    capabilities: observation?.capabilities ?? [],
    resources: {status: observation?.resourceError ? 'failed' : observation?.status === 'ready' ? 'observed' : 'unobserved',
      scope: 'objects supplied by this component; not an inventory of the host or provider',
      refreshable: observation?.refreshableResources === true, observations: observation?.resourceObservations ?? []}}
  })
  const entries = selectedAgentEntries(machine)
  const agents = [...machine.selections].sort((a, b) => compare(a.id, b.id)).filter(item => item.root).flatMap(selection => {
    const prepared = machine.installations.find(item => item.root === selection.preparation)
    const declarations = prepared?.agents ?? machine.pendingInstallations.find(item => item.selection.id === selection.id)?.agents ?? {}
    return Object.entries(declarations).sort(([a], [b]) => compare(a, b)).map(([name, agent]) => ({
      id: agentId(selection.id, name), installation: selection.id, name, title: agent.title, description: agent.description,
      version: selection.version, preparation: selection.preparation ?? null,
      status: !prepared ? 'pending' : prepared.available ? 'available' : 'unavailable',
      ...(revision === 3 ? {target: entries.get(agentId(selection.id, name))?.target ?? null,
        conversation: entries.get(agentId(selection.id, name))?.conversation === true} : {}),
      package: prepared?.package ? {name: prepared.package.name, version: prepared.package.version} : null,
    }))
  })
  const work = revision === 3 ? await describeWork(machine, scope, {}, workContext) : undefined
  const resources: Record<string, Json[]> = {models: [], devices: [], execution: [], browsers: [], connections: [], retrieval: [], other: []}
  for (const owner of [...observations].sort((a, b) => compare(a.id, b.id))) {
    for (const resource of [...owner.resources ?? []].sort((a, b) => compare(a.id, b.id))) {
      const names = resource.interfaces.map(item => item.name)
      const group = 'model' in resource ? 'models' : 'device' in resource ? 'devices'
        : names.includes('berry.process') || names.includes('berry.local-process-sandbox') ? 'execution'
        : names.includes('berry.browser') ? 'browsers' : names.includes('berry.retrieval') ? 'retrieval'
        : names.some(name => ['berry.mcp.tools', 'berry.acp.text', 'berry.webrtc-audio', 'berry.mail.sender', 'berry.mail.inbox', 'berry.search'].includes(name)) ? 'connections' : 'other'
      const row: Record<string, Json> = {component: resource.component, id: resource.id, identity: resource.identity, interfaces: resource.interfaces}
      if ('model' in resource) {
        const model = resource.model
        row.model = {connection: model.connection, provider: model.provider, id: model.id, operation: model.operation,
          interaction: model.interaction, input: model.input_modalities, output: model.output_modalities,
          available: resource.unavailable === undefined,
          ...('context_length' in model ? {contextLength: model.context_length} : {})}
      }
      if ('device' in resource) {
        const {reference, environment, observation, withdrawn} = resource.device
        row.device = {reference, environment, withdrawn, observation: {at: observation.at, name: observation.name,
          presence: observation.presence, permission: observation.permission, continuity: observation.continuity}}
      }
      resources[group]!.push(row)
    }
  }
  const granted = new Set(grants)
  const tools: Json[] = [...machine.targets].sort((a, b) => compare(a.id, b.id)).map(target => ({id: target.id,
    name: target.definition.name, description: target.definition.description, target: address(target),
    permission: granted.has(target.id) ? 'granted-name' : 'not-granted',
    components: observations.filter(owner => owner.capabilities?.includes(target.id)).map(owner => owner.id).sort(compare)}))
  const candidates: Json[] = [...harnesses?.candidates ?? []].sort((a, b) => compare(a.id, b.id)).map(candidate => ({
    id: candidate.id, title: candidate.title, location: candidate.location, path: candidate.path,
    installed: candidate.installed ?? null, pending: candidate.pending === true, changed: candidate.changed === true,
  }))
  const groups = [components, agents, candidates, ...Object.values(resources), ...(work ? [work.items] : []), tools].map(items => ({items: items as Json[], total: items.length, complete: true}))
  const groupPaths = [['software', 'components'], revision === 3 ? ['agents'] : ['software', 'agents'], ['software', 'harnesses'],
    ...Object.keys(resources).map(key => ['resources', key]), ...(work ? [['work']] : []), ['tools']]
  const env = sources.environment
  const observation = {contract: `machine-description-v${revision}`, at, generation: machine.generation, revision: machine.revision,
    scope: 'public metadata of this machine; permission names belong to the reading execution',
    consistency: 'one projection of independently observed sources; not an atomic external snapshot',
    projectionComplete: true, bytesLimit: limit, rowBytesLimit: 0,
    authority: 'metadata grants no operations; current Tool targets do not replace captured Targets; ordinary admission is required'}
  const environments = {host: sources.host, execution: {platform: env.get('host.platform') ?? null, runtime: env.get('host.runtime') ?? null},
    workspace: {root: env.get('composition.workspace') ?? null}}
  // The prompt carries orientation, not the catalog or another copy of Tool
  // schemas. Counts of granted names never certify per-resource admission.
  const operations = [...observations].sort((a, b) => compare(a.id, b.id)).flatMap(owner => {
    const names = new Set([...owner.capabilities ?? [], ...owner.resources?.flatMap(resource => 'model' in resource ? [resource.model.connection] : []) ?? []])
    const count = [...names].filter(name => granted.has(name) && machine.targets.some(target => target.id === name)).length
    return owner.status === 'ready' && count ? [{component: owner.id, grantedTools: count}] : []
  })
  const deviceHints: Json[] = [...observations].sort((a, b) => compare(a.id, b.id)).flatMap(owner => [...owner.resources ?? []]
    .sort((a, b) => compare(a.id, b.id)).flatMap(resource => 'device' in resource ? [{component: resource.component,
      name: resource.device.observation.name, location: resource.device.environment.kind, observedAt: resource.device.observation.at,
      presence: resource.device.observation.presence, permission: resource.device.observation.permission, withdrawn: resource.device.withdrawn}] : []))
  const hintGroups = [agents.map(({installation, name, title, description, status}) => ({installation, name, title, status,
    ...(revision === 3 ? {description: description.slice(0, 160), ...(description.length > 160 ? {descriptionTruncated: true} : {})} : {})})), operations, deviceHints,
    [...harnesses?.candidates ?? []].sort((a, b) => compare(a.id, b.id)).map(candidate => ({title: candidate.title, location: candidate.location,
      installedAgent: candidate.installed !== undefined}))]
  const hints = lists(hintGroups, revision === 2 ? 2048 : 0, 512)
  const environmentFits = bytes(environments) <= 1024
  // Read time belongs to the observation receipt, not prompt orientation. An
  // otherwise unchanged read must not invalidate every provider continuation.
  // Supplier observation times below still describe actual source freshness.
  const summary = {contract: observation.contract, ...(revision === 2 ? {at} : {}), bytesLimit: 4096,
    complete: environmentFits && hints.every(list => list.complete),
    environments: environmentFits ? environments : {omitted: true, details: '$.machine.environments'},
    agents: hints[0]!, operations: hints[1]!, devices: hints[2]!, harnesses: Object.assign(hints[3]!, {
      observedAt: harnesses?.observedAt ?? null, discoveryComplete: harnesses ? !harnesses.incomplete : false}),
    observedResources: Object.fromEntries(Object.entries(resources).map(([group, rows]) => [group, rows.length])),
    ...(work ? {work: {observed: work.items.filter(item => item.latest === item.executionId).length,
      running: work.items.filter(item => item.latest === item.executionId && item.status === 'running').length,
      more: work.more, details: '$.machine.work'}} : {}),
    scope: 'Cached observations, not an exhaustive inventory. Operation counts use caller-granted names, not exact admission. Tool schemas define callable operations.',
    details: '$.machine'}
  if (revision === 3) {
    const populated = lists(hintGroups, Math.min(2048, Math.max(0, 4096 - bytes(summary))), 512)
    hints.forEach((hint, index) => Object.assign(hint, populated[index]))
  }
  summary.complete = environmentFits && hints.every(list => list.complete)
  const result: Json = {observation, summary, environments, ...(revision === 3 ? {agents: groups[1]!} : {}),
  ...(work ? {work: Object.assign(groups.at(-2)!, {cursor: work.cursor, more: work.more, caller: work.caller,
    scope: 'permitted work in reverse admission order; total counts this page only; more means traversal is incomplete; list_executions pages the same owners under its captured communication ceiling'})} : {}),
  software: {components: groups[0]!, ...(revision === 2 ? {agents: groups[1]!} : {}), harnesses: Object.assign(groups[2]!, {
    source: {status: !harnesses ? 'unavailable' : harnesses.observedAt === null ? harnesses.attemptedAt === null ? 'unobserved' : 'failed' : harnesses.incomplete ? 'incomplete' : 'observed',
      at: harnesses?.observedAt ?? null, ageMs: harnesses?.observedAt == null ? null : Math.max(0, at - harnesses.observedAt),
      attemptedAt: harnesses?.attemptedAt ?? null,
      scanning: harnesses?.scanning ?? false, complete: harnesses ? !harnesses.incomplete : false,
      scope: 'supported executable profiles in bounded configured locations; detection grants no execution'}})},
  resources: Object.fromEntries(Object.keys(resources).map((key, index) => [key, Object.assign(groups[index + 3]!, {
    scope: 'currently supplied objects; empty does not prove external absence; source observations are in software.components'})])), tools: groups.at(-1)!}
  return {value: result, observation, groups, groupPaths}
}

// The call receipt chooses the execution and its active grants. Reader arguments
// cannot name another tenant, ancestor, machine, instance or privileged scope.
// Revision 2 is reconstructed only for exact accepted preparations. It is not
// an alias in the current reader or another source of machine state.
export function machineTool(machine: Machine, sources: Sources, revision: 2 | 3 = 3): Binding {
  const definition = immutable({name: 'get_machine',
    description: revision === 2
      ? 'Read cached public machine metadata. Default: $.machine.summary, a compact orientation capped at 4 KiB with environments, declared agents, caller-granted operation counts, device/harness hints and observed resource counts. Select $.machine.software.agents, $.machine.resources.devices, $.machine.resources.models or $.machine.tools for details; $.machine explicitly selects the full bounded catalog. select accepts 1-128 singular JSONPaths rooted at $.machine. Lists disclose omissions. No scan, connection or use is started. Metadata and granted names do not replace exact accepted Targets or authorize operations. Missing fields are returned under unavailable.'
      : 'Read current machine observations. Default: $.machine.summary, a compact orientation capped at 4 KiB. Select $.machine.agents for declarations, $.machine.work for permitted work with original request and latest public input/output previews, $.machine.resources.devices, $.machine.resources.models or $.machine.tools for details. $.machine explicitly selects the full bounded projection. select accepts 1-128 singular JSONPaths rooted at $.machine. Lists disclose omissions; work.more reports incomplete traversal. No scan, connection or use is started. Metadata and granted names do not replace exact accepted Targets or authorize operations. Missing fields are returned under unavailable.',
    input: {type: 'object' as const, properties: {select: {type: 'array' as const, items: {type: 'string' as const}, minItems: 1, maxItems: 128}}, additionalProperties: false},
    output: {type: 'object' as const}})
  const execute: Tool['execute'] = async (args, call) => {
    call.signal.throwIfAborted()
    validateInput(definition, args)
    const expressions = (args as {select?: string[]}).select ?? ['$.machine.summary']
    try {
      if (new Set(expressions).size !== expressions.length) throw new DescriptionError('Machine selections must be distinct')
      const paths = expressions.map(expression => {
        try {return new SingularPath(expression)}
        catch {throw new DescriptionError('Machine selections require singular JSONPaths')}
      })
      if (paths.some(path => path.keys[0] !== 'machine')) throw new DescriptionError('Machine selections must begin with $.machine')
      const caller = await machine.queries.atCall(call.id)
      const snapshot = await describe(machine, sources, {caller, grants: executionPermissions(caller), configured: sources.configured?.()}, call.signal,
        paths.some(path => path.keys.length === 1 || path.keys[1] === 'work'), revision)
      const values: Record<string, Json> = Object.create(null), unavailable: Record<string, string> = Object.create(null)
      paths.forEach((path, index) => {
        const value = path.select(snapshot.value, 1), expression = expressions[index]!
        if (value === undefined) unavailable[expression] = 'Machine field is unavailable: ' + expression
        else values[expression] = value as Json
      })
      if (!Object.keys(values).length) throw new DescriptionError('No requested machine field is available')
      // Select against the full held observation before bounding lists. A narrow
      // path can therefore read a row omitted from the overview. A bare items
      // array cannot disclose truncation: oversized arrays refuse explicitly.
      const visible = snapshot.groups.filter((_, index) => paths.some(path => {
        const keys = path.keys.slice(1), group = snapshot.groupPaths[index]!
        return keys.length <= group.length && keys.every((key, offset) => key === group[offset])
      }))
      snapshot.observation.rowBytesLimit = (visible.length > 1 ? 16 : 48) * 1024
      const bounded = lists(visible.map(group => group.items), snapshot.observation.rowBytesLimit)
      visible.forEach((group, index) => Object.assign(group, bounded[index]))
      snapshot.observation.projectionComplete = visible.every(group => group.complete)
      // Completeness describes the returned projection. Resolve those flags
      // after bounding; rows selected by index retain the original source data.
      paths.forEach((path, index) => {
        if (!path.keys.includes('items') && Object.hasOwn(values, expressions[index]!))
          values[expressions[index]!] = path.select(snapshot.value, 1) as Json
      })
      const content = immutable({snapshot: address({observation: snapshot.observation, values}), values,
        ...(Object.keys(unavailable).length ? {unavailable} : {})})
      if (bytes(content) > limit) throw new DescriptionError('Selected machine values exceed 64 KiB; select fewer or narrower fields')
      call.signal.throwIfAborted()
      return {isError: false, content}
    } catch (error) {
      call.signal.throwIfAborted()
      return {isError: true, content: error instanceof DescriptionError ? error.message : 'Machine metadata is unavailable'}
    }
  }
  return {id: definition.name, version: address({implementation: `machine-description-v${revision}`, definition}), tool: {definition, execute}}
}
