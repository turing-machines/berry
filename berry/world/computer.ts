export type ComputerLaunch = Readonly<{ request: string; command: string; cwd?: string; environment?: Readonly<Record<string, string>> }>

/** An exit names the processes the line left alive on the computer, "pid command" each, when the computer can see
 * them: a child the shell put in the background belongs to the computer, untracked, and the receipt says so. An exit
 * the journal's bound forced (the process said more than the journal holds) says so with `overflow`; an exit no
 * machine saw (the process ended while the one that launched it was gone) says so with `unknown`. */
export type ComputerEvent =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null; left?: readonly string[]; overflow?: number; unknown?: true }>

/** What the computer sees of a live process when asked: the CPU time its group has used so far, user and system,
 * summed over the processes still alive in it and the children they reaped; the bytes its live processes have
 * written to files so far (a download that says nothing on its streams is writing); and the youngest process in the group,
 * the one doing the work now, with its command, its state as the kernel spells it, the kernel function it sleeps in
 * when it sleeps, and what its stdin is. Totals, never rates: the reader that keeps the previous look takes the
 * difference. The kernel's numbers and names, no verdict on them. */
export type ProcessStatus = Readonly<{ cpuMs: number; writtenBytes: number; youngest?: Readonly<{ command: string; state: string; wchan?: string; stdin?: string }> }>

/** The process is the computer's: a launched process belongs to the computer it runs on. The machine holds an
 * attachment: byte writes, stdin close and ordered output events. stop ends the process; release ends the
 * attachment only, and the process stays as the computer keeps it. The process journal: a computer that keeps one
 * writes the process's output to a journal at a known place, named by `journal`, so any reader, this machine after
 * a restart or a shell line, can read what the process said and is saying. */
export interface ComputerProcess {
  /** The directory the process started in, as the computer spells it. */
  readonly cwd: string
  /** The journal directory, as the computer spells it, when the computer keeps one. */
  readonly journal?: string | undefined
  /** A reader over a journal another machine launched: its stdin is not held, so a write is refused. */
  readonly attached?: true
  /** The process's status as the computer sees it now; absent when the computer cannot see its processes. */
  status?(): ProcessStatus | undefined | Promise<ProcessStatus | undefined>
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number>
  close(): Promise<void>
  events(): AsyncIterable<ComputerEvent>
  stop(): Promise<void>
  release(): void
}

/** The external computer boundary. Equal request values identify one effect. A computer that keeps journals can
 * name the identities whose processes still live and hand a reader back to them: the attachment survives the
 * machine that made it, through the journal. */
export interface Computer {
  /** Host lifecycle, never an agent tool: stop all owned processes and erase workspace and temporary state. */
  reset?(): Promise<void>
  /** The attached command language and environment, projected by the connected tools. */
  readonly description?: string
  spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess>
  attached?(): readonly string[] | Promise<readonly string[]>
  attach?(identity: string, lifetime: AbortSignal): Promise<ComputerProcess | undefined>
}
