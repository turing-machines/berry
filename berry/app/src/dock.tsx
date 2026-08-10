import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { BerryApi, type HeadEntry } from "./api"
import { HeadSurface } from "./head-surface"

/**
 * The dock's first resident: heads. With nothing docked it lists every
 * head the machine holds; docking a head mounts THE one head surface —
 * the same component the root uses, its own instance, so nothing of one
 * head's state (send, stop, pending, transient) can touch another's.
 * Screens and other residents arrive later beside this list, not
 * instead of it.
 */
const HEADS_POLL_MS = 4000

export const Dock = ({
  serverUrl,
  active,
  onToggleHead,
  openHeads,
}: {
  serverUrl: string
  active: string | undefined
  onToggleHead: (head: string) => void
  openHeads: ReadonlySet<string>
}) => {
  if (active !== undefined) {
    return (
      <View style={styles.fill}>
        <Pressable style={styles.back} onPress={() => onToggleHead(active)}>
          <Ionicons name="arrow-back-outline" size={15} color="#5b6270" />
          <Text style={styles.backText}>all heads</Text>
        </Pressable>
        <HeadSurface serverUrl={serverUrl} head={active} embedded onToggleHead={onToggleHead} openHeads={openHeads} />
      </View>
    )
  }
  return <HeadList serverUrl={serverUrl} onToggleHead={onToggleHead} />
}

const HeadList = ({ serverUrl, onToggleHead }: { serverUrl: string; onToggleHead: (head: string) => void }) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [heads, setHeads] = useState<readonly HeadEntry[]>()

  useEffect(() => {
    let alive = true
    const read = async (): Promise<void> => {
      try {
        const page = await api.heads()
        if (alive) setHeads(page.heads)
      } catch {
        // the next tick re-asks; the machine stays the truth
      }
    }
    void read()
    const timer = setInterval(() => void read(), HEADS_POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [api])

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.list}>
      {heads === undefined ? (
        <Text style={styles.hint}>Loading heads</Text>
      ) : (
        heads.map((entry) => (
          <Pressable key={entry.name} style={styles.headRow} onPress={() => onToggleHead(entry.name)}>
            <Ionicons name="git-branch-outline" size={15} color={entry.status === "open" ? "#1d6ef2" : "#8a8f99"} />
            <Text style={styles.headName} numberOfLines={1}>
              {entry.name}
            </Text>
            {entry.queued > 0 && <Text style={styles.headQueued}>{entry.queued} queued</Text>}
            <Text style={[styles.headStatus, entry.status !== "open" && styles.headStatusClosed]}>{entry.status}</Text>
          </Pressable>
        ))
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  back: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e3e7ee",
  },
  backText: { fontSize: 12, color: "#5b6270" },
  list: { padding: 10, gap: 6 },
  hint: { color: "#8a8f99", fontSize: 13, textAlign: "center", paddingVertical: 24 },
  headRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e3e7ee",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  headName: { flex: 1, fontSize: 13, fontWeight: "600", color: "#1c1f26" },
  headQueued: { fontSize: 11, color: "#b07d1e" },
  headStatus: { fontSize: 11, color: "#1d7a4f" },
  headStatusClosed: { color: "#8a8f99" },
})
