import { useState } from "react"
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import type { MachineHandle } from "./use-machine.ts"
import type { Palette } from "./theme.ts"

const short = (address: string): string => address.replace("sha256:", "").slice(0, 10)

/** The state panel: the machine's register file, folded straight from the
 * tape — tip, status, queue, pins, mask, bindings. The machine is the only
 * truth; this panel renders it and edits nothing. */
export const StatePanel = ({
  machine,
  palette,
  serverUrl,
  onServerUrl,
  fill = false,
  onBack,
}: {
  machine: MachineHandle
  palette: Palette
  serverUrl: string
  onServerUrl: (url: string) => void
  fill?: boolean
  onBack?: () => void
}) => {
  const [urlDraft, setUrlDraft] = useState(serverUrl)
  const page = machine.page
  const state = page?.state

  return (
    <View style={[styles.pane, fill ? styles.fill : styles.docked, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <View style={styles.headerRow}>
        {onBack === undefined ? null : (
          <Pressable onPress={onBack} hitSlop={8}>
            <Text style={{ color: palette.accent, fontSize: 15 }}>‹ chat</Text>
          </Pressable>
        )}
        <Text style={[styles.title, { color: palette.text }]}>berry</Text>
        <View style={[styles.dot, { backgroundColor: machine.live ? palette.ok : palette.bad }]} />
        <Text style={{ color: palette.dim, fontSize: 12 }}>{page?.model ?? "…"}</Text>
      </View>

      <View style={[styles.statePane, { borderColor: palette.border }]}>
        <Text style={[styles.stateTitle, { color: palette.dim }]}>registers</Text>
        <ScrollView style={styles.stateScroll}>
          {page?.tip !== undefined ? <StateRow palette={palette} name="tip" value={short(page.tip)} /> : null}
          {page !== undefined ? (
            <StateRow palette={palette} name="status" value={page.status + (page.debt ? " · owes a cycle" : "")} />
          ) : null}
          {page !== undefined && page.queue.length > 0 ? <StateRow palette={palette} name="queue" value={String(page.queue.length)} /> : null}
          {state?.config.system !== undefined ? <StateRow palette={palette} name="system" value={short(state.config.system)} /> : null}
          {state?.config.model !== undefined ? <StateRow palette={palette} name="model" value={short(state.config.model)} /> : null}
          {state?.config.after !== undefined ? <StateRow palette={palette} name="after" value={short(state.config.after)} /> : null}
          {state?.config.tools !== undefined ? <StateRow palette={palette} name="tools" value={state.config.tools.join(" ")} /> : null}
          {state !== undefined && Object.keys(state.bindings).length > 0 ? (
            <>
              <Text style={[styles.stateTitle, { color: palette.dim, marginTop: 6 }]}>bindings</Text>
              {Object.entries(state.bindings).map(([name, pin]) => (
                <StateRow key={name} palette={palette} name={name} value={short(pin)} />
              ))}
            </>
          ) : null}
        </ScrollView>
      </View>

      {machine.lastFault === undefined ? null : <Text style={[styles.teach, { color: palette.warn }]}>{machine.lastFault}</Text>}

      <TextInput
        value={urlDraft}
        onChangeText={setUrlDraft}
        onSubmitEditing={() => onServerUrl(urlDraft.trim())}
        onBlur={() => onServerUrl(urlDraft.trim())}
        autoCapitalize="none"
        style={[styles.url, { color: palette.dim, borderColor: palette.border }]}
      />
    </View>
  )
}

const StateRow = ({ palette, name, value }: { palette: Palette; name: string; value: string }) => (
  <View style={styles.stateRow}>
    <Text style={[styles.stateName, { color: palette.dim }]}>{name}</Text>
    <Text style={[styles.stateValue, { color: palette.text }]} numberOfLines={1}>
      {value}
    </Text>
  </View>
)

const styles = StyleSheet.create({
  pane: { paddingTop: 14 },
  docked: { width: 280, borderRightWidth: 1 },
  fill: { flex: 1 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, marginBottom: 10 },
  title: { fontSize: 17, fontWeight: "700" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statePane: { flex: 1, borderTopWidth: 1, paddingHorizontal: 14, paddingTop: 8 },
  stateScroll: { marginTop: 2 },
  stateTitle: { fontSize: 11, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.5 },
  stateRow: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  stateName: { fontSize: 12, width: 64 },
  stateValue: { fontSize: 12, fontFamily: "monospace" as never, flex: 1 },
  teach: { fontSize: 11, paddingHorizontal: 12, paddingTop: 6 },
  url: { borderTopWidth: 1, marginTop: 10, paddingHorizontal: 14, paddingVertical: 10, fontSize: 11 },
})
