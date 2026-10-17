import {componentDescriptor} from "../descriptor.ts"
import {realpath} from 'node:fs/promises'
import {dirname} from 'node:path'
import {Component, type ComponentContext} from '../../machine/component.ts'
import type {ComponentRecord, ComponentPackage} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import {computerResource, hostComputerAccess} from '../computer/contract.ts'
import type {HostEndpoint} from '../../adapters/discovery/locations.ts'
import {LocalExecutableSource, type ExecutableReview} from '../../adapters/discovery/locations.ts'
import {entrypointLaunch, sameInstallation, type RuntimeCandidate} from '../../adapters/discovery/executables.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {validateValue, type Schema} from '../../machine/control/tool-definition.ts'
import {isObject} from '../../utils/object.ts'
import {acpConfiguration, acpTimeout, readACPConfiguration, type ACPConfiguration} from './configuration.ts'
import {ACPResource, type ACPExecution} from './resource.ts'
import {harnessProfiles} from './profiles.ts'
import {bridgeEntry} from './bridges/release.ts'

export type HarnessConfiguration = ACPConfiguration & Readonly<{location: Readonly<{kind: 'local'}> | HostEndpoint; bridge: string}>
const hostProperties: NonNullable<Schema['properties']> = {
  location: {type: 'object', properties: {kind: {enum: ['local', 'wsl', 'windows']}, distribution: {type: 'string'}, principal: {type: 'string'}}, required: ['kind'], additionalProperties: false},
  bridge: {type: 'string'},
}
export const harnessConfiguration: Schema = {...acpConfiguration, properties: {...acpConfiguration.properties, ...hostProperties},
  required: [...acpConfiguration.required!, 'location', 'bridge']}

function configuration(input: Json): HarnessConfiguration {
  validateValue(input, harnessConfiguration)
  const value = immutable(input) as HarnessConfiguration
  const {location, bridge: _bridge, ...acp} = value
  readACPConfiguration(acp)
  if (!isObject(location) || (location.kind !== 'local' && (!location.principal || typeof location.principal !== 'string'))
    || location.kind === 'wsl' && !/^[a-zA-Z0-9._-]{1,128}$/.test(location.distribution)
    || location.kind === 'local' && Object.keys(location).length !== 1
    || location.kind === 'windows' && Object.keys(location).length !== 2)
    throw new Error('Harness execution scope is invalid')
  const profile = harnessProfiles.find(profile => profile.id === value.runtime.candidate.profile)
  if (!profile) throw new Error('The selected harness profile is unavailable')
  bridgeEntry(profile)
  if (value.runtime.candidate.platform === 'win32' && /["%!^\r\n]/.test(value.runtime.candidate.path))
    throw new Error('The native adapter cannot safely launch this Windows path')
  return value
}

export class HarnessComponent extends Component<ComponentContribution> {
  static readonly package: ComponentPackage = componentDescriptor(new URL("./harness/package.yaml", import.meta.url))
  readonly #host: ComponentHost
  readonly #sessions: boolean
  readonly #history: boolean
  readonly #computer: Component<ComponentContribution>
  readonly #configuration: HarnessConfiguration
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    super(installation.id, [...dependencies.values()])
    this.#sessions = !!installation.selection?.package.capabilities.includes('{id}.sessions')
    this.#history = !!installation.selection?.package.capabilities.includes('{id}.history')
    const computer = dependencies.get('computer')
    if (!computer || !host.workspace || !host.state) throw new Error('Harness access requires a configured Computer, workspace and durable state')
    this.#host = host; this.#computer = computer
    this.#configuration = configuration(installation.selection?.configuration ?? {})
  }
  start(context: ComponentContext): ComponentContribution {
    const computer = computerResource(context, this.#computer)
    return {bind: async ({state, content, origin}) => {
      const config = this.#configuration, host = this.#host, signal = AbortSignal.timeout(20000)
      const profile = harnessProfiles.find(profile => profile.id === config.runtime.candidate.profile)!
      {
        const remote = hostComputerAccess(computer)
        if ((config.location.kind !== 'local') !== !!remote) throw new Error('The selected Computer does not match the reviewed execution scope')
        if (remote && address(remote.location) !== address(config.location)) throw new Error('The selected native execution location changed')
        const localSource = new LocalExecutableSource(host.workspace!.root, host.environment, config.home)
        const bridge = bridgeEntry(profile)
        const executable = remote ? remote.runtime : process.execPath
        const entry = bridge ? remote ? await remote.hostFile(bridge, signal) : bridge : undefined
        const execution: ACPExecution = {
          identity: config.bridge,
          embeddedResources: profile.embeddedResources,
          file: async (value, signal) => remote ? remote.physicalPath(await remote.hostFile(value, signal), signal) : realpath(value),
          home: (value, signal) => remote ? remote.physicalPath(value, signal) : realpath(value),
          // The person approved this installation. When its command updated
          // itself in place (sameInstallation), the next use starts the new
          // executable and this component's State records the acceptance.
          // A command that now starts another installation is refused here
          // and needs review in Agents; running processes are never replaced.
          verify: async (configuration, signal) => {
            bridgeEntry(profile)
            const approved = configuration.runtime, profiles = [profile.discovery]
            const review = (candidate: RuntimeCandidate): Promise<ExecutableReview> => remote
              ? remote.inspectRuntime(candidate, profiles, config.cwd, signal) : localSource.review(candidate, profiles, signal)
            let reviewed: ExecutableReview
            try {reviewed = await review(approved.candidate)}
            catch (error) {
              const inventory = await (remote ? remote.scanRuntimes(profiles, config.cwd, signal) : localSource.scan(profiles, signal)).catch(() => {throw error})
              const current = inventory.candidates.find(item => item.path === approved.candidate.path)
              if (!current || current.id === approved.candidate.id) throw error
              if (!sameInstallation(approved.candidate, current))
                throw new Error(`${profile.title} now starts a different installation; review it in Agents`)
              reviewed = await review(current)
            }
            if (reviewed.candidate.id === approved.candidate.id) {
              if (reviewed.integrity !== approved.integrity) throw new Error('The selected harness changed; no native prompt was sent')
              return approved
            }
            const accepted = {approved: approved.integrity, candidate: reviewed.candidate, integrity: reviewed.integrity}
            for (let attempt = 0; ; attempt++) {
              const held = await state.get('runtime', 'accepted'), recorded = held.value as {approved?: unknown; integrity?: unknown} | null
              if (recorded?.approved === accepted.approved && recorded.integrity === accepted.integrity) break
              try {await state.set('runtime', 'accepted', held.version, {...accepted, at: host.clock.now()}, signal); break}
              catch (error) {if (attempt) throw error}
            }
            return {candidate: reviewed.candidate, integrity: reviewed.integrity}
          },
          // A bridge, like a Node script entrypoint, runs on the shipped Node runtime.
          launch: async (configuration, runtime, cwd, _signal, limits = {inputBytes: 1048576, bytes: 1048576}) => ({launch: {
            ...entry ? {command: executable, args: [entry]} : entrypointLaunch(runtime.candidate, executable),
            cwd, timeout: acpTimeout(configuration),
            ...limits, inheritEnvironment: ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA'],
          }, environment: [{name: 'HOME', value: config.home}, {name: 'USERPROFILE', value: config.home},
            ...(profile.bridge ? [{name: profile.bridge.executableVariable, value: runtime.candidate.path}] : []),
            // Both native adapters may start Node children. Select this exact
            // shipped runtime, retaining the host's ordinary system search path.
            ...(remote ? [] : [{name: 'PATH', value: dirname(executable) + (process.platform === 'win32' ? ';' : ':') + (host.environment.PATH ?? host.environment.Path ?? '')}]),
          ]}),
        }
        const {location: _location, bridge: _bridge, ...acp} = config
        const scope = address({location: config.location, principal: config.location.kind === 'local' ? process.getuid?.().toString() ?? host.environment.USERNAME ?? '' : config.location.principal, home: config.home, family: profile.id})
        const resource = new ACPResource(this.id, computer, acp, config.cwd, state, execution, host.clock, host.workspace, content.retain?.bind(content), {scope, sessions: this.#sessions, ...(origin ? {origin} : {})})
        return {value: {resources: [resource], ...(this.#history ? {history: resource.historySource({get: ref => content.value(ref)})} : {}), bindings: [resource.binding, resource.sessionBinding, ...(this.#sessions ? [resource.sessionsBinding] : []), ...(this.#history ? [resource.historyBinding] : [])], channels: [resource.terminalChannel]}, close: () => resource.close()}
      }
    }}
  }
}

export class HarnessV9 extends HarnessComponent {
  static override readonly package: ComponentPackage = componentDescriptor(new URL('./harness/v2/package.yaml', import.meta.url))
}

export class HarnessV8 extends HarnessComponent {
  static override readonly package: ComponentPackage = componentDescriptor(new URL("./harness/v1/package.yaml", import.meta.url))
}
