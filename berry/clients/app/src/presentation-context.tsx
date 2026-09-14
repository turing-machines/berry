import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react"
import { shellOf } from "./shell.ts"
import { uiStore } from "./ui-state.ts"
import { UNREADY_PRESENTATION, type WorkspacePresentation } from "./workspace-presentation.ts"

export const WorkspacePresentationContext = createContext<WorkspacePresentation | undefined>(undefined)
export const useWorkspacePresentation = () => useContext(WorkspacePresentationContext)
const emptySnapshot = () => UNREADY_PRESENTATION
const noopSubscribe = () => () => {}
export const usePresentationSnapshot = (store: WorkspacePresentation | undefined) => useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.snapshot ?? emptySnapshot)

/** The renderer owns persistence; the native shell only asks for its acknowledgement. */
export class PresentationLifecycle {
  readonly #stores = new Map<WorkspacePresentation, number>()
  #epoch = 0
  add(store: WorkspacePresentation): () => void {
    this.#stores.set(store, (this.#stores.get(store) ?? 0) + 1)
    return () => {
      const references = (this.#stores.get(store) ?? 1) - 1
      this.#stores.set(store, references)
      if (references > 0) return
      store.close()
      void store.flush().then(() => { if (this.#stores.get(store) === 0) this.#stores.delete(store) }).catch(() => {})
    }
  }
  release(): void { this.#epoch++; for (const store of this.#stores.keys()) store.release() }
  async prepare(): Promise<{ ready: boolean; reason?: string }> {
    const epoch = this.#epoch
    try { uiStore.flush(true) }
    catch { return { ready: false, reason: "Your settings could not be saved. Free some device storage and try again." } }
    for (const store of this.#stores.keys()) {
      const result = await store.prepare()
      if (epoch !== this.#epoch || !result.ready) { this.release(); return { ready: false, reason: result.reason ?? "Workspace preparation was cancelled." } }
    }
    return epoch === this.#epoch ? { ready: true } : { ready: false, reason: "Workspace preparation was cancelled." }
  }
}
export const PresentationLifecycleContext = createContext<PresentationLifecycle | undefined>(undefined)

export function usePresentationUpdate(lifecycle: PresentationLifecycle): boolean {
  const [locked, setLocked] = useState(false)
  useEffect(() => shellOf()?.onUpdatePreparation?.(async action => {
    if (action === "cancel") { lifecycle.release(); setLocked(false); return { ready: true } }
    const result = await lifecycle.prepare()
    if (result.ready) setLocked(true)
    return result
  }), [lifecycle])
  return locked
}
