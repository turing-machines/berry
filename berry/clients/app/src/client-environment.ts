/** Platform transport is selected at build time; account and machine APIs stay shared. */
export const clientEnvironment = {
  request: ((...args) => fetch(...args)) as typeof fetch,
  socket: async (url: string): Promise<WebSocket> => new WebSocket(url),
  headers: async (_url: string): Promise<Record<string, string>> => ({}),
  identity: (): string => crypto.randomUUID(),
  readFile: async (uri: string): Promise<ArrayBuffer> => (await fetch(uri)).arrayBuffer(),
  releaseFile: (uri: string): void => { if (uri.startsWith("blob:")) URL.revokeObjectURL(uri) },
  download: async (uri: string): Promise<void> => {
    const link = document.createElement("a")
    link.href = uri; link.download = new URL(uri).searchParams.get("filename") ?? "attachment"
    document.body.appendChild(link); link.click(); link.remove()
  },
  share: undefined as ((uri: string) => Promise<void>) | undefined,
  shareLink: async (url: string): Promise<void> => {
    if (navigator.share) { try { await navigator.share({ url }) } catch (error) { if (!(error instanceof Error && error.name === "AbortError")) throw error }; return }
    await navigator.clipboard.writeText(url)
    window.alert("Page link copied")
  },
}
