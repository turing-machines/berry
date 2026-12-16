import {randomUUID} from 'node:crypto'
import type {ChildProcess} from 'node:child_process'
import type {CredentialAccess, CredentialSource} from '../host/credential-access.ts'
import {interrupted} from '../utils/promise.ts'
import {isObject} from '../utils/object.ts'
import type {Redactor} from './evidence.ts'

// Environment credentials have no vault revision. Pin this grant for the experiment
// and recheck the selected value at use, including after a subject restart.
export function credentialGrant(destination: string, name: string, source: CredentialSource): CredentialAccess | undefined {
  const value = source[name]
  if (typeof value !== 'string') return value?.destination === destination ? value : undefined
  return {revision: randomUUID(), destination, async read(target, signal) {
    signal.throwIfAborted()
    if (target !== destination || source[name] !== value) throw new Error('Selected credential is unavailable')
    return value
  }}
}

// The supervisor lends only explicitly selected destinations to a trusted evaluation
// worker. Custody verifies each use. The subject never inherits the operator's vault.
export function lendCredentials(child: ChildProcess, grants: Readonly<Record<string, CredentialAccess>>, signal: AbortSignal, remember: (value: string) => void) {
  const disconnected = new AbortController(), lifetime = AbortSignal.any([signal, disconnected.signal])
  child.once('disconnect', () => disconnected.abort())
  child.on('message', async request => {
    if (!isObject(request) || typeof request.credentialRequest !== 'string') return
    const id = request.credentialRequest
    let value: string | undefined
    try {
      const access = Object.hasOwn(grants, String(request.key)) ? grants[String(request.key)] : undefined
      if (access && request.destination === access.destination) value = await access.read(access.destination, lifetime)
      if (value) remember(value)
    } catch { /* A replaced or withdrawn grant refuses the original use. */ }
    if (child.connected) child.send({credentialReply: id, value}, () => {})
  })
}

export function borrowCredential(key: string, selection: Pick<CredentialAccess, 'destination' | 'revision'>, redactor: Redactor): CredentialAccess {
  return {...selection, async read(destination, signal) {
    signal.throwIfAborted()
    const id = randomUUID(), reply = Promise.withResolvers<string>()
    const receive = (message: unknown) => {
      if (!isObject(message) || message.credentialReply !== id) return
      if (typeof message.value !== 'string') {reply.reject(new Error('Selected credential is unavailable')); return}
      redactor.remember(message.value)
      reply.resolve(message.value)
    }
    const disconnected = () => reply.reject(new Error('Credential supervisor disconnected'))
    process.on('message', receive).once('disconnect', disconnected)
    try {
      if (!process.connected || !process.send) throw new Error('Missing credential supervisor')
      process.send({credentialRequest: id, key, destination}, error => {if (error) reply.reject(error)})
      return await interrupted(reply.promise, signal)
    } finally {process.off('message', receive).off('disconnect', disconnected)}
  }}
}
