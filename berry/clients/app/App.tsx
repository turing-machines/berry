import { useEffect, useState } from "react"
import { SafeAreaView, StyleSheet, Text, View, useWindowDimensions } from "react-native"
import { StatusBar } from "expo-status-bar"
import { usePalette } from "./src/theme.ts"
import { usePersistent } from "./src/store.ts"
import { useMachine } from "./src/use-machine.ts"
import { useHead } from "./src/use-head.ts"
import { Navigator } from "./src/navigator.tsx"
import { HeadPane } from "./src/head-pane.tsx"

/**
 * One shell for every platform: wide grounds show the navigator beside the
 * head; narrow grounds show one at a time. The machine is the only truth —
 * this client renders the tape and speaks through ports. The head the
 * machine loaded is selected the moment the page arrives.
 */

const DEFAULT_URL = "http://localhost:8787" // native clients edit this to the server's LAN address

export default function App() {
  const palette = usePalette()
  const [serverUrl, setServerUrl] = usePersistent("berry/server-url", DEFAULT_URL)
  const machine = useMachine(serverUrl)
  const [selected, setSelected] = useState<string>()
  const wide = useWindowDimensions().width >= 760

  const shown = selected !== undefined && machine.page?.heads.some((held) => held.name === selected) === true ? selected : undefined

  // the machine loads from its tape; the loaded head is the opening view
  useEffect(() => {
    const first = machine.page?.heads[0]?.name
    if (selected === undefined && first !== undefined) setSelected(first)
  }, [machine.page, selected])

  const handle = useHead(machine, shown)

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
            state={handle.page?.state}
            serverUrl={serverUrl}
            onServerUrl={setServerUrl}
            fill={!wide}
          />
        ) : null}
        {shown !== undefined ? (
          <HeadPane
            machine={machine}
            head={shown}
            handle={handle}
            palette={palette}
            onBack={wide ? undefined : () => setSelected(undefined)}
          />
        ) : wide ? (
          <View style={styles.empty}>
            <Text style={{ color: palette.dim, fontSize: 14 }}>waiting for the machine</Text>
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
