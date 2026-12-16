import {secretInput} from './secret-input.ts'
import type {Connection, ConnectionChange} from '../server/provider-connections.ts'
import {revokeChatGPT, type ChatGPTAccount} from '../adapters/models/openai/sign-in.ts'
import {randomUUID} from 'node:crypto'
import type {SecretValue, SecretWrite} from '../adapters/secrets/secret-store.ts'
import type {SecretVault} from '../adapters/secrets/vault.ts'

const stored = 'provider.saved'
export const isStoredConnection = (uses: readonly string[]) => uses.includes(stored)
export const defaultConnectionId = 'key.default'
const assigned = (uses: readonly string[], destination: string) => uses.includes(destination) || uses.length === 1 && uses[0] === 'runtime.environment' && destination.startsWith('model:')

export class ProviderConnections {
  readonly #prefix: string
  readonly vault: SecretVault
  readonly key: string
  readonly destination: string
  readonly #ambient: string | undefined
  constructor(vault: SecretVault, key: string, destination: string, ambient: string | undefined) {
    this.vault = vault
    this.key = key
    this.destination = destination
    this.#ambient = ambient
    this.#prefix = 'saved.' + key + '.'
  }

  #saved(name: string, uses: readonly string[]) {return name.startsWith(this.#prefix) && isStoredConnection(uses)}

  async list() {
    const snapshot = await this.vault.inspect()
    const items: Connection[] = []
    for (const entry of snapshot.entries) {
      const active = entry.name === this.key && assigned(entry.uses, this.destination)
      if (!active && !this.#saved(entry.name, entry.uses)) continue
      const id = entry.origin ?? defaultConnectionId
      items.push({id, kind: id.startsWith('chatgpt.') ? 'chatgpt' : 'key', label: entry.hint || 'Default key', active})
    }
    if (this.#ambient) items.push({id: 'environment', label: 'Environment key', kind: 'environment', active: !snapshot.entries.some(entry => entry.name === this.key)})
    return {revision: snapshot.revision, items}
  }

  async account(id: string) {
    if (!/^chatgpt\.[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid ChatGPT connection')
    const selected = await this.vault.read(this.key)
    const record = selected?.origin === id ? selected : await this.vault.read(this.#prefix + id)
    if (!record || record.origin !== id) throw new Error('ChatGPT connection no longer exists')
    return JSON.parse(record.value) as ChatGPTAccount
  }

  async change(change: ConnectionChange | {action: 'create'; value: string; uses: readonly string[]}, revision: string | undefined, account?: ChatGPTAccount, signal: AbortSignal = AbortSignal.timeout(15000)) {
    const {action} = change
    const id = action === 'create' ? undefined : change.id
    const label = action === 'create' ? undefined : change.label?.trim()
    if ((action === 'add' || action === 'rename') && (!label || label.length > 60 || /[\x00-\x1f\x7f]/.test(label))) throw new Error('Enter a name of 1 to 60 characters')
    const value = action === 'create' || action === 'add' || action === 'replace'
      ? secretInput(account ? JSON.stringify(account) : change.value, account ? 'opaque' : 'provider-key') : undefined
    await this.vault.edit(revision, async entries => {
      signal.throwIfAborted()
      const active = entries[this.key]
      if (active && !assigned(active.uses, this.destination)) throw new Error('Credential belongs to another destination')
      const activeId = active?.origin ?? defaultConnectionId
      const name = active && id === activeId ? this.key : this.#prefix + id
      const entry = entries[name]
      const writes: SecretWrite[] = []
      const save = (name: string, entry: SecretValue) => writes.push({name, action: entries[name] ? 'replace' : 'create', entry})
      const remove = (name: string) => writes.push({name, action: 'remove'})
      const park = () => {if (active) save(this.#prefix + activeId, {...active, origin: activeId, uses: [stored]})}
      const use = (entry: SecretValue) => {
        const value = entry.origin?.startsWith('chatgpt.') ? entry.value : secretInput(entry.value, 'provider-key')
        if (entry !== active || value !== entry.value) save(this.key, {...entry, value, uses: [this.destination]})
      }
      const activate = (slot: string, selected: SecretValue) => {
        if (slot !== this.key) {park(); remove(slot)}
        use(selected)
      }
      if (value) {
        if (value === this.#ambient) throw new Error('This API key is managed by the runtime environment.')
        for (const [slot, candidate] of Object.entries(entries)) {
          if (slot !== this.key && !this.#saved(slot, candidate.uses)) continue
          if (account) {
            if (!candidate.origin?.startsWith('chatgpt.')) continue
            const prior = JSON.parse(candidate.value) as ChatGPTAccount
            if (prior.client !== account.client) continue
            if (prior.subject !== account.subject) throw new Error('OpenAI returned a different account')
            activate(slot, {...candidate, value})
          } else {
            if (candidate.value !== value) continue
            if (action !== 'add' && slot !== name) throw new Error('This API key is already saved. Select its existing connection.')
          }
          return writes
        }
      }
      if (action === 'create') {
        writes.push({action, name: this.key, entry: {value: value!, uses: change.uses, hint: ''}})
      } else if (action === 'add') {
        const newId = (account ? 'chatgpt.' : 'key.') + randomUUID()
        const record = {origin: newId, hint: label!, value: value!, uses: [stored]}
        if (account) {park(); use(record)}
        else if (active || this.#ambient) save(this.#prefix + newId, record)
        else use(record)
      } else if (action === 'activate' && id === 'environment' && this.#ambient) {
        if (active) {park(); remove(this.key)}
      } else {
        if (typeof id !== 'string' || !/^(key|chatgpt)\.[a-zA-Z0-9-]+$/.test(id) || !entry || (entry.origin ?? defaultConnectionId) !== id) throw new Error('Connection changed. Open the provider again.')
        if (action === 'rename') save(name, {...entry, hint: label!})
        else if (action === 'replace') {
          if (id.startsWith('chatgpt.')) throw new Error('Sign in again to replace this connection')
          save(name, {...entry, value: value!})
        } else if (action === 'activate') activate(name, entry)
        else if (action === 'remove') {
          if (id.startsWith('chatgpt.')) await revokeChatGPT(JSON.parse(entry.value), signal)
          if (name === this.key && !this.#ambient) {
            for (const [saved, candidate] of Object.entries(entries)) {
              if (!this.#saved(saved, candidate.uses)) continue
              // A malformed saved key can still be replaced or removed by the operator.
              try {use(candidate)} catch (error) {if (error instanceof TypeError) continue; throw error}
              remove(saved)
              return writes
            }
          }
          remove(name)
        } else throw new Error('Unknown connection action')
      }
      return writes
    })
  }
}
