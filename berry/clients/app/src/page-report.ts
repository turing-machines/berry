import { recordOf } from "./record.ts"

/**
 * THE PAGE'S REPORT, read at the frame: what a presented page posts up.
 * One `{event}` or `{fault}` husk unwraps; anything else travels whole
 * as the event — the door owns validation. React-free: the reading and
 * the gate witness without a browser; page-frame.tsx hosts.
 */
export type PageReport = Readonly<{ event: unknown }> | Readonly<{ fault: unknown }>

export const reportOf = (data: unknown): PageReport => {
  const held = recordOf(data)
  if (held !== undefined && Object.keys(held).length === 1) {
    if ("fault" in held) return { fault: held["fault"] }
    if ("event" in held) return { event: held["event"] }
  }
  return { event: data }
}

/** The fault gate, one per mounted frame: a polling page that dies each
 * cycle re-posts one identical fault per cycle — the first sighting
 * teaches, the echoes stop here. Events never dedupe. A fresh mount
 * starts a fresh gate, so a re-raised page reports its first fault
 * again. */
export const faultGate = (): ((fault: unknown) => boolean) => {
  const seen = new Set<string>()
  return (fault) => {
    let key: string
    try {
      key = JSON.stringify(fault) ?? "undefined"
    } catch {
      key = "unserializable"
    }
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }
}
