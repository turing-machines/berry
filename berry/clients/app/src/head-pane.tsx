import { useMemo } from "react"
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native"
import { buildFeed } from "./feed.ts"
import { FeedRow } from "./rows.tsx"
import { Composer } from "./composer.tsx"
import type { MachineHandle } from "./use-machine.ts"
import { useHead } from "./use-head.ts"
import type { Palette } from "./theme.ts"

/** One head in the center: its feed, its composer, its close act. The
 * feed is inverted — the edge of the trace sits at the bottom, growth
 * scrolls itself into view. */
export const HeadPane = ({
  machine,
  head,
  palette,
  onBack,
}: {
  machine: MachineHandle
  head: string
  palette: Palette
  onBack?: () => void
}) => {
  const handle = useHead(machine, head)
  const feed = useMemo(() => (handle.page === undefined ? [] : [...buildFeed(handle.page)].reverse()), [handle.page])
  const closed = handle.page?.status === "closed"
  const debt = machine.page?.heads.find((held) => held.name === head)?.debt === true

  return (
    <View style={[styles.pane, { backgroundColor: palette.bg }]}>
      <View style={[styles.header, { borderColor: palette.border }]}>
        {onBack === undefined ? null : (
          <Pressable onPress={onBack} hitSlop={8}>
            <Text style={{ color: palette.accent, fontSize: 15 }}>‹ heads</Text>
          </Pressable>
        )}
        <Text style={[styles.name, { color: palette.text }]} numberOfLines={1}>
          {head}
        </Text>
        {debt ? <Text style={{ color: palette.warn, fontSize: 12 }}>working…</Text> : null}
        <View style={{ flex: 1 }} />
        {closed ? (
          <Text style={{ color: palette.dim, fontSize: 12 }}>closed</Text>
        ) : (
          <Pressable onPress={() => void handle.close()} hitSlop={8}>
            <Text style={{ color: palette.bad, fontSize: 13 }}>close</Text>
          </Pressable>
        )}
      </View>

      <FlatList
        inverted
        data={feed}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <FeedRow item={item} palette={palette} />}
        style={styles.feed}
        contentContainerStyle={styles.feedInner}
      />

      {handle.teaching === undefined ? null : (
        <Pressable onPress={handle.clearTeaching}>
          <Text style={[styles.teaching, { color: palette.bad }]}>{handle.teaching}</Text>
        </Pressable>
      )}
      <Composer palette={palette} closed={closed} onSend={handle.send} />
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 11, borderBottomWidth: 1 },
  name: { fontSize: 15, fontWeight: "600", maxWidth: 300 },
  feed: { flex: 1 },
  feedInner: { paddingVertical: 10 },
  teaching: { fontSize: 12, paddingHorizontal: 14, paddingVertical: 6 },
})
