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
const { machine, seed } = await wire({
  ...options,
  observer: (event) => {
    if (event.kind === "fault") {
      log.error("fault", {
        head: event.head ?? "-",
        code: event.fault.code,
        ...(event.fault.detail !== undefined ? { detail: event.fault.detail } : {}),
      })
    }
    events.observer(event)
  },
})
await machine.start(seed)

// An explicit IPv4 host: a bare listen(port) binds "::", which the WSL2
// localhost relay does not forward to Windows browsers.
const host = process.env["BERRY_HOST"] ?? "127.0.0.1"
const port = Number(process.env["BERRY_PORT"] ?? 4626)
makeServer(machine, events, { root: seed.head, model: options.model }, options.redact, options.log).listen(
  port,
  host,
  () => {
    log.info("listening", { url: `http://${host}:${port}`, head: seed.head, model: options.model })
  },
)

// The exit path drains the plane: a crash that ate its own last lines is
// the one moment they were worth the most.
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
