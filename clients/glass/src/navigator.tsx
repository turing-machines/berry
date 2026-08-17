import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import type { HeadEntry, StoreEntryView } from "../../packages/protocol/api"
import type { LiveViewEntry, SurfaceName } from "./panes"
import type { StoreTreeNode } from "./store-tree"
import { storeTreeOf, treeHoldsBlock } from "./store-tree"
import { color, font } from "../../packages/ui/theme"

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
export const NAV_SECTION_SURFACES = "surfaces"
export const NAV_SECTION_STORE = "store"
export const NAV_SECTION_LIVE = "live"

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

/** The STORE section's tree rows (store-tree.ts): a branching node
 * (two or more children) folds; a single-child chain compresses into
 * one full-path row — nothing a fold would hide. Groups start folded
 * (which is the point of grouping); the eye's open set is the only
 * state, and a folded group holding the SHOWING block wears the fill
 * so a selection never goes invisible. */
const StoreRows = ({
  nodes,
  depth,
  opened,
  onToggle,
  activePaneId,
  besideIds,
  onOpenStoreBlock,
}: {
  nodes: readonly StoreTreeNode[]
  depth: number
  opened: ReadonlySet<string>
  onToggle: (path: string) => void
  activePaneId: string
  besideIds: ReadonlySet<string>
  onOpenStoreBlock: (block: string) => void
}) => (
  <>
    {nodes.map((node) =>
      node.kind === "leaf" ? (
        <Pressable
          key={`leaf:${node.entry.key}`}
          accessibilityLabel={`store entry ${node.entry.key}`}
          style={[styles.row, depth > 0 && { paddingLeft: 10 + depth * 14 }, activePaneId === `block:${node.entry.block}` && styles.rowSelected]}
          onPress={() => onOpenStoreBlock(node.entry.block)}
        >
          <Ionicons name="cube-outline" size={13} color={besideIds.has(`block:${node.entry.block}`) ? color.accent : color.inkMuted} />
          <Text style={styles.rowName} numberOfLines={1}>
            {node.label}
          </Text>
          <Text style={styles.rowId} numberOfLines={1}>
            {node.entry.block.slice("sha256:".length, "sha256:".length + 8)}
          </Text>
        </Pressable>
      ) : (
        <View key={`group:${node.path}`}>
          <Pressable
            accessibilityLabel={`${opened.has(node.path) ? "fold" : "unfold"} store group ${node.label}`}
            style={[
              styles.row,
              depth > 0 && { paddingLeft: 10 + depth * 14 },
              !opened.has(node.path) && activePaneId.startsWith("block:") && treeHoldsBlock(node, activePaneId.slice("block:".length)) && styles.rowSelected,
            ]}
            onPress={() => onToggle(node.path)}
          >
            <Ionicons name={opened.has(node.path) ? "chevron-down" : "chevron-forward"} size={11} color={color.inkMuted} />
            <Text style={styles.rowName} numberOfLines={1}>
              {node.label}
            </Text>
            <Text style={styles.rowNote}>{node.count}</Text>
          </Pressable>
          {opened.has(node.path) && (
            <StoreRows
              nodes={node.children}
              depth={depth + 1}
              opened={opened}
              onToggle={onToggle}
              activePaneId={activePaneId}
              besideIds={besideIds}
              onOpenStoreBlock={onOpenStoreBlock}
            />
          )}
        </View>
      ),
    )}
  </>
)

/** The fill marks what is SHOWING (the active pane) — one row at most;
 * a name merely standing open in the dock keeps only the accent icon,
 * so two open surfaces can never both read as selected. */
const SurfaceRow = ({ surface, active, open, onOpen }: { surface: SurfaceName; active: boolean; open: boolean; onOpen: () => void }) => (
  <Pressable accessibilityLabel={`surface ${surface.name}`} style={[styles.row, active && styles.rowSelected]} onPress={onOpen}>
    <Ionicons name="globe-outline" size={14} color={open || active ? color.accent : color.inkMuted} />
    <Text style={styles.rowName} numberOfLines={1}>
      {surface.name}
    </Text>
    {surface.head !== "main" && (
      <Text style={styles.rowNote} numberOfLines={1}>
        {surface.head}
      </Text>
    )}
  </Pressable>
)

export const Navigator = ({
  heads,
  surfaces,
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
  onOpenSurface,
  onOpenStoreBlock,
  views,
  onOpenView,
}: {
  heads: readonly HeadEntry[] | undefined
  surfaces: readonly SurfaceName[]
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
  onOpenSurface: (surface: SurfaceName) => void
  /** A store row opens the named block's inspector beside — the road to
   * the standing thing itself, its roles and its export. */
  onOpenStoreBlock: (block: string) => void
  /** §11.17 THE STANDING LAW: everything that STANDS is listed here —
   * the dock only SHOWS. A live view the user closed beside is still
   * standing (its process lives), so its row is the way back; the row
   * dies with the process, exactly as the view does. */
  views: readonly LiveViewEntry[]
  onOpenView: (process: string) => void
}) => {
  // The sidebar lists LIVE lines only: a closed head leaves the list
  // the moment it ends — spawned one-shots would otherwise silt the
  // navigator up forever. Nothing is lost: the record surface (the
  // graph) is the audit road, and every closed line stays readable
  // there.
  const open = heads?.filter((entry) => entry.status === "open")
  // The eye's open store groups — ephemeral, never machine state.
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())
  const toggleGroup = (path: string): void =>
    setOpenGroups((prior) => {
      const next = new Set(prior)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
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
    <Section title={NAV_SECTION_SURFACES} folded={folded.includes(NAV_SECTION_SURFACES)} onToggle={() => onToggleFolded(NAV_SECTION_SURFACES)}>
      {surfaces.length === 0 ? (
        <Text style={styles.hint}>Nothing presented yet</Text>
      ) : (
        surfaces.map((surface) => (
          <SurfaceRow
            key={`${surface.head}/${surface.key}`}
            surface={surface}
            active={activePaneId === `name:${surface.head}/${surface.key}`}
            open={besideIds.has(`name:${surface.head}/${surface.key}`)}
            onOpen={() => onOpenSurface(surface)}
          />
        ))
      )}
    </Section>
    <Section title={NAV_SECTION_LIVE} folded={folded.includes(NAV_SECTION_LIVE)} onToggle={() => onToggleFolded(NAV_SECTION_LIVE)}>
      {views.length === 0 ? (
        <Text style={styles.hint}>Nothing live yet</Text>
      ) : (
        views.map((entry) => (
          <Pressable
            key={entry.process}
            accessibilityLabel={`live view ${entry.title}`}
            style={[styles.row, activePaneId === `live:${entry.process}` && styles.rowSelected]}
            onPress={() => onOpenView(entry.process)}
          >
            <Ionicons name="radio-outline" size={13} color={besideIds.has(`live:${entry.process}`) ? color.accent : color.inkMuted} />
            <Text style={styles.rowName} numberOfLines={1}>
              {entry.title}
            </Text>
            <Text style={styles.rowNote} numberOfLines={1}>
              {entry.head}
            </Text>
          </Pressable>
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
        <StoreRows
          nodes={storeTreeOf(stores.get(center) ?? [])}
          depth={0}
          opened={openGroups}
          onToggle={toggleGroup}
          activePaneId={activePaneId}
          besideIds={besideIds}
          onOpenStoreBlock={onOpenStoreBlock}
        />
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
