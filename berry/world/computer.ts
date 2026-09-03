/** One immutable program a command line names: the token the line spells
 * and the bytes the computer materializes at that word before the shell
 * runs the line. */
export type LaunchProgram = Readonly<{ token: string; bytes: Uint8Array }>

/** THE ONE LAUNCH: every command is one shell line the computer runs under
 * Bash with pipefail — a bounded run and a persistent session alike. */
export type ComputerLaunch = Readonly<{ kind: "command"; command: string; programs?: readonly LaunchProgram[]; cwd?: string; environment?: Readonly<Record<string, string>> }>

export type ComputerEvent =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>

export interface ComputerProcess {
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number>
  close(): Promise<void>
  events(): AsyncIterable<ComputerEvent>
  stop(): Promise<void>
}

/** The external computer boundary. */
export interface Computer {
  spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess>
}
