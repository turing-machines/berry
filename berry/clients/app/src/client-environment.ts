import { readPickedFile } from "./read-picked-file.ts"
import type { TransferResult } from "./transfer-result.ts"

/** Platform transport is selected at build time; account and machine APIs stay shared. */
export const clientEnvironment = {
  request: ((...args) => fetch(...args)) as typeof fetch,
  socket: async (url: string): Promise<WebSocket> => new WebSocket(url),
  headers: async (_url: string): Promise<Record<string, string>> => ({}),
  identity: (): string => crypto.randomUUID(),
  readFile: readPickedFile,
  releaseFile: (uri: string): void => { if (uri.startsWith("blob:")) URL.revokeObjectURL(uri) },
  download: async (uri: string): Promise<TransferResult> => {
    const link = document.createElement("a")
    link.href = uri; link.download = new URL(uri).searchParams.get("filename") ?? "attachment"
    document.body.appendChild(link); link.click(); link.remove()
    return "started"
  },
  share: undefined as ((uri: string) => Promise<TransferResult>) | undefined,
  shareLink: async (url: string): Promise<TransferResult> => {
    if (navigator.share) { try { await navigator.share({ url }); return "opened" } catch (error) { if (!(error instanceof Error && error.name === "AbortError")) throw error; return "cancelled" } }
    await navigator.clipboard.writeText(url)
    return "copied"
  },
}
