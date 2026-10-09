import {Resource, type ResourceInterface} from './resource.ts'
import type {Environment} from './secrets.ts'

export type Launch = Readonly<{ command: string; args?: readonly string[]; cwd: string; timeout: number | null; bytes: number; inputBytes?: number; program?: string; terminal?: {cols: number; rows: number}; orderedOutput?: true;
  // Requires the supplier's berry.process.environment/1 contract. Omission keeps
  // its ordinary environment; an explicit list inherits only those names.
  // Explicit added values still use the supplier's custody/admission boundary.
  inheritEnvironment?: readonly string[] }>
export type ProcessObservation = Readonly<{stdout: string; stderr: string; output?: string; cursor: number; more: boolean; state: string;
  exitCode: number | null; signal: string | number | null; timedOut: boolean; truncated: boolean;
  screen?: {cols: number; rows: number; x: number; y: number; lines: string[]; ansi: string}; reason?: string; diagnostics?: string}>
export interface ProcessHandle {
  readonly context?: {cwd: string; deadline: number | null}
  readonly ready: Promise<void>
  readonly done: Promise<void>
  readonly finished: boolean
  readonly cleanupFailure: Error | undefined
  readonly cursor: number
  // `until` ends the page at that cursor, so a retained record can keep a page
  // boundary at every cursor a reader was given.
  read(after?: number, until?: number): ProcessObservation | Promise<ProcessObservation>
  observe(after: number, milliseconds: number, signal: AbortSignal): Promise<ProcessObservation>
  discard(after: number): void | Promise<void>
  write(chars: string, end: boolean, signal: AbortSignal): Promise<void>
  resize?(cols: number, rows: number): void | Promise<void>
  stop(): Promise<void>
}

// Process execution is a separately declared capability. Paths name locations
// in this resource scope, not an implied local host filesystem.
export interface ProcessExecutor {
  readonly version: string
  // Optional working-directory policy in the supplier's execution scope. The
  // returned path is meaningful to start(); consumers cannot infer a host path.
  directory?(path: string): Promise<string>
  start(launch: Launch, added?: Environment, emit?: (fragment: Readonly<{stream: 'stdout' | 'stderr'; text: string}>) => Promise<void>, signal?: AbortSignal): Promise<ProcessHandle>
}

const interfaces = Object.freeze([Object.freeze({name: 'berry.process', version: 1})])

// A supplied process execution scope. Durable owners, workspace access and OS
// isolation are independent capabilities of a concrete implementation.
export abstract class ProcessResource extends Resource implements ProcessExecutor {
  readonly #component: string
  readonly #id: string
  protected constructor(component: string, id: string, identity: string) {
    super(identity)
    if (!component.trim() || !id.trim()) throw new Error('Process resource requires its supplying component and local ID')
    this.#component = component; this.#id = id
  }
  get component(): string {return this.#component}
  get id(): string {return this.#id}
  get interfaces(): readonly ResourceInterface[] {return interfaces}
  abstract readonly version: string
  abstract start(...args: Parameters<ProcessExecutor['start']>): ReturnType<ProcessExecutor['start']>
}
