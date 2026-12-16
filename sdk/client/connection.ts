import {isObject} from '../../utils/object.ts'

export const defaultResponseBytes = 8 * 1024 * 1024

export type Connection = Readonly<{url: string; token: string}>

function localHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost')
}

function reachable(url: URL): boolean {
  return !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:' && localHost(url.hostname))
}

export function viewAddress(value: unknown, runtime: string): string {
  if (!isObject(value) || typeof value.url !== 'string') throw new Error('Invalid browser view address')
  const url = new URL(value.url)
  if (!reachable(url) || localHost(url.hostname) && !localHost(new URL(runtime).hostname))
    throw new Error('Runtime has no browser-reachable view address')
  return url.href
}

export function runtimeAddress(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid runtime address')
  const url = new URL(value)
  if (!reachable(url) || url.search || url.hash) {
    throw new Error('Use an HTTPS runtime address or local HTTP address')
  }
  return url.href.replace(/\/$/, '')
}

export function connection(value: unknown): Connection {
  if (!isObject(value)) throw new Error('Invalid runtime connection')
  const address = runtimeAddress(value.url)
  if (typeof value.token !== 'string' || !/^[\x21-\x7e]+$/.test(value.token)) throw new Error('Runtime bearer token required')
  return Object.freeze({url: address, token: value.token})
}
