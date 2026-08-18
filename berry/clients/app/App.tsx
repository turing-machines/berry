import { useState } from "react"
import { SafeAreaView, StyleSheet, Text, View, useWindowDimensions } from "react-native"
import { StatusBar } from "expo-status-bar"
import { usePalette } from "./src/theme.ts"
import { usePersistent } from "./src/store.ts"
import { useMachine } from "./src/use-machine.ts"
import { Navigator } from "./src/navigator.tsx"
import { HeadPane } from "./src/head-pane.tsx"

/**
 * One shell for every platform: wide grounds show the navigator beside the
 * head; narrow grounds show one at a time. The machine is the only truth —
 * this client renders the tape and speaks through ports.
 */

const DEFAULT_URL = "http://localhost:8787" // native clients edit this to the server's LAN address

export default function App() {
  const palette = usePalette()
  const [serverUrl, setServerUrl] = usePersistent("berry/server-url", DEFAULT_URL)
  const machine = useMachine(serverUrl)
  const [selected, setSelected] = useState<string>()
  const wide = useWindowDimensions().width >= 760

  const shown = selected !== undefined && machine.page?.heads.some((held) => held.name === selected) === true ? selected : undefined

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: palette.bg }]}>
      <StatusBar style="auto" />
      <View style={styles.row}>
        {wide || shown === undefined ? (
          <Navigator
            machine={machine}
            palette={palette}
            selected={shown}
            onSelect={setSelected}
            serverUrl={serverUrl}
            onServerUrl={setServerUrl}
            fill={!wide}
          />
        ) : null}
        {shown !== undefined ? (
          <HeadPane
            machine={machine}
            head={shown}
            palette={palette}
            onBack={wide ? undefined : () => setSelected(undefined)}
          />
        ) : wide ? (
          <View style={styles.empty}>
            <Text style={{ color: palette.dim, fontSize: 14 }}>boot a head, or pick one</Text>
          </View>
        ) : null}
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  row: { flex: 1, flexDirection: "row" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center" },
})
