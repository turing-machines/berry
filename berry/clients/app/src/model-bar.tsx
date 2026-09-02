import { useState } from "react"
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"

import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

/**
 * THE MODEL BAR, the legacy's floor: one thin strip along the shell's
 * bottom stating the RESOLVED model — the machine's own fact from the
 * trace, never a client-local mirror — and, on press, the catalog the
 * page carries to pick from. A pick asks the machine to select (POST
 * /model): the record states the selection and the bar re-reads the
 * page instead of echoing the choice locally; a busy machine refuses and
 * the refusal reads in the notification bar.
 */
/** A count for the gauge: thousands and millions read at a glance. */
const compact = (value: number): string =>
  value >= 1_000_000 ? `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M` : value >= 1_000 ? `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k` : String(value)

/**
 * THE RESOURCE GAUGE (§12): the contract's spend against its wall, the
 * cache share of the input (the provider re-reads the standing prefix from
 * its cache each cycle, so the fresh count is the work and the share is
 * how well the window holds its prefix), the cost by the declared price
 * row, and the cycles — every number the fold's, read from the page. A
 * press on a token contract raises it: a fresh declaration with the same
 * budget counted from here, the operator's "continue" at the wall.
 */
const ResourceGauge = ({ machine }: { machine: MachineHandle }) => {
  const resources = machine.resources
  if (resources === undefined) return null
  const budget = resources.declared["tokens"]
  const spent = resources.spent.tokens.total
  const share = budget === undefined || budget <= 0 ? undefined : Math.min(1, spent / budget)
  const nearWall = share !== undefined && share >= 0.85
  const cost = resources.cost === undefined ? undefined : `$${resources.cost.usd < 0.01 ? resources.cost.usd.toFixed(4) : resources.cost.usd.toFixed(2)}`
  const input = resources.spent.tokens.input
  const cached = Math.min(resources.spent.tokens.cachedInput, input)
  const cache = input > 0 ? ` · ${compact(input - cached)} fresh · ${Math.round((cached / input) * 100)}% cache` : ""
  const label = (budget === undefined ? `${compact(spent)} tokens` : `${compact(spent)} / ${compact(budget)} tokens`) + cache
  const raise = budget === undefined || !resources.declare ? undefined : () => void machine.declareResources({ tokens: budget })
  return (
    <Pressable
      role="button"
      accessibilityLabel={raise === undefined ? "resource gauge" : "raise the token contract"}
      style={styles.gauge}
      onPress={raise}
      disabled={raise === undefined}
      hitSlop={6}
    >
      {share !== undefined && (
        <View style={styles.meter}>
          <View style={[styles.meterFill, { width: `${Math.round(share * 100)}%` }, nearWall && styles.meterWarn]} />
        </View>
      )}
      <Text style={[styles.gaugeText, nearWall && styles.gaugeWarn]} numberOfLines={1}>
        {label}
        {cost === undefined ? "" : ` · ${cost}`}
        {` · ${resources.spent.steps} cycles`}
        {resources.frames.length === 0 ? "" : ` · ${resources.frames.length} frames`}
      </Text>
    </Pressable>
  )
}

export const ModelBar = ({ machine }: { machine: MachineHandle }) => {
  const [open, setOpen] = useState(false)
  const current = machine.currentModel

  return (
    <View style={styles.floor}>
      {open && (
        <>
          <Pressable accessibilityLabel="dismiss model menu" style={styles.backdrop} onPress={() => setOpen(false)} />
          <View style={styles.menu}>
            <ScrollView style={styles.menuScroll} contentContainerStyle={styles.menuBody}>
              {machine.models.length === 0 && <Text style={styles.menuNote}>the machine offers no catalog</Text>}
              {machine.models.map((name) => (
                <Pressable
                  key={name}
                  role="button"
                  accessibilityLabel={`use ${name}`}
                  style={({ pressed }) => [styles.row, pressed && styles.rowHover]}
                  onPress={() => {
                    setOpen(false)
                    if (name !== current) void machine.selectModel(name)
                  }}
                >
                  <Text style={[styles.rowName, name === current && styles.rowNamePicked]} numberOfLines={1}>
                    {name}
                  </Text>
                  {name === current && <Ionicons name="checkmark" size={14} color={color.accent} />}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </>
      )}
      <View style={styles.bar}>
        <Pressable role="button" accessibilityLabel="pick the model" style={styles.currentPress} onPress={() => setOpen((prior) => !prior)} hitSlop={6}>
          <Ionicons name="sparkles-outline" size={12} color={open ? color.accent : color.inkMuted} />
          <Text style={[styles.current, open && styles.currentOpen]} numberOfLines={1}>
            {current}
          </Text>
          <Ionicons name={open ? "chevron-down" : "chevron-up"} size={11} color={color.inkMuted} />
        </Pressable>
        <ResourceGauge machine={machine} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  floor: { position: "relative" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 3,
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderTopColor: color.border,
    minHeight: 24,
  },
  currentPress: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flexShrink: 1 },
  gauge: { flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto", minWidth: 0, flexShrink: 1 },
  meter: { width: 72, height: 4, borderRadius: 2, backgroundColor: color.fill, overflow: "hidden" },
  meterFill: { height: 4, backgroundColor: color.accent },
  meterWarn: { backgroundColor: color.warn },
  gaugeText: { fontSize: 11, color: color.inkMuted, ...(Platform.OS === "web" ? { fontFamily: font.mono } : {}) },
  gaugeWarn: { color: color.warn },
  current: { fontSize: 11, color: color.inkSecondary, ...(Platform.OS === "web" ? { fontFamily: font.mono } : {}) },
  currentOpen: { color: color.accent },
  backdrop: { position: "absolute", left: -4000, right: -4000, top: -4000, bottom: 0 },
  menu: {
    position: "absolute",
    bottom: "100%",
    left: 8,
    marginBottom: 6,
    minWidth: 300,
    maxWidth: 420,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 10,
    boxShadow: `0 6px 20px ${color.shadow}`,
    overflow: "hidden",
  },
  menuScroll: { maxHeight: 320 },
  menuBody: { paddingVertical: 4 },
  menuNote: { fontSize: 12, color: color.inkMuted, paddingHorizontal: 12, paddingVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6 },
  rowHover: { backgroundColor: color.fill },
  rowName: { flex: 1, fontSize: 12.5, color: color.ink },
  rowNamePicked: { color: color.accent, fontWeight: "600" },
})
