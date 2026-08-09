import type { ServerResponse } from "node:http"
import type { MachineEvent } from "../machine/types.ts"

/**
 * Observation fan-out (§7): transient MachineEvents stream to connected
 * surfaces. Observation never becomes a second commit path — reconnecting
 * surfaces derive state from the store through the Machine API.
 */
export class EventHub {
  private readonly clients = new Set<ServerResponse>()

  observer = (event: MachineEvent): void => {
    const line = `data: ${JSON.stringify(event)}\n\n`
    for (const client of this.clients) {
      client.write(line)
    }
  }

  subscribe(response: ServerResponse): void {
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    })
    response.write(": connected\n\n")
    this.clients.add(response)
    response.on("close", () => {
      this.clients.delete(response)
    })
  }
}
