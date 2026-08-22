import { Ionicons } from "@expo/vector-icons"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { MachineHandle } from "./use-machine.ts"
import { activityLabel } from "./activity.ts"
import { color, font } from "./theme.ts"

/** An address for the eye in the machine's own handle notation — `#` and
 * the first twelve hex digits, the very token the window writes. */
const short = (address: string): string => `#${address.replace("sha256:", "").slice(0, 12)}`

/** The state panel: the machine's register file, folded straight from the
 * tape — status, queue, the registers (head, base, tag, frame), the step's
 * tools, the monitor's bindings. The machine is the only
 * truth; this panel renders it and edits nothing. Chrome belongs to
 * whoever hosts it (the aux dock, the narrow overlay). The process rows
 * double as the view switcher (tmux's status line): a tap attaches the
 * feed's lens to that context, a second tap releases it — the eye's own
 * arrangement, never a record. */
export const StatePanel = ({
  machine,
  view,
  onView,
  onSight,
}: {
  machine: MachineHandle
  /** the attached view's key, for the highlight */
  view?: string
  onView?: (key: string, label: string) => void
  /** open the sight — what this context sees when it next runs; absent
   * process means the register file's own */
  onSight?: (process: string | undefined, label: string) => void
}) => {
  const page = machine.page
  const state = page?.state
  // addr2line for the eye: the page's names label what the panel draws,
  // the short hash stands where no name does
  const nameOf = (address: string): string => page?.names[address] ?? short(address)

  return (
    <ScrollView style={styles.pane} contentContainerStyle={styles.inner}>
      <Text style={styles.title}>registers</Text>
      {page !== undefined ? <StateRow name="status" value={[page.status, activityLabel(machine.activity, machine.currentModel) ?? (page.busy ? "busy" : undefined)].filter((held) => held !== undefined).join(" · ")} /> : null}
      {page !== undefined && page.queue.length > 0 ? <StateRow name="queue" value={String(page.queue.length)} /> : null}
      {state?.config.head !== undefined ? <StateRow name="head" value={nameOf(state.config.head)} /> : null}
      {state?.config.base !== undefined ? <StateRow name="base" value={nameOf(state.config.base)} /> : null}
      {state?.config.tag !== undefined ? <StateRow name="tag" value={nameOf(state.config.tag)} /> : null}
      {state?.config.frame !== undefined ? <StateRow name="frame" value={nameOf(state.config.frame)} /> : null}
      {state?.config.model !== undefined ? <StateRow name="model" value={nameOf(state.config.model)} /> : null}
      {state?.config.tools !== undefined ? <StateRow name="tools" value={state.config.tools.join(" ")} /> : null}
      {page !== undefined && page.processes.length > 0 ? (
        <>
          <Text style={[styles.title, styles.later]}>processes</Text>
          {page.processes.map((row) => {
            const key = row.spawn ?? "base"
            const label = row.system === undefined ? row.state : nameOf(row.system)
            return (
              <View key={row.image ?? "current"} style={styles.processRow}>
                <Pressable
                  style={styles.processLens}
                  accessibilityLabel={`view the ${label} context`}
                  disabled={onView === undefined}
                  onPress={onView === undefined ? undefined : () => onView(key, label)}
                >
                  <StateRow
                    name={row.state}
                    value={[row.system === undefined ? undefined : nameOf(row.system), row.mail > 0 ? `mail ${row.mail}` : undefined]
                      .filter((held) => held !== undefined)
                      .join(" · ")}
                    selected={view === key}
                  />
                </Pressable>
                {onSight !== undefined && (
                  <Pressable
                    accessibilityLabel={`the ${label} context's sight`}
                    onPress={() => onSight(row.image, label)}
                    hitSlop={6}
                    style={styles.sight}
                  >
                    <Ionicons name="eye-outline" size={13} color={color.inkSecondary} />
                  </Pressable>
                )}
              </View>
            )
          })}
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

const StateRow = ({ name, value, selected }: { name: string; value: string; selected?: boolean }) => (
  <View style={styles.row}>
    <Text style={[styles.name, selected === true && styles.selected]}>{name}</Text>
    <Text style={[styles.value, selected === true && styles.selected]} numberOfLines={1}>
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
  selected: { color: color.accent },
  processRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  processLens: { flex: 1 },
  sight: { padding: 2 },
})
