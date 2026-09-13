import { useEffect, useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { WebView } from "react-native-webview"
import { clientEnvironment, cloudOrigin } from "./client-environment.native.ts"
import { color, themedStyles } from "./theme"

/** The trusted Glass container owns its sandboxed screen, using the existing one-use session handoff. */
export function ScreenPane({ server, address }: { server: string; address: string }) {
  const [source, setSource] = useState<{ uri: string; headers: Record<string, string> }>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const target = `${server}/embed/screen?address=${encodeURIComponent(address)}`
  useEffect(() => {
    let alive = true
    setSource(undefined); setError(""); setLoading(true)
    if (server !== cloudOrigin || !/^[a-f0-9]{64}$/.test(address)) { setError("Invalid screen destination"); return }
    void clientEnvironment.auth.$fetch<{ token: string }>("/one-time-token/generate").then(async result => {
      if (!alive) return
      if (result.error || !result.data?.token) throw new Error("Could not authorize the screen. Sign in again and retry.")
      const headers = await clientEnvironment.headers(server)
      if (alive) setSource({ uri: `${target}#token=${encodeURIComponent(result.data.token)}`, headers })
    }).catch(fault => { if (alive) setError(fault instanceof Error ? fault.message : "Screen authorization failed") })
    return () => { alive = false }
  }, [server, address, revision])
  return <View style={styles.pane}>
    {source && <WebView
      source={source}
      style={styles.pane} originWhitelist={["*"]} javaScriptEnabled domStorageEnabled
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never" setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={request => request.isTopFrame === false || request.url.split("#")[0] === target}
      onLoadEnd={() => setLoading(false)}
      onError={() => { setError("The screen could not load. Check your connection and retry."); setLoading(false) }}
      onHttpError={() => { setError("The screen request was rejected. Retry to refresh access."); setLoading(false) }}
    />}
    {loading && !error && <View style={styles.loading}><ActivityIndicator color={color.accent} /></View>}
    {!!error && <View style={styles.loading}><Text style={styles.note}>{error}</Text><Pressable onPress={() => setRevision(held => held + 1)}><Text style={styles.action}>Retry</Text></Pressable></View>}
  </View>
}

const styles = themedStyles(() => ({
  pane: { flex: 1, backgroundColor: color.surface },
  loading: { position: "absolute", inset: 0, backgroundColor: color.surface, justifyContent: "center", alignItems: "center", gap: 16, padding: 24 },
  note: { color: color.ink }, action: { color: color.accent },
}))
