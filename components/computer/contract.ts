import {Component} from '../../machine/component.ts'
import type {ProcessResource, ProcessExecutor, ProcessHandle, Launch} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../../adapters/discovery/executables.ts'
import type {ExecutableReview} from '../../adapters/discovery/locations.ts'
export type HostEndpoint = Readonly<{kind: 'wsl'; distribution: string; principal: string} | {kind: 'windows'; principal: string}>

export abstract class ComputerComponent extends Component<ComponentContribution> {
  abstract readonly resource: ProcessResource | undefined
}

// The local command session owner uses this richer contract. Third-party process
// resources are not required to implement authenticated local owner journals.
export interface CommandComputer extends ProcessExecutor {
  readonly platform: string
  readonly runtime: string
  readonly description: string
  readonly durable: boolean
  own(id: string, launch: Launch, added?: Environment, signal?: AbortSignal, cleanup?: string): Promise<ProcessHandle>
  attach(id: string): Promise<ProcessHandle>
}

// Text access belongs to the same reviewed workspace and execution scope as
// directory(). Replacement requires an observed whole-file version.
export interface ComputerTextAccess {
  readText(path:string, line:number, limit:number|undefined, signal:AbortSignal):Promise<Readonly<{content:string;version:string}>>
  writeText(path:string, content:string, version:string|undefined, signal:AbortSignal):Promise<Readonly<{version:string}>>
}
export function computerTextAccess(resource:ProcessResource):ComputerTextAccess|undefined {
  return resource.interfaces.some(item=>item.name==='berry.workspace.text' && item.version===1)
    && 'readText' in resource && typeof resource.readText==='function' && 'writeText' in resource && typeof resource.writeText==='function'
    ? resource as ProcessResource & ComputerTextAccess : undefined
}

// A supplied host access resolves observations and shipped helper paths in its
// original execution scope. Consumers never translate Windows/Linux paths.
export interface HostComputerAccess extends CommandComputer {
  readonly location: HostEndpoint
  physicalPath(path: string, signal: AbortSignal): Promise<string>
  hostFile(path: string, signal: AbortSignal): Promise<string>
  inspectRuntime(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], workspace: string, signal: AbortSignal): Promise<ExecutableReview>
}

export function hostComputerAccess(resource: ProcessResource): (ProcessResource & HostComputerAccess) | undefined {
  if (resource.interfaces.some(item => item.name === 'berry.host-filesystem' && item.version === 1)
    && 'physicalPath' in resource && typeof resource.physicalPath === 'function'
    && 'hostFile' in resource && typeof resource.hostFile === 'function'
    && 'inspectRuntime' in resource && typeof resource.inspectRuntime === 'function') return resource as ProcessResource & HostComputerAccess
  return undefined
}
