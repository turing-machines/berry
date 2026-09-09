import type { ServerResponse } from "node:http"

/** The door's answer: every door of the machine answers under the one
 * CORS header, a page or a receipt as JSON, and one fault shape —
 * `{ fault: { code, hint? } }` — so a client reads every refusal the same
 * way whichever door refused. */

export const headers = (extra: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> =>
  ({ "access-control-allow-origin": "*", ...extra })

export const answer = (response: ServerResponse, status: number, body: unknown, extra: Readonly<Record<string, string>> = {}): void => {
  response.writeHead(status, headers({ "content-type": "application/json", ...extra }))
  response.end(JSON.stringify(body))
}

export const fault = (response: ServerResponse, status: number, code: string, hint?: string): void => {
  answer(response, status, { fault: { code, ...(hint === undefined ? {} : { hint }) } })
}
