import { useEffect, useState } from "react"
import { View } from "react-native"
import { AccountClient } from "./account-client.ts"
import { Message, WorkspaceLoading } from "./account-ui.tsx"
import { ScreenContent } from "./screen-content"

/** The trusted web container receives a one-use token in the fragment, never in request logs or screen content. */
export function EmbeddedScreen({ route }: { route: URL }) {
  const [ready, setReady] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    let alive = true
    const token = new URLSearchParams(route.hash.slice(1)).get("token")
    const clean = new URL(route)
    clean.hash = ""
    globalThis.history.replaceState(null, "", clean.href)
    const authenticated = token ? new AccountClient(route.origin).request("/api/auth/one-time-token/verify", { token }) : Promise.resolve()
    void authenticated.then(() => { if (alive) setReady(true) }).catch(() => { if (alive) setError("Screen access expired. Close this screen and open it again.") })
    return () => { alive = false }
  }, [route.href])
  return error ? <View><Message text={error} /></View> : ready ? <ScreenContent server={route.origin} address={route.searchParams.get("address")!} /> : <WorkspaceLoading />
}
