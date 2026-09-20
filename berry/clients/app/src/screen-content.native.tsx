import { useEffect, useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { WebView } from "react-native-webview"
import { clientEnvironment, cloudOrigin } from "./client-environment.native.ts"
import { ownContent } from "./screen-link.ts"
import { color, themedStyles } from "./theme"

/** The trusted Glass container owns its sandboxed screen, using the existing one-use session handoff. The pane never
 * ends an opening on an empty ground: the WebView's ground is the pane's surface, so a load that comes to nothing
 * stands as a grey screen with the spinner gone and no word. A published site stood grey on a phone (2026-09-20,
 * Pixel 9) and neither the screen nor logs/phone.log said why, so which failure it was could not be read afterwards.
 * Every way an opening fails sets the sentence and says the fault to the log; a logged address never carries its
 * fragment, since the fragment is the one-use token and a redirect keeps it. */
export function ScreenContent({ server, address }: { server: string; address: string }) {
  const [source, setSource] = useState<{ uri: string; headers: Record<string, string> }>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const target = `${server}/embed/screen?address=${encodeURIComponent(address)}`
  const fail = (sentence: string, fault: string): void => { console.warn(`screen ${address} did not open: ${fault}`); setError(sentence); setLoading(false) }
  useEffect(() => {
    let alive = true
    setSource(undefined); setError(""); setLoading(true)
    if (server !== cloudOrigin || !/^[a-f0-9]{64}$/.test(address)) { setError("Invalid screen destination"); return }
    void clientEnvironment.auth.$fetch<{ token: string }>("/one-time-token/generate").then(async result => {
      if (!alive) return
      if (result.error || !result.data?.token) throw new Error("Could not authorize the screen. Sign in again and retry.")
      const headers = await clientEnvironment.headers(server)
      if (alive) setSource({ uri: `${target}#token=${encodeURIComponent(result.data.token)}`, headers })
    }).catch(fault => { if (alive) fail(fault instanceof Error ? fault.message : "Screen authorization failed", String(fault)) })
    return () => { alive = false }
  }, [server, address, revision])
  return <View style={styles.pane}>
    {source && <WebView
      source={source}
      style={styles.pane} originWhitelist={["*"]} javaScriptEnabled domStorageEnabled
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never" setSupportMultipleWindows={false}
      // Only the page itself may stand in the top frame. The Cloud answers a session it does not accept with a
      // redirect to its sign-in, and a redirect refused while the page is still opening leaves nothing on the screen,
      // so that refusal is a failed opening; once the page stands, a refused departure keeps it and is only logged.
      // Android reports every request here as the top frame's and asks about no HTTP(S) load of a frame inside.
      onShouldStartLoadWithRequest={request => {
        // The pane admits the embed page and this screen's own content, and nothing else, decided on the URL alone:
        // Android's web view reports every request as the top frame (react-native-webview 13.16.1 hard-codes it), so
        // a rule that trusted `isTopFrame` refused the screen's own site address six times in five seconds and the
        // person saw nothing happen (Pixel 9, 2026-09-20). The content's addresses are the machine's doors for this
        // address: /site/<address>/…, the same under a capability /site/<capability>~<address>/…, and the single-file
        // /screen/frame and /screen/data.
        if (request.url.split("#")[0] === target || ownContent(request.url, server, address)) return true
        const refused = `the top frame was sent to ${request.url.split("#")[0]}, which is not the screen's page`
        if (loading) fail("This screen could not be opened with your sign-in. Retry, or sign in again.", refused)
        else console.warn(`screen ${address}: ${refused}`)
        return false
      }}
      onLoadEnd={() => setLoading(false)}
      onError={event => fail("The screen could not load. Check your connection and retry.", `${event.nativeEvent.code} ${event.nativeEvent.description} at ${event.nativeEvent.url.split("#")[0]}`)}
      onHttpError={event => fail("The screen request was rejected. Retry to refresh access.", `HTTP ${event.nativeEvent.statusCode} at ${event.nativeEvent.url.split("#")[0]}`)}
      onRenderProcessGone={event => fail("The screen stopped. Retry to open it again.", `its render process ${event.nativeEvent.didCrash ? "crashed" : "was ended by the system"}`)}
    />}
    {loading && !error && <View style={styles.loading}><ActivityIndicator color={color.accent} /></View>}
    {!!error && <View style={styles.loading}><Text style={styles.note}>{error}</Text><Pressable onPress={() => setRevision(held => held + 1)}><Text style={styles.action}>Retry</Text></Pressable></View>}
  </View>
}

const styles = themedStyles(() => ({
  pane: { flex: 1, minHeight: 0, alignSelf: "stretch", backgroundColor: color.surface },
  loading: { position: "absolute", inset: 0, backgroundColor: color.surface, justifyContent: "center", alignItems: "center", gap: 16, padding: 24 },
  note: { color: color.ink }, action: { color: color.accent },
}))
