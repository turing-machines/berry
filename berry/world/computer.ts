export type ComputerLaunch =
  | Readonly<{ kind: "command"; command: string; cwd?: string; environment?: Readonly<Record<string, string>> }>
  | Readonly<{ kind: "bash"; command: string; cwd?: string; environment?: Readonly<Record<string, string>> }>
  | Readonly<{ kind: "program"; bytes: Uint8Array; args: readonly string[]; cwd?: string; environment?: Readonly<Record<string, string>> }>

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
