import {Component} from '../../machine/component.ts'
import type {ProcessResource, ProcessExecutor, ProcessHandle, Launch} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {ComponentContribution} from '../contracts.ts'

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
