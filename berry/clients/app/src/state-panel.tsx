import { Ionicons } from "@expo/vector-icons"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { MachineHandle } from "./use-machine.ts"
import { activityLabel } from "./activity.ts"
import { frameKeyOf } from "./feed.ts"
import { labelOf, spell } from "./address.ts"
import { presentedBindings } from "./bindings.ts"
import { color, font } from "./theme.ts"


/** The state panel: the machine's register file, folded straight from the
 * memory — status, queue, the registers (head, base, tag, frame), the step's
 * tools, the frame forest. The machine is the only
 * truth; this panel renders it and edits nothing. Chrome belongs to
 * whoever hosts it (the aux dock, the narrow overlay). The frame rows
 * are the call forest (the debugger's): a tap opens that frame's pane —
 * the eye's own arrangement, never a record. */
export const StatePanel = ({
  machine,
  view,
  onView,
  onSight,
  onOpenMemory,
}: {
  machine: MachineHandle
  /** the attached view's key, for the highlight */
  view?: string
  onView?: (key: string, label: string) => void
  /** open the sight — what this context sees when it next runs; absent
   * process means the register file's own */
  onSight?: (process: string | undefined, label: string) => void
  /** Open a register or binding address on `/memory`. */
  onOpenMemory?: (address: string) => void
}) => {
  const page = machine.page
  const state = page?.state
  const bindings = presentedBindings(state?.bindings ?? {})
  // addr2line for the eye: the one label spelling (address.ts)
  const nameOf = (address: string): string => labelOf(page?.names, address)
  const register = (name: string, address: string | undefined) => address === undefined
    ? null
    : <StateRow name={name} value={nameOf(address)} {...(onOpenMemory === undefined ? {} : { onPress: () => onOpenMemory(address) })} />

  return (
    <ScrollView style={styles.pane} contentContainerStyle={styles.inner}>
      <Text style={styles.title}>registers</Text>
      {page !== undefined ? <StateRow name="status" value={[page.status, activityLabel(machine.activity, machine.currentModel) ?? (page.busy ? "busy" : undefined)].filter((held) => held !== undefined).join(" · ")} /> : null}
      {page !== undefined && page.queue.length > 0 ? <StateRow name="queue" value={String(page.queue.length)} /> : null}
      {register("head", state?.config.head)}
      {register("base", state?.config.base)}
      {register("tag", state?.config.tag)}
      {register("frame", state?.config.frame)}
      {register("model", state?.config.model)}
      {state?.config.tools !== undefined ? <StateRow name="tools" value={state.config.tools.join(" ")} /> : null}
      {page !== undefined && page.frames.length > 0 ? (
        <>
          <Text style={[styles.title, styles.later]}>frames</Text>
          {page.frames.map((row) => {
            // THE FRAME FOREST: the top and every observed closed call — a tap opens the frame's own pane. Several fork leaves
            // may be current; only the register file's own frame has one exact compiler sight at /compile.
            // the pane key is the CONTEXT key (feed.ts contextKeyOf) — the
            // server names a frame by its fork-marker address, the glass
            // keys every pane by the call slot it answers
            const key = row.frame === undefined ? "base" : frameKeyOf(page, row.frame)
            const label = row.system === undefined ? "top" : nameOf(row.system)
            return (
              <View key={key} style={styles.processRow}>
                <Pressable
                  style={styles.processLens}
                  accessibilityLabel={`open the ${label} frame`}
                  disabled={onView === undefined}
                  onPress={onView === undefined ? undefined : () => onView(key, label)}
                >
                  <StateRow name={row.state} value={row.system === undefined ? "top" : nameOf(row.system)} selected={view === key} />
                </Pressable>
                {onSight !== undefined && row.state === "current" && (row.frame === undefined || row.frame === state?.config.frame) && (
                  <Pressable accessibilityLabel="the current frame's sight" onPress={() => onSight(undefined, label)} hitSlop={6} style={styles.sight}>
                    <Ionicons name="eye-outline" size={13} color={color.inkSecondary} />
                  </Pressable>
                )}
              </View>
            )
          })}
        </>
      ) : null}
      {bindings.length > 0 ? (
        <>
          <Text style={[styles.title, styles.later]}>bindings</Text>
          {bindings.map(([name, pin]) => (
            <StateRow key={name} name={name} value={spell(pin)} {...(onOpenMemory === undefined ? {} : { onPress: () => onOpenMemory(pin) })} />
          ))}
        </>
      ) : null}
    </ScrollView>
  )
}

const StateRow = ({ name, value, selected, onPress }: { name: string; value: string; selected?: boolean; onPress?: () => void }) => {
  const row = <>
    <Text style={[styles.name, selected === true && styles.selected]}>{name}</Text>
    <Text style={[styles.value, selected === true && styles.selected]} numberOfLines={1}>
      {value}
    </Text>
  </>
  return onPress === undefined ? <View style={styles.row}>{row}</View> : <Pressable role="link" onPress={onPress} style={styles.row}>{row}</Pressable>
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  inner: { paddingHorizontal: 14, paddingVertical: 10 },
  title: { fontSize: 11, fontWeight: "600", color: color.inkSection, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 2 },
  later: { marginTop: 8 },
  row: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  name: { fontSize: 12, width: 64, color: color.inkSecondary },
  value: { fontSize: 12, fontFamily: font.mono, flex: 1, color: color.ink },
  selected: { color: color.accent },
  processRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  processLens: { flex: 1 },
  sight: { padding: 2 },
})
