import { isObject, type JsonValue } from "./spec.ts"

/**
 * What a live screen reports through `postMessage`. Two shapes, both
 * natural and both written by real pages: the event may BE the object, or
 * it may be a NAME with its payload standing beside it —
 * `{event: "increment", count: 3}`. Either way nothing is dropped.
 *
 * A reader that took `event` alone once delivered the bare string
 * "increment" while the page's own count and flag stayed behind the glass;
 * the model, reading a truthful-looking event with no payload, spent its
 * next turns debugging a page that was correct all along. The gate stays:
 * a message without `event` is not an act and never reaches the machine.
 */
export const readPageEvent = (message: unknown): JsonValue | undefined => {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return undefined
  const record = message as { [key: string]: JsonValue }
  const event = record["event"]
  if (event === undefined) return undefined
  const rest: { [key: string]: JsonValue } = {}
  for (const key of Object.keys(record)) {
    if (key !== "event") rest[key] = record[key]!
  }
  // The name is where the vocabulary already puts it: a card's act says
  // `name`, and a page's act now says it too. The NAME WINS over a payload
  // field of the same spelling: what the page called this act is the one
  // fact the act cannot be renamed out of, and a page that also reports a
  // person's name would otherwise deliver "Ada" as the act it performed.
  return isObject(event) ? { ...rest, ...event } : { ...rest, name: event }
}

/**
 * What a page reports when something FAILED inside it. The door's prelude
 * turns a browser's private knowledge — a blocked library, a 404 module, a
 * reference error — into this, because a page's author never sees it run
 * and had, until now, no way to learn anything except by asking the person
 * watching to open DevTools.
 *
 * It is a fault, not an act: it never carries `event`, and the reader above
 * would drop it. Two readers, because they are two different facts.
 */
export const readPageFault = (message: unknown): JsonValue | undefined => {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return undefined
  const fault = (message as { [key: string]: JsonValue })["fault"]
  if (!isObject(fault) || typeof fault["code"] !== "string") return undefined
  return fault
}
