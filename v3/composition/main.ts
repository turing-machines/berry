import { EventHub } from "../server/events.ts"
import { makeServer } from "../server/http.ts"
import { optionsFromEnv, wire } from "./wiring.ts"

/**
 * The entrypoint: wire adapters from the environment, boot or reconcile the
 * seed, recover, and serve the driving subsystem.
 */
const events = new EventHub()
const options = optionsFromEnv(process.env)
const log = options.log.channel("berry")
// Faults reach the surfaces through the observation channel — and the
// terminal that RUNS this machine is where anyone looks when something is
// wrong. A defect the operator can only learn about by watching a notice
// bar is a defect that reads as silence: a live tape lost words for days
// with the evidence going nowhere but a browser tab.
// Faults are logged AT THEIR CAUSE — every emitter pairs its fault with an
// error line carrying the full context — so the observer only forwards to
// the surfaces. An echo here once printed every failure twice.
const { machine, seed } = await wire({ ...options, observer: events.observer })
await machine.start(seed)

const { host, port } = options
makeServer(machine, events, { root: seed.head, model: options.model }, options.redact, options.log).listen(
  port,
  host,
  () => {
    log.info("listening", { url: `http://${host}:${port}`, head: seed.head, model: options.model })
  },
)

// The exit path says WHY it exits, at its cause: sinks write synchronously,
// so the line is on the terminal before the process is gone.
const close = (signal: string) => (): void => {
  log.info("shutting down", { signal })
  process.exit(0)
}
process.on("SIGINT", close("SIGINT"))
process.on("SIGTERM", close("SIGTERM"))
process.on("uncaughtException", (error) => {
  log.error("uncaught", { error })
  process.exit(1)
})
process.on("unhandledRejection", (reason) => {
  log.error("unhandled rejection", { error: reason instanceof Error ? reason : String(reason) })
})
