import type { IncomingMessage, ServerResponse } from 'node:http'
import {randomUUID} from 'node:crypto'
import {isObject} from '../utils/object.ts'
import {MediaType} from '../utils/media-type.ts'
import {SessionError} from './session-error.ts'
import {problemCode, problemStatus, type Problem} from '../adapters/http/problem-body.ts'

/** The runtime's refusal of one HTTP request: its status, the AIP-193 reason a
 * client branches on, and a message written for the person. */
export class HTTPError extends SessionError {
  readonly status: number
  constructor(status: number, message: string, reason?: string, options?: ErrorOptions) {
    super(problemCode(status), message, reason, options)
    this.status = status
  }
}

// HTTP carries the target in the path. The shared operation accepts one
// named argument regardless of how the caller reached it.
export function pathArguments(session: string, data: unknown) {
  if (!session) return data
  if (!isObject(data) || Object.hasOwn(data, 'sessionId')) throw new HTTPError(400, 'Supply the session identity once')
  return {...data, sessionId: session}
}

export function queryArguments(search?: string): Record<string, string> {
  const query = new URLSearchParams(search), data = Object.fromEntries(query)
  if (Object.keys(data).length !== query.size) throw new HTTPError(400, 'Repeated query argument')
  return data
}

/** The response owns its diagnostic reference, even before route admission.
 * Listener and runtime handlers reuse it; an incoming header cannot choose it. */
export function identifyRequest(response: ServerResponse): string {
  const retained = response.getHeader('x-berry-request-id')
  if (typeof retained === 'string') return retained
  const id = randomUUID()
  response.setHeader('x-berry-request-id', id)
  return id
}

/** Typed refusals explain themselves. The boundary chooses whether an unclassified
 * failure refuses an operation or interrupts transport; Error alone proves no
 * outage. Its original diagnostic is logged before this public projection. */
export function refusal(error: unknown, status = 409): Readonly<{status: number; body: {error: Problem}}> {
  const known = SessionError.from(error, new HTTPError(status, '', status === 409 ? 'REJECTED' : undefined))
  const responseStatus = known instanceof HTTPError ? known.status
    : known.reason === 'HISTORY_EXPIRED' || known.reason === 'OUTPUT_EXPIRED' ? 410 : problemStatus[known.code]
  return {status: responseStatus, body: {error: known.problem}}
}

export async function bodyBytes(request: IncomingMessage, maximum: number, mediaType = 'application/json'): Promise<Uint8Array> {
  try {
    if (new MediaType(request.headers['content-type']).essence !== mediaType
      || request.headers['content-encoding'] !== undefined) throw new Error('Unsupported representation')
  } catch {throw new HTTPError(415, 'Expected uncompressed ' + mediaType)}
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += (chunk as Buffer).length
    if (bytes > maximum) throw new HTTPError(413, `Request body exceeds ${maximum} bytes`)
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export async function body(request: IncomingMessage, maximum: number): Promise<unknown> {
  return readBody(await bodyBytes(request, maximum))
}

export function readBody(bytes: Uint8Array): unknown {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch (cause) { throw new HTTPError(400, 'Invalid UTF-8 JSON', undefined, {cause}) }
}

// Commands without a request representation reject both fixed and streaming
// bodies, including on the detached storage observation route.
export function noBody(request: IncomingMessage): void {
  if (request.headers['transfer-encoding'] !== undefined || (request.headers['content-length'] ?? '0') !== '0')
    throw new HTTPError(400, 'This operation does not accept a request body')
}
