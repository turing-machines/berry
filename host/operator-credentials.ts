import {environmentSecretFormat, secretInput} from './secret-input.ts'
import {refreshChatGPT, type ChatGPTAccount} from '../adapters/models/openai/sign-in.ts'
import {defaultConnectionId, isStoredConnection, ProviderConnections} from './provider-connections.ts'
import {runtimeSecretName} from '../utils/secret-name.ts'
import {mkdir, stat} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {operatorDirectory} from './operator-directory.ts'
import {SecretVault} from '../adapters/secrets/vault.ts'
import type {CredentialAccess, CredentialSource} from './credential-access.ts'

const environmentUse = 'runtime.environment'

// Operator choices live outside executable packages and History. Each use
// checks the original vault revision and destination, including after restart.
export class OperatorCredentials {
  readonly #directory: string
  readonly #environment: Readonly<Record<string, string | undefined>>
  constructor(directory = operatorDirectory(), environment: Readonly<Record<string, string | undefined>> = process.env) {
    this.#directory = join(directory, 'resources')
    this.#environment = environment
  }

  #vault(signal: AbortSignal) {return SecretVault.load('local-resources', this.#directory, {signal})}

  async connections<T>(key: string, destination: string, signal: AbortSignal, visit: (manager: ProviderConnections) => Promise<T>) {
    await mkdir(dirname(this.#directory), {recursive: true, mode: 0o700})
    const vault = await this.#vault(signal)
    try {return await visit(new ProviderConnections(vault, key, destination, this.#environment[key]))}
    finally {vault.close()}
  }

  async open(signal: AbortSignal, runtimeDestinations?: ReadonlyMap<string, string>): Promise<CredentialSource> {
    // The placement can consume its own runtime environment at a known destination.
    // An explicitly enrolled destination also fences replacement and recovery.
    function target(name: string, uses: readonly string[]) {
      const destinations = uses.filter(use => use !== environmentUse)
      if (destinations.length > 1) throw new Error('Operator credential requires one destination')
      return destinations[0] ?? runtimeDestinations?.get(name)
    }
    signal.throwIfAborted()
    if (!await stat(this.#directory, {throwIfNoEntry: false})) return this.#environment
    const vault = await this.#vault(signal)
    try {
      const saved: Record<string, CredentialAccess> = Object.create(null)
      for (const {name, uses} of (await vault.inspect()).entries) {
        if (isStoredConnection(uses) || !target(name, uses)) continue
        const entry = await vault.read(name)
        if (!entry) continue
        const destination = target(name, entry.uses)
        if (!destination) continue
        const account = entry.origin?.startsWith('chatgpt.') ? entry.origin : undefined
        const revision = account ?? entry.version
        saved[name] = {revision, destination, read: async (requested, lifetime) => {
          if (requested !== destination) throw new Error('Selected credential is unavailable')
          const current = await this.#vault(lifetime)
          try {
            const selected = await current.read(name)
            lifetime.throwIfAborted()
            if (account) {
              if (selected?.origin !== account || target(name, selected.uses) !== destination) throw new Error('Selected account is unavailable')
              let grant = JSON.parse(selected.value) as ChatGPTAccount
              if (grant.expires > Date.now() + 60000) return grant.access
              await current.edit(undefined, async entries => {
                const active = entries[name]
                if (!active || active.origin !== account || target(name, active.uses) !== destination) throw new Error('Selected account is unavailable')
                grant = JSON.parse(active.value)
                if (grant.expires > Date.now() + 60000) return []
                grant = await refreshChatGPT(grant, lifetime)
                return [{action: 'replace', name, entry: {...active, value: JSON.stringify(grant)}}]
              })
              return grant.access
            }
            if (selected?.version !== revision || target(name, selected.uses) !== destination) throw new Error('Selected credential is unavailable')
            return selected.value
          } finally {current.close()}
        }}
      }
      // A saved choice remains authoritative if an ambient key also exists.
      return Object.assign(Object.create(this.#environment), saved)
    } finally {vault.close()}
  }

  // The profile selects the runtime. A launch reads one
  // authenticated snapshot so concurrent rotation cannot mix revisions.
  readonly environment = async (signal: AbortSignal): Promise<Record<string, string>> => {
    signal.throwIfAborted()
    if (!await stat(this.#directory, {throwIfNoEntry: false})) return {}
    const vault = await this.#vault(signal)
    try {
      const values = await vault.valuesFor(environmentUse)
      signal.throwIfAborted()
      return values
    } finally {vault.close()}
  }

  async list(signal: AbortSignal) {
    signal.throwIfAborted()
    if (!await stat(this.#directory, {throwIfNoEntry: false})) return {revision: '', entries: [] as readonly Readonly<{name: string; uses: readonly string[]; hint: string; origin?: string}>[]}
    const vault = await this.#vault(signal)
    try {
      const snapshot = await vault.inspect()
      return {...snapshot, entries: snapshot.entries.filter(entry => !isStoredConnection(entry.uses) && !entry.origin)}
    }
    finally {vault.close()}
  }

  setEnvironment(name: string, value: string | null, signal: AbortSignal, destination?: string) {
    if (!runtimeSecretName.test(name)) throw new TypeError('Invalid runtime environment name')
    return this.#save(name, value, destination ? [environmentUse, destination] : [environmentUse], signal)
  }

  save(name: string, value: string, destination: string, signal: AbortSignal, expected?: string | null) {
    return this.#save(name, value, [destination], signal, expected)
  }

  async #save(name: string, value: string | null, uses: string[], signal: AbortSignal, expected?: string | null) {
    // The operator owns the profile directory. The vault creates its own child.
    signal.throwIfAborted()
    await mkdir(dirname(this.#directory), {recursive: true, mode: 0o700})
    const vault = await this.#vault(signal)
    try {
      const current = await vault.read(name)
      if (current?.origin?.startsWith('chatgpt.')) throw new Error('Manage this account in provider connections')
      if (expected !== undefined && (current?.version ?? null) !== expected) throw new Error('Resource credential changed')
      if (!current && value === null) return
      const destination = current?.uses.find(use => use !== environmentUse) ?? uses.find(use => use !== environmentUse)
      if (destination) {
        if (uses.some(use => use !== destination && use !== environmentUse)) throw new Error('Credential belongs to another destination')
        const manager = new ProviderConnections(vault, name, destination, this.#environment[name])
        const id = current?.origin ?? defaultConnectionId
        await manager.change(value === null ? {action: 'remove', id}
          : current ? {action: 'replace', id, value} : {action: 'create', value, uses}, current?.revision, undefined, signal)
        return
      }
      if (value === null) {
        if (current) await vault.write(current.revision, {action: 'remove', name})
        return
      }
      value = secretInput(value, environmentSecretFormat(name))
      if (current?.value === value) return
      const revision = current?.revision ?? (await vault.inspect()).revision
      signal.throwIfAborted()
      await vault.write(revision, {name, action: current ? 'replace' : 'create', entry: {value, uses, hint: current?.hint ?? ''}})
    } finally {vault.close()}
  }
}
