import {ComponentManager, componentMeaning, type ComponentPackage} from '../machine/components.ts'
import {isObject} from '../utils/object.ts'
import type {Target} from '../machine/control/call.ts'
import {finiteACPConfiguration} from '../components/acp/configuration.ts'
import {finiteHarnessConfiguration} from '../components/acp/harness.ts'

// One bounded schema migration for the 2026-10-04 ownership split. It recognizes
// exact old declarations, appends ordinary State selections and leaves all
// accepted execution/content records untouched. It is not a latest-version policy.
export async function migrateComponentSelections(manager: ComponentManager, sandbox = false, accepted: readonly Target[] = [], legacyInitialization = true): Promise<void> {
  const previous: readonly ComponentPackage[] = [
    {id: 'web', revision: '1', dependencies: [], capabilities: ['web_search', 'web_fetch', 'web_preview']},
    {id: 'anthropic', revision: '1', dependencies: [], capabilities: []},
    {id: 'openrouter', revision: '1', dependencies: [], capabilities: []},
  ]
  const records = await manager.list()
  // Web v1 chose a provider before preparing an agent. Preserve that recorded
  // choice when splitting ownership, independently of today's credentials. These
  // are the exact retired web-v1 Tool revisions, not a provider-name heuristic.
  const searchRevisions = new Map([
    ['sha256:fbdf6537584268bd08bcebba62233adc3d90ff301538184f438bc7f003db29b4', 'duckduckgo'],
    ['sha256:9571d44f2c9df827aaf5cc402d022896af7e0b6d0d6da3722150a388f976541a', 'serper'],
  ])
  const retainedSearch = new Set(accepted.filter(target => target.id === 'web_search' && target.kind === 'tool')
    .map(target => searchRevisions.get(target.version)))
  const oldWeb = records.find(record => record.id === 'web')
  const serper = records.find(record => record.id === 'serper')
  if (oldWeb?.selection?.enabled && componentMeaning(oldWeb.selection.package) === componentMeaning(previous[0]!)
    && retainedSearch.size === 1 && retainedSearch.has('duckduckgo')
    && !serper?.selection?.enabled && !records.some(record => record.id === 'duckduckgo')
    && manager.packages.some(pkg => pkg.id === 'duckduckgo' && pkg.revision === '1' && !pkg.release)
    && manager.packages.some(pkg => pkg.id === 'serper' && pkg.revision === '1' && !pkg.release)) {
    if (!serper) await manager.select('serper', 0, {package: 'serper', revision: '1', enabled: false, configuration: {}})
    await manager.select('duckduckgo', 0, {package: 'duckduckgo', revision: '1', enabled: true})
  }
  if (oldWeb?.selection?.enabled && componentMeaning(oldWeb.selection.package) === componentMeaning(previous[0]!)
    && retainedSearch.size === 1 && retainedSearch.has('serper') && !serper
    && manager.packages.some(pkg => pkg.id === 'serper' && pkg.revision === '1' && !pkg.release))
    await manager.select('serper', 0, {package: 'serper', revision: '1', enabled: true})
  for (const record of records) {
    const selected = record.selection
    if (!selected) continue
    // These exact additive packages keep the prior Targets and saved
    // configuration. Publishing a new capability does not grant it to callers.
    const session = manager.packages.find(pkg => ['acp', 'harness'].includes(pkg.id) && pkg.id === selected.package.id && pkg.revision === '8' && !pkg.release)
    const priorCapabilities = session?.capabilities.filter(name => name !== '{id}.converse') ?? []
    if (session && [{revision:'1',capabilities:['{id}.prompt']},{revision:'2',capabilities:['{id}.prompt','{id}.session']},{revision:'3',capabilities:['{id}.prompt','{id}.session','{id}.interact']},{revision:'4',capabilities:['{id}.prompt','{id}.session','{id}.interact','{id}.connect']},{revision:'5',capabilities:['{id}.prompt','{id}.session','{id}.interact','{id}.connect','{id}.operate']},{revision:'6',capabilities:priorCapabilities},{revision:'7',capabilities:priorCapabilities}]
      .some(previous=>componentMeaning(selected.package) === componentMeaning({...session,...previous,
        configuration: previous.revision === '7' ? session.configuration! : session.id === 'acp' ? finiteACPConfiguration : finiteHarnessConfiguration}))) {
      await manager.select(record.id, record.version, {package: session.id, revision: session.revision, enabled: selected.enabled,
        dependencies: selected.dependencies, ...(selected.configuration === undefined ? {} : {configuration: selected.configuration}),
        ...(selected.trusted === undefined ? {} : {trusted: selected.trusted})})
      continue
    }
    const current = manager.packages.find(pkg => pkg.id === selected.package.id && pkg.revision === selected.package.revision && !pkg.release)
    if (current && (current.credentials || current.secretUses) && !selected.package.credentials && !selected.package.secretUses) {
      const {credentials: _credentials, secretUses: _uses, ...before} = current
      if (componentMeaning(before) === componentMeaning(selected.package)) {
        await manager.select(record.id, record.version, {package: current.id, revision: current.revision, enabled: selected.enabled,
          dependencies: selected.dependencies, ...(selected.configuration === undefined ? {} : {configuration: selected.configuration})})
        continue
      }
    }
    const declaredDefaults = manager.packages.find(pkg => ['browser', 'mail', 'mcp'].includes(pkg.id)
      && pkg.id === selected.package.id && pkg.revision === selected.package.revision && !pkg.release)
    if (declaredDefaults && selected.package.defaults === undefined) {
      const {defaults: _defaults, credentials: _credentials, secretUses: _uses, ...before} = declaredDefaults
      if (componentMeaning(before) === componentMeaning(selected.package)) {
        await manager.select(record.id, record.version, {package: declaredDefaults.id, revision: declaredDefaults.revision,
          enabled: selected.enabled, dependencies: selected.dependencies,
          ...(selected.configuration === undefined ? {} : {configuration: selected.configuration})})
        continue
      }
    }
    const mcp = manager.packages.find(pkg => pkg.id === 'mcp' && pkg.revision === '2' && !pkg.release)
    if (mcp) {
      const {optionalDependencies: _optional, defaults: _defaults, credentials: _credentials, secretUses: _uses, ...rest} = mcp
      if (componentMeaning(selected.package) === componentMeaning({...rest, revision: '1', dependencies: ['computer']})) {
        await manager.select(record.id, record.version, {package: mcp.id, revision: mcp.revision, enabled: selected.enabled,
          dependencies: selected.dependencies, configuration: selected.configuration ?? {}})
        continue
      }
    }
    const computer = manager.packages.find(pkg => pkg.id === 'computer' && pkg.revision === '2' && !pkg.release)
    if (computer && componentMeaning(selected.package) === componentMeaning({id: 'computer', revision: '1', dependencies: [], capabilities: computer.capabilities})
      && (selected.configuration === undefined || isObject(selected.configuration) && Object.keys(selected.configuration).length === 0)) {
      await manager.select(record.id, record.version, {package: computer.id, revision: computer.revision, enabled: selected.enabled,
        dependencies: sandbox ? {'docker-process-sandbox-v1': 'docker-sandbox'} : {}, configuration: {}})
      continue
    }
    const old = previous.find(pkg => componentMeaning(pkg) === componentMeaning(selected.package))
    const next = old && manager.packages.find(pkg => pkg.id === old.id && pkg.revision === '2' && !pkg.release)
    if (!next || selected.configuration !== undefined && (!isObject(selected.configuration) || Object.keys(selected.configuration).length)) continue
    await manager.select(record.id, record.version, {package: next.id, revision: next.revision, enabled: selected.enabled,
      dependencies: selected.dependencies, configuration: selected.configuration ?? {}})
  }
  // A user's removal/disablement of the former combined Web installation also
  // applies to its split search default. Never resurrect that removed capability.
  const web = records.find(record => record.id === 'web')
  const search = manager.packages.find(pkg => pkg.id === 'serper' && pkg.revision === '1' && !pkg.release)
  if (legacyInitialization && web?.version && (web.selection === null || !web.selection.enabled) && search && !(await manager.read('serper')).version)
    await manager.select('serper', 0, web.selection === null ? null : {package: search.id, revision: search.revision, enabled: false, configuration: {}})
}
