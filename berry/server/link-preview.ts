import type { WireLinkPreview } from "./wire.ts"

/** Disposable presentation metadata; no graph reads or writes belong to this port. */
export interface LinkPreviews {
  read(url: string): Promise<WireLinkPreview | null>
}
