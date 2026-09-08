export type ComputerLaunch = Readonly<{ request: string; command: string; cwd?: string; environment?: Readonly<Record<string, string>> }>

/** An exit names the processes the line left alive on the computer, "pid command" each, when the computer can see
 * them: a child the shell put in the background belongs to the computer, untracked, and the receipt says so. */
export type ComputerEvent =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null; left?: readonly string[] }>

/** THE PROCESS IS THE COMPUTER'S: a launched process belongs to the computer it runs on. The machine holds an
 * attachment: byte writes, stdin close and ordered output events. stop ends the process; release ends the
 * attachment only, and the process stays as the computer keeps it. */
export interface ComputerProcess {
  /** The directory the process started in, as the computer spells it. */
  readonly cwd: string
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number>
  close(): Promise<void>
  events(): AsyncIterable<ComputerEvent>
  stop(): Promise<void>
  release(): void
}

/** The external computer boundary. Equal request values identify one effect. */
export interface Computer {
  spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess>
}
