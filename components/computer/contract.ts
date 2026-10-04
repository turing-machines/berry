import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Environment} from '../../adapters/secrets/environment.ts'

export type Launch = Readonly<{ command: string; args?: readonly string[]; cwd: string; timeout: number | null; bytes: number; inputBytes?: number; program?: string; terminal?: {cols: number; rows: number} }>
export type ProcessObservation = Readonly<{stdout: string; stderr: string; cursor: number; more: boolean; state: string;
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

// Process execution is a separately declared capability. A remote Computer may
// provide its own tools and service driver without implementing local-path launch.
export interface ProcessExecutor {
  readonly version: string
  start(launch: Launch, added?: Environment, emit?: (fragment: Readonly<{stream: 'stdout' | 'stderr'; text: string}>) => Promise<void>, signal?: AbortSignal): Promise<ProcessHandle>
}

export abstract class ComputerComponent extends Component<ComponentContribution> {
  abstract readonly processExecutor: ProcessExecutor | undefined
}
