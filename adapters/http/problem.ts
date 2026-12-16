import {internalMessage, problemCode, readProblem, responseProblem, unavailableMessage, type ProblemCode} from './problem-body.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {backoffDelay, retryAfter} from './retry-after.ts'
import {transportCode} from './transport-code.ts'
import {responseReference} from './logging.ts'

export type Domain = string

/** One failure as a client holds it: the wire problem's code, reason and
 * person-facing message, with the HTTP status, the request's support reference
 * and the server's Retry-After when a response carried them. */
export type Problem = Readonly<{
  domain: Domain
  destination?: string | undefined
  code: ProblemCode
  reason: string
  message?: string | undefined
  status?: number | undefined
  requestId?: string | undefined
  retryAfterMs?: number | undefined
}>

/** A failed request to a Berry API or the client's own failure, as a problem. */
export class ApiError extends Error {
  readonly problem: Problem
  constructor(problem: Problem, options?: ErrorOptions) {
    super(problemText(problem), options)
    this.name = 'ApiError'
    this.problem = Object.freeze({...problem})
  }
}

/** The request never received a response. Its cause stays inspectable; URLs,
 * credentials and transport bodies never become the problem's text. */
export function transportFailure(cause: unknown, destination?: string, online = globalThis.navigator?.onLine): ApiError {
  // Network hints cannot prove Internet reachability, or prevent a retry.
  const reason = transportCode(cause) ?? (online === false ? 'OFFLINE' : 'NETWORK')
  return new ApiError({domain: 'transport', ...(destination ? {destination} : {}), code: 'unavailable', reason}, {cause})
}

/** A response from `domain` that failed: its problem body when it carries one,
 * otherwise its status alone, where 429 is a request rate (RFC 6585). It
 * consumes the response body. */
export async function responseFailure(domain: string, response: Response): Promise<ApiError> {
  const wire = await responseProblem(response), now = Date.now(), code = problemCode(response.status)
  const delay = retryAfter(response.headers.get('retry-after'), now), requestId = responseReference(response)
  return new ApiError({
    ...wire ?? {domain, code, reason: response.status === 429 ? 'RATE_LIMITED' : code.toUpperCase()},
    status: response.status,
    ...(requestId ? {requestId} : {}),
    ...(delay !== null && Number.isFinite(delay) ? {retryAfterMs: delay} : {}),
  })
}

/** A refusal raised after the server committed its event-stream headers. */
export function streamFailure(data: unknown, response: Response): ApiError {
  const problem = isObject(data) && readProblem(data.body)
  if (!problem || typeof data.status !== 'number' || !Number.isInteger(data.status)
    || data.status < 400 || data.status > 599) throw new Error('Invalid runtime stream refusal')
  const requestId = responseReference(response)
  return new ApiError({...problem, status: data.status, ...(requestId && {requestId})})
}

/** The problem a refused call reports as its outcome, `{error, operationId}`:
 * nothing ran or was charged, and the operation is its support reference. */
export function contentProblem(content: unknown): Problem | undefined {
  if (!isObject(content) || !isObject(content.error)) return
  const wire = readProblem(content)
  // A routine can return any value. Only its exact refusal record denotes a
  // failure here; HTTP already distinguishes refusals from ordinary payloads.
  if (!wire || !hasKeys(content.error, Object.keys(wire))) return
  const operationId = content.operationId
  return {...wire, ...(typeof operationId === 'string' && /^[a-f0-9-]{36}$/.test(operationId) ? {requestId: operationId} : {})}
}

/** Every caught failure as one problem. Errors the client raised itself keep
 * their own text: Berry wrote it for the person. */
export function problemOf(error: unknown): Problem {
  if (error instanceof ApiError) return error.problem
  // Fetch boundaries already classify network failures. Local contract
  // validation also throws TypeError and its diagnostic names the missing input.
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) return transportFailure(error).problem
  if (error instanceof Error && error.message) return {domain: 'client', code: 'state', reason: 'CLIENT', message: error.message}
  return {domain: 'client', code: 'state', reason: 'UNKNOWN'}
}

/** Whether the same request may succeed unchanged later: Berry's own outage, a
 * lost transport, or a rate the person may wait out. Exhausted credits wait for
 * funding instead. A bounded, replay-safe exchange can also retry an
 * unclassified refusal. Continuous reconnect must not infer an outage from it. */
export function retryable(problem: Problem, options: {unclassified?: boolean} = {}): boolean {
  return problem.domain === 'transport' || problem.code === 'unavailable' || problem.reason === 'RATE_LIMITED' || problem.status === 408
    || options.unclassified === true && problem.code === 'conflict' && problem.reason === 'REJECTED'
}

export type Presented = Readonly<{
  severity: 'error' | 'warning'
  text: string
  /** A support reference for Berry's own failures; never the headline. */
  reference?: string | undefined
}>

const generic = 'Berry received no diagnostic for this request. Check the session history and the service logs before repeating the operation.'

export function presentProblem(problem: Problem): Presented {
  const {domain, code, reason, message} = problem
  if (domain === 'transport') {
    const target = problem.destination === 'runtime' ? 'Your Berry runtime' : 'The service'
    const text = reason === 'OFFLINE' || reason === 'ENETDOWN' ? 'Your device appears to be offline. Check your Wi-Fi or network connection.'
      : ['TIMEOUT', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(reason)
        ? `${target} did not respond in time. Check the connection and whether the service is running.`
      : ['ENOTFOUND', 'EAI_AGAIN'].includes(reason) ? `${target}'s address could not be found. Check your network or DNS settings.`
      : ['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_NOT_YET_VALID'].includes(reason)
        ? `A secure connection to ${target === 'Your Berry runtime' ? 'your Berry runtime' : target} could not be verified. Check your device's date and network settings.`
      : reason === 'ECONNREFUSED' ? `${target} is not accepting connections. Check that the service is running at the configured address.`
      : `${target} could not be reached. Check the network connection and the configured service address.`
    return {severity: 'error', text}
  }
  if (code === 'internal') return {severity: 'error', text: internalMessage(domain), reference: problem.requestId}
  if (code === 'unavailable' || (problem.status ?? 0) >= 500)
    return {severity: 'error', text: reason === 'INVALID_RESPONSE'
      ? 'The service sent an incomplete or unreadable response. Please try again.'
      : domain === 'client' ? generic : unavailableMessage, reference: problem.requestId}
  if (code === 'authority' && !message) return {severity: 'error', text: 'Check your access credentials and try again.'}
  if (code === 'capacity') return {severity: 'warning', text: message ?? 'Too many requests right now. Wait a moment and try again.'}
  const fallback = code === 'absent' ? 'The requested resource could not be found. Check its address and the selected service.'
    : code === 'invalid' ? 'The service rejected the request format. Check the required fields and their types.'
    : code === 'conflict' ? 'The request conflicts with the current state. Read the resource again before submitting a change.'
    : generic
  return {severity: 'error', text: message ?? (problem.status ? `HTTP ${problem.status}. ` : '') + fallback,
    ...((reason === 'REJECTED' || reason === 'BINDING_UNAVAILABLE') && problem.requestId ? {reference: problem.requestId} : {})}
}

/** A problem as one line of text, its reference included. */
export function problemText(problem: Problem): string {
  const {text, reference} = presentProblem(problem)
  return reference ? `${text} Reference: ${reference}` : text
}

/** What the person reads about any caught failure. */
export const noticeText = (error: unknown): string => problemText(problemOf(error))

/** A lost connection waits with bounded backoff while it may return and
 * otherwise stops with what the person reads. An ended stream has no error. */
export async function reconnect(error: unknown, failures: number, signal: AbortSignal,
  publish: (update: Readonly<{status: 'connecting' | 'offline'; error: string | undefined}>) => void): Promise<boolean> {
  if (signal.aborted) return false
  if (error !== undefined && !retryable(problemOf(error))) {publish({status: 'offline', error: noticeText(error)}); return false}
  publish({status: failures < 5 ? 'connecting' : 'offline', error: failures < 5 || error === undefined ? undefined : `${noticeText(error)} Berry will keep trying automatically.`})
  const minimum = error === undefined ? 0 : problemOf(error).retryAfterMs ?? 0
  const delay = Math.min(2147483647, backoffDelay(failures, minimum))
  await new Promise<void>(resolve => {
    const done = () => {clearTimeout(timer); resolve()}
    const timer = setTimeout(() => {signal.removeEventListener('abort', done); resolve()}, delay)
    signal.addEventListener('abort', done, {once: true})
  })
  return !signal.aborted
}
