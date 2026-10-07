import {Api, ApiError} from '../../shared/api.ts'
import type {Environment} from './platform/contracts.ts'
import {readClientState} from './client-storage.ts'

type Inspection = Awaited<ReturnType<Api['inspectBundle']>>
type Review = Awaited<ReturnType<Api['reviewInstallation']>>
type Proposal = Readonly<{id: string; name: string; root: string; permissions: readonly string[];
  prepared?: string | undefined; review?: Review | undefined; uncertain?: boolean}>
type Snapshot = Readonly<{ready: boolean; busy: boolean; proposal?: Proposal | undefined; inspection?: Inspection | undefined;
  installed?: boolean; error?: string | undefined}>

// A resumable client form, scoped to one machine generation. The server owns
// bundle bytes, accepted preparations and installation membership.
export class BundleInstaller {
  readonly #api: Api
  readonly #environment: Pick<Environment, 'storage' | 'identity' | 'pickBundle'>
  readonly #key: string
  readonly #lifetime = new AbortController()
  readonly #listeners = new Set<() => void>()
  #snapshot: Snapshot = {ready: false, busy: false}
  #writes: Promise<void> = Promise.resolve()
  constructor(api: Api, environment: Pick<Environment, 'storage' | 'identity' | 'pickBundle'>, machineId: string, generation: number) {
    this.#api = api; this.#environment = environment
    this.#key = `${machineId}/${generation}/bundle-proposal`
  }
  snapshot = () => this.#snapshot
  subscribe = (listener: () => void) => {this.#listeners.add(listener); return () => {this.#listeners.delete(listener)}}
  #publish(change: Partial<Snapshot>) {this.#snapshot = {...this.#snapshot, ...change}; for (const listener of this.#listeners) listener()}
  async #save(proposal: Proposal | undefined) {
    const bytes = JSON.stringify(proposal ?? null)
    const write = this.#writes.catch(() => {}).then(() => this.#environment.storage.write(this.#key, bytes))
    this.#writes = write
    await write
    this.#publish({proposal})
  }
  async #run(operation: (signal: AbortSignal) => Promise<void>, picking = false) {
    if (this.#snapshot.busy || this.#lifetime.signal.aborted) return
    this.#publish({busy: true, error: undefined})
    try {await operation(picking ? this.#lifetime.signal : AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(30000)]))}
    catch (error) {if (!this.#lifetime.signal.aborted) this.#publish({error: error instanceof Error ? error.message : 'Installation could not be completed'})}
    finally {if (!this.#lifetime.signal.aborted) this.#publish({ready: true, busy: false})}
  }
  async load() {
    await this.#run(async signal => {
      const value = await readClientState(this.#environment.storage, this.#key, this.#api.url)
      const saved: Proposal | null = value ? JSON.parse(value) : null
      if (!saved) return
      if (typeof saved.id !== 'string' || typeof saved.name !== 'string' || typeof saved.root !== 'string'
        || !Array.isArray(saved.permissions) || saved.permissions.some(id => typeof id !== 'string')) throw new Error('Saved installation proposal is unreadable')
      this.#publish({proposal: saved})
      await this.#inspect(signal)
      await this.#reconcile(signal)
    })
  }
  async #inspect(signal: AbortSignal) {
    const proposal = this.#snapshot.proposal
    if (!proposal) return
    const inspection = await this.#api.inspectBundle(proposal.root, signal)
    signal.throwIfAborted()
    this.#publish({inspection})
  }
  async #reconcile(signal: AbortSignal) {
    const proposal = this.#snapshot.proposal
    if (!proposal) return
    const selected = (await this.#api.installations(signal)).find(item => item.id === proposal.id)
    if (!selected) {this.#publish({installed: false}); return}
    let prepared = proposal.prepared
    const requested = proposal.review?.selection.permissions
    let same = selected.preparation === prepared
    if (requested !== undefined) {
      const receipt = selected.preparation && (await this.#api.preparations(signal)).find(item => item.root === selected.preparation)
      const permissions = receipt ? receipt.installation.permissions : selected.permissions
      same = permissions !== undefined && JSON.stringify([...permissions].sort()) === JSON.stringify([...requested].sort())
      if (same) prepared = selected.preparation
    }
    if (selected.root !== proposal.root || !same)
      throw new Error('This installation has changed. Review it in your installed agents before proceeding.')
    this.#publish({installed: true})
    await this.#save({...proposal, prepared, uncertain: false})
  }
  async choose() {
    // No asynchronous read precedes the picker: web requires the button gesture.
    await this.#run(async lifetime => {
      const file = await this.#environment.pickBundle?.(64 * 1024 * 1024)
      if (!file) return
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30000)])
      signal.throwIfAborted()
      const root = await this.#api.admit(file.bytes, signal)
      const existing = (await this.#api.installations(signal)).find(item => item.root === root)
      await this.#save({id: existing?.id ?? this.#environment.identity(), name: file.name, root, permissions: [],
        ...(existing?.preparation ? {prepared: existing.preparation} : {})})
      this.#publish({inspection: undefined, installed: !!existing})
      await this.#inspect(signal)
    }, true)
  }
  async permission(id: string) {
    const proposal = this.#snapshot.proposal
    if (!proposal || this.#snapshot.busy || proposal.review || this.#snapshot.installed
      || !this.#snapshot.inspection?.permissions.some(item => item.id === id)) return
    await this.#run(async () => {
      const permissions = proposal.permissions.includes(id) ? proposal.permissions.filter(item => item !== id) : [...proposal.permissions, id]
      await this.#save({...proposal, permissions, prepared: undefined, review: undefined})
    })
  }
  async refresh() {
    await this.#run(async signal => {
      const proposal = this.#snapshot.proposal
      if (!proposal) return
      await this.#reconcile(signal)
      if (this.#snapshot.installed) return
      await this.#save({...proposal, prepared: undefined, review: undefined, uncertain: false})
      await this.#inspect(signal)
    })
  }
  async review() {
    await this.#run(async signal => {
      const proposal = this.#snapshot.proposal, inspection = this.#snapshot.inspection
      if (!proposal || !inspection || this.#snapshot.installed) return
      if (inspection.problems.length || inspection.permissions.some(item => !proposal.permissions.includes(item.id)))
        throw new Error('Review each required permission and resolve the reported bundle problems before continuing')
      const deferred = !!inspection.package.agents && inspection.permissions.some(item => !item.available)
      const prepared = inspection.package.agents && !deferred ? await this.#api.prepare(proposal.root, proposal.permissions, signal) : undefined
      const next = {...proposal, prepared: prepared?.root, review: undefined, uncertain: false}
      await this.#save(next)
      const review = await this.#api.reviewInstallation(proposal.id, 0, prepared?.root ?? proposal.root, signal, deferred ? proposal.permissions : undefined)
      await this.#save({...next, review})
    })
  }
  async confirm() {
    await this.#run(async signal => {
      const proposal = this.#snapshot.proposal
      if (!proposal?.review || this.#snapshot.installed) return
      const pending = {...proposal, uncertain: true}
      await this.#save(pending)
      try {
        await this.#api.applyInstallation(proposal.id, 0, proposal.prepared ?? proposal.root, proposal.review.review, signal, proposal.review.selection.permissions)
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) await this.#save({...pending, review: undefined, uncertain: false})
        // Reads never retry a write. Retrying the proposal retains the same ID
        // and expected version, including after an interrupted acknowledgement.
        await this.#reconcile(signal).catch(() => {})
        if (!this.#snapshot.installed) throw error
      }
      await this.#reconcile(signal)
      if (!this.#snapshot.installed) throw new Error('Installation receipt is not yet observable. Check its status before trying again.')
    })
  }
  async discard() {
    if (this.#snapshot.proposal?.uncertain) return
    await this.#run(async () => {await this.#save(undefined); this.#publish({inspection: undefined, installed: false})})
  }
  close() {this.#lifetime.abort(); this.#listeners.clear()}
}
