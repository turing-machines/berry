import { useState } from "react"
import { FlatList, ScrollView, StyleSheet, Text, TextInput, Pressable, View } from "react-native"
import type { HeadStateView } from "../../../server/wire.ts"
import type { MachineHandle } from "./use-machine.ts"
import type { Palette } from "./theme.ts"

const short = (address: string): string => address.replace("sha256:", "").slice(0, 10)

/** The navigator: every head over the tape, and under them — the selected
 * head's machine state, folded straight from the tape. A debt dot means
 * the head owes a cycle; dim means closed. Heads are born by the machine,
 * never from this panel. */
export const Navigator = ({
  machine,
  palette,
  selected,
  onSelect,
  state,
  serverUrl,
  onServerUrl,
  fill = false,
}: {
  machine: MachineHandle
  palette: Palette
  selected: string | undefined
  onSelect: (head: string) => void
  state: HeadStateView | undefined
  serverUrl: string
  onServerUrl: (url: string) => void
  fill?: boolean
}) => {
  const [urlDraft, setUrlDraft] = useState(serverUrl)
  const summary = machine.page?.heads.find((held) => held.name === selected)

  return (
    <View style={[styles.pane, fill ? styles.fill : styles.docked, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: palette.text }]}>berry</Text>
        <View style={[styles.dot, { backgroundColor: machine.live ? palette.ok : palette.bad }]} />
        <Text style={{ color: palette.dim, fontSize: 12 }}>{machine.page?.model ?? "…"}</Text>
      </View>

      <FlatList
        data={machine.page?.heads ?? []}
        keyExtractor={(head) => head.name}
        renderItem={({ item }) => {
          const active = item.name === selected
          return (
            <Pressable
              onPress={() => onSelect(item.name)}
              style={[styles.headRow, active ? { backgroundColor: palette.panel, borderColor: palette.border } : { borderColor: "transparent" }]}
            >
              <View style={[styles.dot, { backgroundColor: item.debt ? palette.warn : item.status === "open" ? palette.ok : palette.border }]} />
              <Text style={{ color: item.status === "open" ? palette.text : palette.dim, fontSize: 14, flex: 1 }} numberOfLines={1}>
                {item.name}
              </Text>
              {item.queued > 0 ? <Text style={{ color: palette.dim, fontSize: 11 }}>{item.queued}</Text> : null}
            </Pressable>
          )
        }}
        style={styles.list}
      />

      {selected !== undefined && summary !== undefined ? (
        <View style={[styles.statePane, { borderColor: palette.border }]}>
          <Text style={[styles.stateTitle, { color: palette.dim }]}>state · {selected}</Text>
          <ScrollView style={styles.stateScroll}>
            <StateRow palette={palette} name="tip" value={short(summary.tip)} />
            <StateRow palette={palette} name="status" value={summary.status + (summary.debt ? " · owes a cycle" : "")} />
            {summary.queued > 0 ? <StateRow palette={palette} name="queue" value={String(summary.queued)} /> : null}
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
      ) : null}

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
  list: { flex: 1 },
  headRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 6,
    paddingHorizontal: 8,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statePane: { borderTopWidth: 1, paddingHorizontal: 14, paddingTop: 8, maxHeight: 240 },
  stateScroll: { marginTop: 2 },
  stateTitle: { fontSize: 11, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.5 },
  stateRow: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  stateName: { fontSize: 12, width: 64 },
  stateValue: { fontSize: 12, fontFamily: "monospace" as never, flex: 1 },
  teach: { fontSize: 11, paddingHorizontal: 12, paddingTop: 6 },
  url: { borderTopWidth: 1, marginTop: 10, paddingHorizontal: 14, paddingVertical: 10, fontSize: 11 },
})
