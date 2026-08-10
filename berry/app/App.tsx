import { StatusBar } from "expo-status-bar"
import { Ionicons } from "@expo/vector-icons"
import { useCallback, useMemo, useState } from "react"
import { KeyboardAvoidingView, Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native"

import { serverUrl } from "./src/server-url"
import { HeadSurface } from "./src/head-surface"
import { SplitView, type PanelSide } from "./src/panel"
import { Dock } from "./src/dock"

/**
 * THE SHELL, and nothing else: the brand header, the root head's
 * surface, and the side panel. Everything a head is on the glass lives
 * in head-surface.tsx — one component for every head, `main` merely the
 * instance the shell mounts. The panel (panel.tsx) is a generic dock,
 * open on the right by default; its resident content (dock.tsx) is
 * heads today, screens and other information tomorrow. The one piece of
 * shared state the shell owns is WHICH head is docked — a chip tap
 * anywhere toggles it; everything else lives inside each surface's own
 * instance, so no head's send, stop or stream can touch another's.
 */
const NO_OPEN_HEADS: ReadonlySet<string> = new Set()

export default function App() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [side, setSide] = useState<PanelSide>("right")
  const [docked, setDocked] = useState<string>()

  const toggleHead = useCallback((head: string) => {
    setDocked((current) => (current === head ? undefined : head))
    setPanelOpen(true)
  }, [])

  const openHeads = useMemo(() => (docked === undefined ? NO_OPEN_HEADS : new Set([docked])), [docked])

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <Text style={styles.titleBrand}>Berry</Text>
          {!panelOpen && (
            <Pressable accessibilityLabel="open panel" onPress={() => setPanelOpen(true)} hitSlop={8}>
              <Ionicons name="albums-outline" size={18} color="#5b6270" />
            </Pressable>
          )}
        </View>
      </View>
      <KeyboardAvoidingView style={styles.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <SplitView
          side={side}
          onSide={setSide}
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          title={docked ?? "heads"}
          panel={<Dock serverUrl={serverUrl} active={docked} onToggleHead={toggleHead} openHeads={openHeads} />}
        >
          <HeadSurface serverUrl={serverUrl} head="main" onToggleHead={toggleHead} openHeads={openHeads} />
        </SplitView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f2f4f7" },
  header: { backgroundColor: "#ffffff", borderBottomWidth: 1, borderBottomColor: "#e3e7ee" },
  headerInner: {
    width: "100%",
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  titleBrand: { fontSize: 16, fontWeight: "700", color: "#1d6ef2" },
  body: { flex: 1 },
})
