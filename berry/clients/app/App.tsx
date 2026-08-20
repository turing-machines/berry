import { useState } from "react"
import { SafeAreaView, StyleSheet, View, useWindowDimensions } from "react-native"
import { StatusBar } from "expo-status-bar"
import type { ThemeChoice } from "./src/theme.ts"
import { usePalette, useThemedScrollbars } from "./src/theme.ts"
import { remember, settings } from "./src/settings.ts"
import { useMachine } from "./src/use-machine.ts"
import { StatePanel } from "./src/state-panel.tsx"
import { ChatPane } from "./src/chat-pane.tsx"
import { Split } from "./src/split.tsx"
import type { DockContent } from "./src/dock.tsx"
import { Dock } from "./src/dock.tsx"
import { SettingsDialog } from "./src/settings-dialog.tsx"

/**
 * THE COMPOSITION, and nothing else: wide glass is three columns behind
 * two draggable separators — the register panel, the chat, and the aux
 * dock (standing only while it holds content); narrow glass shows one
 * pane at a time and opens files in the lightbox instead. Every decision
 * lives below: what is true (use-machine), what a row is (feed), how a
 * file draws (attachments), who remembers the fractions and the theme
 * (settings). The machine is the only truth — this client renders the
 * tape and speaks through ports.
 */

const DEFAULT_URL = "http://localhost:8787" // native clients edit this to the server's LAN address

export default function App() {
  const [theme, setTheme] = useState<ThemeChoice>(() => settings().theme ?? "system")
  const palette = usePalette(theme)
  useThemedScrollbars(palette)
  const [serverUrl, setServerUrl] = useState(() => settings().server ?? DEFAULT_URL)
  const machine = useMachine(serverUrl)
  const wide = useWindowDimensions().width >= 760
  const [showState, setShowState] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [dock, setDock] = useState<DockContent>()

  const panel = (fillNarrow: boolean) => (
    <StatePanel machine={machine} palette={palette} fill={fillNarrow} onBack={fillNarrow ? () => setShowState(false) : undefined} />
  )

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: palette.bg }]}>
      <StatusBar style="auto" />
      {wide ? (
        <Split
          palette={palette}
          setting="sidebar"
          fallback={0.78}
          min={0.55}
          max={0.92}
          leftMin={200}
          left={panel(false)}
          right={
            <Split
              palette={palette}
              setting="dock"
              fallback={0.42}
              min={0.24}
              max={0.72}
              leftMin={320}
              left={
                <ChatPane
                  machine={machine}
                  palette={palette}
                  onDock={(entries, index) => setDock({ kind: "media", entries, index })}
                  onSettings={() => setShowSettings(true)}
                />
              }
              right={
                dock === undefined ? undefined : (
                  <Dock
                    content={dock}
                    palette={palette}
                    onClose={() => setDock(undefined)}
                    onIndex={(index) => setDock((held) => (held === undefined ? held : { ...held, index }))}
                  />
                )
              }
            />
          }
        />
      ) : (
        <View style={styles.row}>
          {showState ? (
            panel(true)
          ) : (
            <ChatPane machine={machine} palette={palette} onState={() => setShowState(true)} onSettings={() => setShowSettings(true)} />
          )}
        </View>
      )}
      {showSettings && (
        <SettingsDialog
          palette={palette}
          theme={theme}
          onTheme={(choice) => {
            setTheme(choice)
            remember({ theme: choice })
          }}
          serverUrl={serverUrl}
          onServerUrl={(url) => {
            const held = url === "" ? DEFAULT_URL : url
            setServerUrl(held)
            remember({ server: held })
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  row: { flex: 1, flexDirection: "row" },
})
