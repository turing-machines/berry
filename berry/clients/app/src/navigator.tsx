import { useState } from "react"
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { MachineHandle } from "./use-machine.ts"
import type { Palette } from "./theme.ts"

/** The navigator: every head over the tape, a boot field, and the server
 * door. A debt dot means the head owes a cycle; dim means closed. */
export const Navigator = ({
  machine,
  palette,
  selected,
  onSelect,
  serverUrl,
  onServerUrl,
  fill = false,
}: {
  machine: MachineHandle
  palette: Palette
  selected: string | undefined
  onSelect: (head: string) => void
  serverUrl: string
  onServerUrl: (url: string) => void
  fill?: boolean
}) => {
  const [bootName, setBootName] = useState("")
  const [urlDraft, setUrlDraft] = useState(serverUrl)
  const [teaching, setTeaching] = useState<string>()

  const boot = async (): Promise<void> => {
    const name = bootName.trim()
    if (name === "") return
    try {
      await machine.api.boot(name)
      setBootName("")
      setTeaching(undefined)
      machine.refresh()
      onSelect(name)
    } catch (error) {
      setTeaching(String(error instanceof Error ? error.message : error))
    }
  }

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

      <View style={styles.bootRow}>
        <TextInput
          value={bootName}
          onChangeText={setBootName}
          placeholder="new head name"
          placeholderTextColor={palette.dim}
          onSubmitEditing={() => void boot()}
          autoCapitalize="none"
          style={[styles.input, { color: palette.text, backgroundColor: palette.panel, borderColor: palette.border }]}
        />
        <Pressable onPress={() => void boot()} style={[styles.boot, { backgroundColor: palette.accent }]}>
          <Text style={{ color: palette.accentText, fontWeight: "600", fontSize: 13 }}>Boot</Text>
        </Pressable>
      </View>
      {teaching === undefined ? null : <Text style={[styles.teach, { color: palette.bad }]}>{teaching}</Text>}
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
  bootRow: { flexDirection: "row", gap: 6, paddingHorizontal: 10, paddingTop: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  boot: { borderRadius: 9, paddingHorizontal: 12, justifyContent: "center" },
  teach: { fontSize: 11, paddingHorizontal: 12, paddingTop: 6 },
  url: { borderTopWidth: 1, marginTop: 10, paddingHorizontal: 14, paddingVertical: 10, fontSize: 11 },
})
