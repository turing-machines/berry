import { contextBridge, ipcRenderer } from "electron"
import type { AttachPaneEvent, BerryShell, PaneSession } from "../../packages/shell-api/shell-api.ts"
import { SHELL_CAPABILITIES } from "./capabilities.ts"

/**
 * The preload is the WHOLE bridge (research/glass-market.md §1
 * security canon): the product page runs sandboxed with context
 * isolation, and the only thing the shell hands it is this typed,
 * read-only capability face — the shell-api contract the app owns.
 * Every method is a narrow, validated ipc ask; nothing else from
 * Electron ever crosses this line.
 */

declare const SHELL_VERSION: string

const listeners = new Set<(event: AttachPaneEvent) => void>()
ipcRenderer.on("attach:event", (_event, data: AttachPaneEvent) => {
  for (const listener of listeners) listener(data)
})

const machineArg = process.argv.find((argument) => argument.startsWith("--berry-machine="))?.slice("--berry-machine=".length)
const localeArg = process.argv.find((argument) => argument.startsWith("--berry-locale="))?.slice("--berry-locale=".length)

const face: BerryShell = {
  shell: "berry-desktop",
  version: SHELL_VERSION,
  capabilities: SHELL_CAPABILITIES,
  ...(machineArg === undefined ? {} : { machineUrl: machineArg }),
  ...(localeArg === undefined || localeArg === "" ? {} : { locale: localeArg }),
  theme: (appearance: Readonly<{ scheme: "light" | "dark"; background: string; ink: string }>) => {
    void ipcRenderer.invoke("chrome:theme", appearance)
  },
  attach: {
    connect: (url: string, webContentsId: number, session?: PaneSession) =>
      ipcRenderer.invoke("attach:connect", url, webContentsId, session) as Promise<Readonly<{ ok: boolean; error?: string }>>,
    wake: (session?: PaneSession) => ipcRenderer.invoke("attach:wake", session) as Promise<string | undefined>,
    onEvent: (handler: (event: AttachPaneEvent) => void) => {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
  },
}

contextBridge.exposeInMainWorld("berryShell", face)
