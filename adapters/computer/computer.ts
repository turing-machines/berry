import {randomUUID} from 'node:crypto'
import {Resource, type ResourceIdentity} from '../resource.ts'
import {Contract} from '../../runtime/linking/contract.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import {SystemClock} from '../clock/system.ts'
import type {Environment, OwnedLaunch, ProcessExecutor, ProcessHandle} from '../process/contract.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {Refusal} from '../refusal.ts'
import {ProcessAbsent} from './owner.ts'
import {Processes, type CommandInvocation} from './processes.ts'
import type {Command, Input} from '../process/contract.ts'
import {commandContract, processInputContract} from './process-contract.ts'
import type {ComputerWorkspaceAccess} from './workspace.ts'
import type {PortForwarding} from './forwarded-port.ts'

// A supplied execution scope owns the meaning of its paths and network ports.
// Consumers acquire optional operations directly from that same scope.
export abstract class Computer extends Resource implements ProcessExecutor {
  static #command?: ReturnType<typeof Contract.inputValidator>
  static #input?: ReturnType<typeof Contract.inputValidator>
  protected readonly clock: Clock
  #processes?: Processes
  #closed = false
  protected constructor(reference: ResourceIdentity, clock: Clock = new SystemClock()) {
    super(reference)
    this.clock = clock
  }
  abstract readonly version: string
  abstract readonly sandboxed: boolean
  abstract readonly runtime: string
  abstract directory(path: string): Promise<string>
  abstract start(...args: Parameters<ProcessExecutor['start']>): Promise<ProcessHandle>
  get applicationEndpoint(): ((id: string, signal: AbortSignal) => Promise<{socketPath: string} | {host: string; port: number; close(): Promise<void>}>) | undefined {return undefined}
  get durable(): boolean {return false}
  own(_id: string, launch: OwnedLaunch, added?: Environment, signal?: AbortSignal, _cleanup?: string, source?: Value): Promise<ProcessHandle> {
    return this.start(launch, added, undefined, signal, source)
  }
  async attach(_id: string): Promise<ProcessHandle> {throw new ProcessAbsent('This Computer has no retained process owner')}
  get processes(): Processes {return this.#processes ??= new Processes(this, this.clock, this)}
  async exec(input: Command, call: CommandInvocation = this.#invocation()) {
    this.requireOpen()
    input = capture(input, Number.MAX_SAFE_INTEGER) as typeof input
    const validate = Computer.#command ??= Contract.inputValidator(commandContract.input)
    validate(input)
    if (input.application && !this.applicationEndpoint) throw new Refusal('This Computer cannot publish application processes')
    const result = await this.processes.exec(input, call)
    if (result.isError) throw new Refusal(result.content)
    return result.content
  }
  async writeStdin(input: Input, call: CommandInvocation = this.#invocation()) {
    this.requireOpen()
    input = capture(input, Number.MAX_SAFE_INTEGER) as Input
    const validate = Computer.#input ??= Contract.inputValidator(processInputContract.input)
    validate(input)
    const result = await this.processes.write(input, call)
    if (result.isError) throw new Refusal(result.content)
    return result.content
  }
  protected get closed(): boolean {return this.#closed}
  protected requireOpen(): void {
    if (this.closed) throw new Refusal('Computer resource is closed; no new process was launched or adopted')
  }
  protected async closeCommands(): Promise<void> {
    this.#closed = true
    // Durable processes can outlive a host connection and have their own release protocol.
    if (!this.durable) await this.#processes?.close()
  }
  #invocation(): CommandInvocation {
    return {id: randomUUID(), signal: AbortSignal.timeout(commandContract.input.properties.timeout.maximum)}
  }
  get workspaceAccess(): ComputerWorkspaceAccess | undefined {return undefined}
  get forwarding(): PortForwarding | undefined {return undefined}
}
