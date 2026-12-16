import type {LookupAddress} from 'node:dns'
import {isIP} from 'node:net'
import {logError, type Logger} from '../../utils/log.ts'
import {isObject} from '../../utils/object.ts'
import {interrupted} from '../../utils/promise.ts'
import {benchmarkAddress, systemAddresses, type AddressLookup, type WebReader} from './client.ts'
import {transportCode} from './transport-code.ts'
import {WebError} from './web-url.ts'

const synthetic = (answers: LookupAddress[]) => answers.length > 0 && answers.every(a => a.family === 4 && benchmarkAddress(a.address))
const localSuffix = /\.(?:localhost|local|internal|lan|home|arpa|invalid|test|example|onion)$/

async function records(http: WebReader, name: string, type: 1 | 28, signal: AbortSignal): Promise<LookupAddress[]> {
  // A fixed HTTPS literal breaks the dependency on the system resolver.
  // Never send the resource URL, request headers or body to the resolver.
  const url = new URL('https://8.8.8.8/resolve')
  url.searchParams.set('name', name)
  url.searchParams.set('type', type === 1 ? 'A' : 'AAAA')
  const response = await http.read(url.href, 65536, signal, {redirects: false})
  const invalid = () => new WebError('dns_error', 'Public DNS did not return a complete answer for the requested host')
  if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers['content-type'] ?? '')) throw invalid()
  let data: unknown
  try {data = JSON.parse(response.bytes.toString('utf8'))} catch {throw invalid()}
  if (!isObject(data) || data.Status !== 0 || data.TC !== false || !Array.isArray(data.Question) || data.Question.length !== 1
    || data.Question[0]?.name !== name + '.' || data.Question[0]?.type !== type
    || data.Answer !== undefined && !Array.isArray(data.Answer)) throw invalid()
  const answers: LookupAddress[] = [], family = type === 1 ? 4 : 6
  for (const record of data.Answer ?? []) {
    if (!isObject(record)) throw invalid()
    if (record.type === 5) continue // CNAME
    if (record.type !== type || typeof record.data !== 'string' || isIP(record.data) !== family) throw invalid()
    answers.push({address: record.data, family})
  }
  return answers
}

// Some local proxies synthesize benchmark addresses even for nonexistent
// names. Only that resolver behaviour warrants independent public resolution.
// PublicHttp still checks and pins every resulting address on every hop.
export function webLookup(http: WebReader, log?: Logger, system: AddressLookup = systemAddresses): AddressLookup {
  const pending = new Map<string, {stop: AbortController; result: Promise<LookupAddress[]>; readers: number}>()
  async function resolve(name: string, signal: AbortSignal) {
    const probe = await system('berry.invalid.', signal).catch(error => {
      if (transportCode(error) === 'ENOTFOUND') return []
      throw error
    })
    signal.throwIfAborted()
    if (!synthetic(probe)) return []

    const operation = log?.start('web.dns', {reason: 'synthetic_address'})
    try {
      const [v4, v6] = await Promise.all([records(http, name, 1, signal), records(http, name, 28, signal)])
      if (!v4.length && !v6.length) throw new WebError('dns_error', 'Public DNS returned no addresses for the requested host')
      operation?.end('debug', {outcome: 'completed', count: v4.length + v6.length})
      return [...v4, ...v6]
    } catch (error) {
      operation?.end('warn', {...logError(error), outcome: signal.aborted ? 'cancelled' : 'failed'})
      throw error
    }
  }
  return async (hostname, signal) => {
    const addresses = await system(hostname, signal)
    if (!synthetic(addresses)) return addresses
    const name = hostname.replace(/\.$/, '')
    if (name.length > 253 || !name.includes('.') || localSuffix.test(name)
      || !name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return addresses
    signal.throwIfAborted()

    // Concurrent searches share only the active lookup. The last reader
    // cancels outstanding DNS work and later requests resolve afresh.
    let task = pending.get(name)
    if (!task) {
      const stop = new AbortController()
      task = {stop, result: resolve(name, stop.signal), readers: 0}
      pending.set(name, task)
    }
    task.readers++
    try {return await interrupted(task.result, signal)}
    finally {
      if (--task.readers === 0) {
        pending.delete(name)
        task.stop.abort()
      }
    }
  }
}
