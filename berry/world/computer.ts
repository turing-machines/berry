export type ComputerLaunch = Readonly<{ request: string; command: string; cwd?: string; environment?: Readonly<Record<string, string>> }>

export type ComputerEvent =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>

/** THE PROCESS IS THE COMPUTER'S: a launched process belongs to the computer it runs on. The machine holds an
 * attachment: byte writes, stdin close and ordered output events. stop ends the process; release ends the
 * attachment only, and the process stays as the computer keeps it. */
export interface ComputerProcess {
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
