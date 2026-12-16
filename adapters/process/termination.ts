import type {Clock} from '../../runtime/time/clock.ts'
// A stopped process gets one grace period to end on its own before it is
// killed: Kubernetes' terminationGracePeriodSeconds, systemd's TimeoutStopSec.
// Five seconds is the shutdown an Erlang/OTP supervisor gives a worker. A
// protocol's own close, such as MCP's EOF, waits the same period first.
export const terminationGrace = 5000
// A killed process's exit is observed within this bound, or its end is unconfirmed.
export const terminationConfirmation = 3000

// Sending a signal is not termination. Join the held leader and confirm that
// no live group member remains after either signal; an unknown end must fail.
// `signal(0)` observes live members, excluding already terminated zombies.
export async function terminate(signal: (name: NodeJS.Signals | 0) => boolean | Promise<boolean>, ended: Promise<unknown>, clock: Clock): Promise<void> {
  for (const [name, duration] of [['SIGTERM', terminationGrace], ['SIGKILL', terminationConfirmation]] as const) {
    if (!await signal(name)) return
    const lifetime = new AbortController()
    const gone = (async () => {
      await ended.catch(() => {})
      while (!lifetime.signal.aborted && await signal(0)) await clock.wait(50, lifetime.signal)
      return true
    })()
    try {if (await Promise.race([gone, clock.wait(duration, lifetime.signal).then(() => false)])) return}
    finally {lifetime.abort()}
  }
  throw new Error('The original process group is still running after SIGKILL')
}
