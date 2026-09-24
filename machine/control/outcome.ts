import type { Address } from "../history/address.ts"

/** The statuses a call can end in, as the canon names them: OpenAI, MCP tasks and OpenTelemetry say `completed`,
 * `failed` and `cancelled`; Temporal says "Timed Out"; A2A names an "unknown or indeterminate" state. */
export const STATUSES = ["completed", "failed", "cancelled", "timed_out", "unknown"] as const
export type Status = (typeof STATUSES)[number]

/** How a call ended: its status and the value it ended with. A completed or failed call carries a value; the
 * others may carry a reason. */
export class Outcome {
  readonly status: Status
  readonly value: Address | undefined

  constructor(status: Status, value: Address | undefined) {
    if (!STATUSES.includes(status)) throw new Error(`invalid status: ${status}`)
    if ((status === "completed" || status === "failed") && value === undefined) throw new Error(`a ${status} call carries a value`)
    this.status = status
    this.value = value
  }
}
