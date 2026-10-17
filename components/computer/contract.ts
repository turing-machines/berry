import type {Component, ComponentContext} from '../../machine/component.ts'
import {ProcessResource, type ProcessHandle, type Launch} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../../adapters/discovery/executables.ts'
import type {ExecutableInventory, ExecutableReview, HostEndpoint} from '../../adapters/discovery/locations.ts'

// The Computer dependency supplies one process scope during activation. The
// dependency scope owns its lifetime; a consumer neither constructs nor closes
// it and never reads implementation fields from the supplying Component.
export function computerResource(context: ComponentContext, supplier: Component<ComponentContribution>): ProcessResource {
  const resources = (context.get(supplier).resources ?? []).filter((resource): resource is ProcessResource => resource instanceof ProcessResource)
  if (resources.length !== 1 || resources[0]!.component !== supplier.id)
    throw new Error('Computer dependency must supply exactly one owned process resource: ' + supplier.id)
  return resources[0]!
}

// attach() rejects with this when no process was ever started under the id:
// the owner records its identity before launching, so none can be running.
export class ProcessAbsent extends Error {}

// The local command session owner uses this richer contract. Third-party process
// resources are not required to implement authenticated local owner journals.
export interface CommandComputer {
  readonly version: string
  readonly platform: string
  readonly runtime: string
  readonly description: string
  readonly durable: boolean
  own(id: string, launch: Launch, added?: Environment, signal?: AbortSignal, cleanup?: string): Promise<ProcessHandle>
  attach(id: string): Promise<ProcessHandle>
}

// Text access belongs to the same reviewed workspace and execution scope as
// directory(). Replacement requires an observed whole-file version. maxBytes is
// what the reader's reply can carry; a file's size limits nothing.
export interface ComputerTextAccess {
  readText(path:string, line:number, limit:number|undefined, maxBytes:number, signal:AbortSignal):Promise<Readonly<{content:string;version:string}>>
  writeText(path:string, content:string, version:string|undefined, signal:AbortSignal):Promise<Readonly<{version:string}>>
}
export type ComputerWorkspace = ComputerTextAccess & Readonly<{root: string; version: string; directory(path: string): Promise<string>;
  importFile(source: string, path: string, expected: Readonly<{bytes: number; sha256: string}>, signal: AbortSignal): Promise<string>}>
export interface ComputerWorkspaceAccess {
  workspace(path: string, signal: AbortSignal): Promise<ComputerWorkspace>
}
export function computerWorkspaceAccess(resource: ProcessResource): ComputerWorkspaceAccess | undefined {
  return resource.interfaces.some(item => item.name === 'berry.workspace.select' && item.version === 1)
    && 'workspace' in resource && typeof resource.workspace === 'function' ? resource as ProcessResource & ComputerWorkspaceAccess : undefined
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
  scanRuntimes(profiles: readonly RuntimeProfile[], workspace: string, signal: AbortSignal): Promise<ExecutableInventory>
  inspectRuntime(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], workspace: string, signal: AbortSignal): Promise<ExecutableReview>
}

export function hostComputerAccess(resource: ProcessResource): (ProcessResource & HostComputerAccess) | undefined {
  if (resource.interfaces.some(item => item.name === 'berry.host-filesystem' && item.version === 1)
    && 'physicalPath' in resource && typeof resource.physicalPath === 'function'
    && 'hostFile' in resource && typeof resource.hostFile === 'function'
    && 'scanRuntimes' in resource && typeof resource.scanRuntimes === 'function'
    && 'inspectRuntime' in resource && typeof resource.inspectRuntime === 'function') return resource as ProcessResource & HostComputerAccess
  return undefined
}
