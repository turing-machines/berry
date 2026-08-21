import { ScrollView, StyleSheet, Text, View } from "react-native"
import type { MachineHandle } from "./use-machine.ts"
import { activityLabel } from "./activity.ts"
import { color, font } from "./theme.ts"

const short = (address: string): string => address.replace("sha256:", "").slice(0, 10)

/** The state panel: the machine's register file, folded straight from the
 * tape — tip, status, queue, control registers, mask, bindings. The machine is the only
 * truth; this panel renders it and edits nothing. Chrome belongs to
 * whoever hosts it (the aux dock, the narrow overlay). */
export const StatePanel = ({ machine }: { machine: MachineHandle }) => {
  const page = machine.page
  const state = page?.state

  return (
    <ScrollView style={styles.pane} contentContainerStyle={styles.inner}>
      <Text style={styles.title}>registers</Text>
      {page?.tip !== undefined ? <StateRow name="tip" value={short(page.tip)} /> : null}
      {page !== undefined ? <StateRow name="status" value={[page.status, activityLabel(machine.activity, machine.currentModel) ?? (page.busy ? "busy" : undefined)].filter((held) => held !== undefined).join(" · ")} /> : null}
      {page !== undefined && page.queue.length > 0 ? <StateRow name="queue" value={String(page.queue.length)} /> : null}
      {state?.config.system !== undefined ? <StateRow name="system" value={short(state.config.system)} /> : null}
      {state?.config.model !== undefined ? <StateRow name="model" value={short(state.config.model)} /> : null}
      {state?.config.after !== undefined ? <StateRow name="after" value={short(state.config.after)} /> : null}
      {state?.config.tools !== undefined ? <StateRow name="tools" value={state.config.tools.join(" ")} /> : null}
      {page !== undefined && page.processes.length > 0 ? (
        <>
          <Text style={[styles.title, styles.later]}>processes</Text>
          {page.processes.map((row) => (
            <StateRow
              key={row.image ?? "current"}
              name={row.state}
              value={[row.system === undefined ? undefined : short(row.system), row.mail > 0 ? `mail ${row.mail}` : undefined]
                .filter((held) => held !== undefined)
                .join(" · ")}
            />
          ))}
        </>
      ) : null}
      {state !== undefined && Object.keys(state.bindings).length > 0 ? (
        <>
          <Text style={[styles.title, styles.later]}>bindings</Text>
          {Object.entries(state.bindings).map(([name, pin]) => (
            <StateRow key={name} name={name} value={short(pin)} />
          ))}
        </>
      ) : null}
    </ScrollView>
  )
}

const StateRow = ({ name, value }: { name: string; value: string }) => (
  <View style={styles.row}>
    <Text style={styles.name}>{name}</Text>
    <Text style={styles.value} numberOfLines={1}>
      {value}
    </Text>
  </View>
)

const styles = StyleSheet.create({
  pane: { flex: 1 },
  inner: { paddingHorizontal: 14, paddingVertical: 10 },
  title: { fontSize: 11, fontWeight: "600", color: color.inkSection, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 2 },
  later: { marginTop: 8 },
  row: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  name: { fontSize: 12, width: 64, color: color.inkSecondary },
  value: { fontSize: 12, fontFamily: font.mono, flex: 1, color: color.ink },
})
