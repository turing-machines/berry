import {isObject} from '../../utils/object.ts'

export const problemCodes = ['invalid', 'absent', 'conflict', 'capacity', 'authority', 'state', 'internal', 'unavailable'] as const
export type ProblemCode = typeof problemCodes[number]
export type Problem = Readonly<{code: ProblemCode; reason: string; domain: string; message: string}>
export const problemStatus: Readonly<Record<ProblemCode, number>> = Object.freeze({invalid: 400, absent: 404, conflict: 409, capacity: 429, authority: 403, state: 409, internal: 500, unavailable: 503})
export const unavailableMessage = 'The service is temporarily unavailable. Retry reads after a short wait. For a write, check whether it took effect before submitting it again.'
export const internalMessage = (source: string) => source === 'runtime'
  ? 'The runtime could not confirm the result. Check session history before retrying. Use the request reference to find the failure in the runtime log.'
  : 'The service could not confirm the result. Check whether the change took effect before retrying. Use the request reference to find the failure in the service log.'
export function problemCode(status: number): ProblemCode {
  return status === 401 || status === 403 ? 'authority' : status === 404 || status === 410 ? 'absent'
    : status === 409 || status === 412 ? 'conflict' : status === 429 ? 'capacity' : status === 500 ? 'internal' : status >= 500 ? 'unavailable' : 'invalid'
}
const reasonPattern = /^[A-Z][A-Z0-9_]{0,61}[A-Z0-9]$/, domainPattern = /^[a-z][a-z0-9.-]{0,127}$/
const control = /[\u0000-\u001f\u007f]/, controls = new RegExp(control.source + '+', 'g')
export const problemLayout = {codes: problemCodes, reason: reasonPattern.source, domain: domainPattern.source, control: control.source, messageLength: 1024, responseBytes: 4096}
export const isReason = (value: unknown): value is string => typeof value === 'string' && reasonPattern.test(value)
const domain = (value: unknown): value is string => typeof value === 'string' && domainPattern.test(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= problemLayout.messageLength && !control.test(value)

// Operator diagnostics never cross the wire for an unavailable service.
export function problemBody(source: string, problem: Omit<Problem, 'domain'>): {error: Problem} {
  const {code, reason} = problem
  const message = typeof problem.message === 'string' ? problem.message.replace(controls, ' ').trim().slice(0, problemLayout.messageLength) : ''
  if (!domain(source) || !problemCodes.includes(code) || !isReason(reason) || !message) throw new Error('Invalid problem')
  return {error: code === 'internal' ? {code, reason: 'INTERNAL', domain: source, message: internalMessage(source)}
    : code === 'unavailable' ? {code, reason: 'UNAVAILABLE', domain: source, message: unavailableMessage}
    : {code, reason, domain: source, message}}
}

export function readProblem(value: unknown): Problem | undefined {
  const error = isObject(value) && value.error
  if (!isObject(error)
    || !problemCodes.includes(error.code as ProblemCode) || !isReason(error.reason) || !domain(error.domain) || !text(error.message)) return
  return Object.freeze({code: error.code as ProblemCode, reason: error.reason, domain: error.domain, message: error.message})
}

export async function responseProblem(response: Response, maximum = problemLayout.responseBytes): Promise<Problem | undefined> {
  if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '') || !response.body) {
    await response.body?.cancel().catch(() => {}); return
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maximum) {await reader.cancel().catch(() => {}); return}
      chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.byteLength}
    return readProblem(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)))
  } catch {await reader.cancel().catch(() => {}); return}
  finally {reader.releaseLock()}
}
