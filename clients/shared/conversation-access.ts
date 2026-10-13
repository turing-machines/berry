import type {ConversationSettings} from '../../server/protocol.ts'
import {ObservableState} from './state.ts'

// Transport is supplied by the authenticated application or by an installed
// catalog's scoped bridge. Neither presentation owns grants or activation.
export interface ConversationAccessPort {
  read(signal: AbortSignal): Promise<ConversationSettings>
  select(version: number, permissions: readonly string[], signal: AbortSignal): Promise<ConversationSettings>
}
export type AccessSnapshot = Readonly<{settings?: ConversationSettings; pending?: readonly string[]; busy: boolean; error?: string}>

// A disposable observation of the domain owner. One mutation protocol for the
// static client and generated catalog; no optimistic grant and no write replay.
export class ConversationAccess extends ObservableState<AccessSnapshot> {
  readonly #port: ConversationAccessPort
  #lifetime: AbortController | undefined
  #revision = 0
  constructor(port: ConversationAccessPort) {super({busy: false}); this.#port = port}

  open(): () => void {
    if (this.#lifetime) throw new Error('Conversation access is already observed')
    const controller = new AbortController()
    this.#lifetime = controller
    this.replace({busy: false})
    let timer: ReturnType<typeof setTimeout> | undefined
    const observe = async () => {
      await this.refresh()
      if (!controller.signal.aborted) timer = setTimeout(() => {void observe()}, 1000)
    }
    void observe()
    return () => {
      controller.abort(); clearTimeout(timer)
      if (this.#lifetime !== controller) return
      this.#lifetime = undefined
      // A retired view retains the last domain receipt. Pending transport work
      // and its errors belong to the ended observation, not the saved document.
      const {settings} = this.state
      this.replace(settings ? {settings, busy: false} : {busy: false})
    }
  }

  async refresh(): Promise<void> {
    const lifetime = this.#lifetime
    if (!lifetime || this.state.busy) return
    const revision = ++this.#revision
    try {
      const settings = await this.#port.read(AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]))
      if (!lifetime.signal.aborted && revision === this.#revision) this.replace({settings, busy: false})
    } catch (error) {
      if (!lifetime.signal.aborted && revision === this.#revision)
        this.replace({...this.state, error: error instanceof Error ? error.message : 'Current access is unavailable'})
    }
  }

  async choose(id: string, enabled: boolean): Promise<void> {
    const {settings, busy, error} = this.state, lifetime = this.#lifetime
    if (!lifetime || !settings || busy || error) return
    const choice = settings.choices.find(choice => choice.id === id)
    if (!choice || enabled && !choice.available || settings.permissions.includes(id) === enabled) return
    const permissions = enabled ? [...settings.permissions, id] : settings.permissions.filter(value => value !== id)
    ++this.#revision // A late pre-write read cannot overwrite the receipt.
    this.replace({settings, pending: permissions, busy: true})
    try {
      const result = await this.#port.select(settings.version, permissions, AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]))
      if (!lifetime.signal.aborted) this.replace({settings: result, busy: false})
    } catch (error) {
      if (!lifetime.signal.aborted) this.replace({settings, busy: false,
        error: (error instanceof Error ? error.message : 'Access change is unconfirmed') + ' Read current access before applying again.'})
    }
  }
}
