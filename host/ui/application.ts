// A host can lend a published process from the caller's session. Observing
// an exit or releasing the borrow never gives the browser process ownership.
export type OpenApplication = (process: string, session: string) => Promise<Readonly<{
  instance: string
  done: Promise<void>
  release(): void | Promise<void>
  endpoint(signal: AbortSignal): Promise<Readonly<({socketPath: string} | {host: string; port: number}) & {close?(): Promise<void>}>>
}>>
