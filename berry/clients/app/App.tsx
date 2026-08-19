import { useState } from "react"
import { SafeAreaView, StyleSheet, View, useWindowDimensions } from "react-native"
import { StatusBar } from "expo-status-bar"
import { usePalette } from "./src/theme.ts"
import { usePersistent } from "./src/store.ts"
import { useMachine } from "./src/use-machine.ts"
import { StatePanel } from "./src/state-panel.tsx"
import { ChatPane } from "./src/chat-pane.tsx"

/**
 * One shell for every platform: wide grounds show the register panel
 * beside the chat; narrow grounds show one at a time. The machine is the
 * only truth — this client renders the tape and speaks through ports.
 */

const DEFAULT_URL = "http://localhost:8787" // native clients edit this to the server's LAN address

export default function App() {
  const palette = usePalette()
  const [serverUrl, setServerUrl] = usePersistent("berry/server-url", DEFAULT_URL)
  const machine = useMachine(serverUrl)
  const wide = useWindowDimensions().width >= 760
  const [showState, setShowState] = useState(false)

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: palette.bg }]}>
      <StatusBar style="auto" />
      <View style={styles.row}>
        {wide || showState ? (
          <StatePanel
            machine={machine}
            palette={palette}
            serverUrl={serverUrl}
            onServerUrl={setServerUrl}
            fill={!wide}
            onBack={wide ? undefined : () => setShowState(false)}
          />
        ) : null}
        {wide || !showState ? (
          <ChatPane machine={machine} palette={palette} onState={wide ? undefined : () => setShowState(true)} />
        ) : null}
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  row: { flex: 1, flexDirection: "row" },
})
