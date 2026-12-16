export type TerminalStatus = Readonly<{state: string; exitCode: number | null; signal: number | string | null; reason?: string | null}>

export class TerminalExitError extends Error {
  readonly exitCode: number | null
  readonly signal: string | number | null
  constructor(exitCode: number | null, signal: string | number | null = null, detail?: string | null) {
    super('Terminal view exited: ' + (detail ?? (signal || exitCode) ?? 'unknown'))
    this.name = 'TerminalExitError'
    this.exitCode = exitCode
    this.signal = signal
  }

  static check(frame: TerminalStatus) {
    if (frame.state === 'exited' && frame.exitCode === 0 && !frame.signal) return
    throw new TerminalExitError(frame.exitCode, frame.signal, frame.reason ?? (frame.state === 'exited' ? undefined : frame.state))
  }
}
