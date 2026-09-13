import { Linking, Platform } from "react-native"
import { AccountClient } from "./account-client.ts"
import { shellOf } from "./shell.ts"

export type Navigate = (path: string, replace?: boolean) => void

export async function openWorkspace(client: AccountClient, navigate: Navigate): Promise<void> {
  const shell = shellOf()
  if (shell?.accountWorkspace) {
    const result = await shell.accountWorkspace()
    if (result.handled) { if (!result.ok) throw new Error(result.error || "Unable to open your local machine."); return }
  }
  await client.activate()
  if (shell?.devConnect) {
    const result = await shell.devConnect()
    if (!result.ok) throw new Error(result.error || "Unable to open your local machine.")
  } else { await client.request("/api/machine", {}); navigate("/", true) }
}

export async function signOut(client: AccountClient, navigate: Navigate): Promise<void> {
  await client.request("/api/auth/sign-out", {})
  const shell = shellOf()
  if (shell?.accountSignOut) {
    const result = await shell.accountSignOut()
    if (result.handled) { if (!result.ok) throw new Error(result.error || "Unable to sign out."); return }
  }
  navigate("/account", true)
}

export const openExternal = async (url: string): Promise<void> => {
  if (Platform.OS === "web" && !shellOf()) globalThis.location.assign(url)
  else await Linking.openURL(url)
}
