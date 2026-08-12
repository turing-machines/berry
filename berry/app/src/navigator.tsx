import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import type { HeadEntry, StoreEntryView } from "./api"
import type { ScreenName } from "./panes"
import { color, font } from "./theme"

/**
 * THE NAVIGATOR: lists, never content. Two sections with distinct
 * identities — HEADS are conversations (selecting one fills the
 * center), SCREENS are the names whose present faces stand in the aux
 * dock (§12.4: the dock is the standing home; selecting a name opens
 * its face beside, NEVER inline in this list — a live frame between
 * navigation rows was the pile this layout killed). A head row's dot
 * states the machine's live word: busy or resting — the whole
 * machine's sign of life in one glance. Hover reveals the secondary
 * gesture on a head: open beside, without surrendering the center.
 */
export const NAV_SECTION_HEADS = "heads"
export const NAV_SECTION_SCREENS = "screens"
export const NAV_SECTION_STORE = "store"

const Section = ({
  title,
  folded,
  onToggle,
  children,
}: {
  title: string
  folded: boolean
  onToggle: () => void
  children: React.ReactNode
}) => (
  <View style={styles.section}>
    <Pressable accessibilityLabel={`${folded ? "unfold" : "fold"} ${title}`} style={styles.sectionHead} onPress={onToggle}>
      <Ionicons name={folded ? "chevron-forward" : "chevron-down"} size={11} color={color.inkSection} />
      <Text style={styles.sectionTitle}>{title.toUpperCase()}</Text>
    </Pressable>
    {!folded && children}
  </View>
)

const HeadRow = ({
  entry,
  selected,
  beside,
  busy,
  onSelect,
  onOpenBeside,
}: {
  entry: HeadEntry
  selected: boolean
  beside: boolean
  busy: boolean
  onSelect: () => void
  onOpenBeside: () => void
}) => {
  const [hovered, setHovered] = useState(false)
  return (
    <Pressable
      accessibilityLabel={`head ${entry.name}`}
      style={[styles.row, selected && styles.rowSelected]}
      onPress={onSelect}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
    >
      <View style={[styles.dot, busy ? styles.dotBusy : styles.dotResting]} />
      <Text style={styles.rowName} numberOfLines={1}>
        {entry.name}
      </Text>
      {entry.queued > 0 && <Text style={styles.rowBadge}>{entry.queued}</Text>}
      {(hovered || beside || Platform.OS !== "web") && (
        <Pressable accessibilityLabel={`open ${entry.name} beside`} onPress={onOpenBeside} hitSlop={6}>
          <Ionicons name="albums-outline" size={14} color={beside ? color.accent : color.inkMuted} />
        </Pressable>
      )}
    </Pressable>
  )
}

/** The fill marks what is SHOWING (the active pane) — one row at most;
 * a name merely standing open in the dock keeps only the accent icon,
 * so two open screens can never both read as selected. */
const ScreenRow = ({ screen, active, open, onOpen }: { screen: ScreenName; active: boolean; open: boolean; onOpen: () => void }) => (
  <Pressable accessibilityLabel={`screen ${screen.name}`} style={[styles.row, active && styles.rowSelected]} onPress={onOpen}>
    <Ionicons name="globe-outline" size={14} color={open || active ? color.accent : color.inkMuted} />
    <Text style={styles.rowName} numberOfLines={1}>
      {screen.name}
    </Text>
    {screen.head !== "main" && (
      <Text style={styles.rowNote} numberOfLines={1}>
        {screen.head}
      </Text>
    )}
  </Pressable>
)

export const Navigator = ({
  heads,
  screens,
  stores,
  busyHeads,
  center,
  view,
  besideIds,
  activePaneId,
  folded,
  onToggleFolded,
  onSelectHead,
  onOpenHeadBeside,
  onOpenScreen,
  onOpenStoreBlock,
}: {
  heads: readonly HeadEntry[] | undefined
  screens: readonly ScreenName[]
  /** §8.4: each head's folded store — the STORE section lists the
   * center head's entries, canonical key order, the door's own fold. */
  stores: ReadonlyMap<string, readonly StoreEntryView[]>
  busyHeads: ReadonlySet<string>
  center: string
  /** What the center shows — a head's conversation or the record. */
  view: "head" | "graph"
  besideIds: ReadonlySet<string>
  /** The pane the aux dock is SHOWING — the one row the fill may mark. */
  activePaneId: string
  folded: readonly string[]
  onToggleFolded: (section: string) => void
  onSelectHead: (head: string) => void
  onOpenHeadBeside: (head: string) => void
  onOpenScreen: (screen: ScreenName) => void
  /** A store row opens the named block's inspector beside — the road to
   * the standing thing itself, its roles and its export. */
  onOpenStoreBlock: (block: string) => void
}) => {
  // The sidebar lists LIVE lines only: a closed head leaves the list
  // the moment it ends — spawned one-shots would otherwise silt the
  // navigator up forever. Nothing is lost: the record surface (the
  // graph) is the audit road, and every closed line stays readable
  // there.
  const open = heads?.filter((entry) => entry.status === "open")
  return (
  <ScrollView style={styles.fill} contentContainerStyle={styles.list}>
    <Section title={NAV_SECTION_HEADS} folded={folded.includes(NAV_SECTION_HEADS)} onToggle={() => onToggleFolded(NAV_SECTION_HEADS)}>
      {open === undefined ? (
        <Text style={styles.hint}>Loading heads</Text>
      ) : open.length === 0 ? (
        <Text style={styles.hint}>No open heads</Text>
      ) : (
        open.map((entry) => (
          <HeadRow
            key={entry.name}
            entry={entry}
            selected={view === "head" && entry.name === center}
            beside={besideIds.has(`head:${entry.name}`)}
            busy={busyHeads.has(entry.name)}
            onSelect={() => onSelectHead(entry.name)}
            onOpenBeside={() => onOpenHeadBeside(entry.name)}
          />
        ))
      )}
    </Section>
    <Section title={NAV_SECTION_SCREENS} folded={folded.includes(NAV_SECTION_SCREENS)} onToggle={() => onToggleFolded(NAV_SECTION_SCREENS)}>
      {screens.length === 0 ? (
        <Text style={styles.hint}>Nothing presented yet</Text>
      ) : (
        screens.map((screen) => (
          <ScreenRow
            key={`${screen.head}/${screen.key}`}
            screen={screen}
            active={activePaneId === `name:${screen.head}/${screen.key}`}
            open={besideIds.has(`name:${screen.head}/${screen.key}`)}
            onOpen={() => onOpenScreen(screen)}
          />
        ))
      )}
    </Section>
    {/* §8.4: the center head's standing store — key → named block, the
        door's own fold. A row opens the block's inspector beside, where
        its standing roles, its closure gauge and its export live: the
        skill you would share stands HERE, under its key — never fish a
        body block out of the feed. */}
    <Section title={NAV_SECTION_STORE} folded={folded.includes(NAV_SECTION_STORE)} onToggle={() => onToggleFolded(NAV_SECTION_STORE)}>
      {(stores.get(center) ?? []).length === 0 ? (
        <Text style={styles.hint}>Nothing standing yet</Text>
      ) : (
        (stores.get(center) ?? []).map((entry) => (
          <Pressable
            key={entry.key}
            accessibilityLabel={`store entry ${entry.key}`}
            style={[styles.row, activePaneId === `block:${entry.block}` && styles.rowSelected]}
            onPress={() => onOpenStoreBlock(entry.block)}
          >
            <Ionicons name="cube-outline" size={13} color={besideIds.has(`block:${entry.block}`) ? color.accent : color.inkMuted} />
            <Text style={styles.rowName} numberOfLines={1}>
              {entry.key}
            </Text>
            <Text style={styles.rowId} numberOfLines={1}>
              {entry.block.slice("sha256:".length, "sha256:".length + 8)}
            </Text>
          </Pressable>
        ))
      )}
    </Section>
  </ScrollView>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { paddingVertical: 8, paddingHorizontal: 8, gap: 14 },
  section: { gap: 2 },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 4 },
  sectionTitle: { fontSize: 11, fontWeight: "600", color: color.inkSection, letterSpacing: 0.8 },
  hint: { color: color.inkMuted, fontSize: 12, paddingHorizontal: 10, paddingVertical: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minHeight: 32,
  },
  rowSelected: { backgroundColor: color.accentFill },
  rowName: { flex: 1, fontSize: 13, color: color.ink },
  rowNote: { fontSize: 11, color: color.inkMuted },
  rowId: { fontSize: 11, color: color.inkMuted, fontFamily: font.mono },
  rowBadge: {
    fontSize: 11,
    color: color.amber,
    fontVariant: ["tabular-nums"],
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotBusy: { backgroundColor: color.accent },
  dotResting: { backgroundColor: color.okDot },
})
