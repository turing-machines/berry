import type {Value} from '../../runtime/memory/value.ts'

export type Environment = readonly Readonly<{name: string; value?: string; secret?: string}>[]

export type Command = Readonly<{command: string; args?: readonly string[]; cwd?: string; environment?: Environment; stdin?: string; timeout?: number; application?: boolean; yield_time_ms?: number}>
export type Input = Readonly<{process_id: string; chars?: string; end?: boolean; terminate?: boolean; after?: number; discard?: boolean; until?: 'exit'; yield_time_ms?: number}>
export type CommandOutput = Pick<ProcessObservation, 'stdout' | 'stderr' | 'exitCode' | 'signal' | 'timedOut' | 'truncated'>
  | (ProcessObservation & {process_id: string; cwd: string; deadline: number})

export type Launch = Readonly<{ command: string; args?: readonly string[]; cwd: string; timeout: number | null; bytes: number; inputBytes?: number; program?: string; terminal?: {cols: number; rows: number}; orderedOutput?: true;
  // Pipes normally terminate on overflow so a protocol cannot silently lose a frame.
  // Commands may instead retain a bounded prefix and drain both pipes until exit.
  onOutputLimit?: 'truncate' | 'terminate';
  // Retain the first stdout line (at most 4096 UTF-8 bytes) as startup evidence,
  // separate from acknowledged IO. Its meaning belongs to the process consumer.
  startup?: true;
  // Requires the supplier's berry.process.environment/1 contract. Omission keeps
  // its ordinary environment; an explicit list inherits only those names.
  // Explicit added values still use the supplier's custody/admission boundary.
  inheritEnvironment?: readonly string[] }>
// Long-lived services use their own admission policy. A command may also have
// no deadline. Ownership records this distinction independently of the ID.
export type ProcessRole = 'command' | 'service'
export type OwnedLaunch = Launch & Readonly<{role?: ProcessRole; application?: true}>
export type ProcessContext = Readonly<{cwd: string; deadline: number | null; application?: string}>
export type ProcessFragment = Readonly<{stream: 'stdout' | 'stderr'; text: string}>
export type ProcessStatus = Readonly<{state: string; exitCode: number | null; signal: string | number | null; timedOut: boolean; truncated: boolean; reason?: string; refused?: true}>
export type ProcessObservation = ProcessStatus & Readonly<{stdout: string; stderr: string; output?: string; cursor: number; more: boolean;
  screen?: {cols: number; rows: number; x: number; y: number; lines: string[]; ansi: string; styled?: string[]; scrollback?: string[]; alternate?: boolean; title?: string; background?: string; clipboard?: {seq: number; data: string}}; startup?: string}>

// Starting or attaching to a process grants control of that particular launch.
export interface ProcessHandle {
  // A reattached process reports its original working directory and deadline.
  readonly context?: ProcessContext
  readonly ready: Promise<void>
  readonly done: Promise<void>
  readonly finished: boolean
  readonly cleanupFailure: Error | undefined
  readonly status: ProcessStatus
  readonly cursor: number
  read(after?: number): ProcessObservation | Promise<ProcessObservation>
  observe(after: number, milliseconds: number, signal: AbortSignal): Promise<ProcessObservation>
  discard(after: number): void | Promise<void>
  // Pipe EOF with no bytes is idempotent, including after confirmed exit.
  // A nonempty write still requires an open input; terminals have no pipe EOF.
  write(chars: string, end: boolean, signal: AbortSignal): Promise<void>
  resize?(cols: number, rows: number): void | Promise<void>
  stop(): Promise<void>
  // Release an external observation handle when its consumer is done. This
  // does not stop or confirm the process; finite owners require confirmed exit.
  release?(): Promise<void>
}

// A directly executable process scope. The working directory, executable and
// inherited environment belong to the supplier's execution environment.
export interface ProcessExecutor {
  readonly version: string
  readonly runtime?: string
  directory?(path: string): Promise<string>
  start(launch: Launch, added?: Environment, emit?: (fragment: ProcessFragment) => Promise<void>, signal?: AbortSignal, source?: Value): Promise<ProcessHandle>
}
