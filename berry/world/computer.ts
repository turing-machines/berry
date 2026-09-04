export type ComputerLaunch = Readonly<{ request: string; command: string; cwd?: string; environment?: Readonly<Record<string, string>> }>

export type ComputerEvent =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>

export interface ComputerProcess {
  events(): AsyncIterable<ComputerEvent>
  stop(): Promise<void>
}

/** The external computer boundary. Equal request values identify one effect. */
export interface Computer {
  spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess>
}
