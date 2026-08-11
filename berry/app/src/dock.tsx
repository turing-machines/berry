import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { BerryApi, isObject, type HeadEntry, type StoreEntryView } from "./api"
import { HeadSurface } from "./head-surface"
import { ScreenFrame } from "./screen"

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
      <NamedScreens serverUrl={serverUrl} />
    </ScrollView>
  )
}

/**
 * §12.4: named screens — `screen/*` store keys. What a name shows
 * follows the fold: each poll re-reads the machine's ONE fold
 * (GET /store), so a re-stored key swaps the open frame in place. The
 * feed shows landings where they landed; a NAME shows its current face
 * here, the dock being the standing home. Main's store for now — the
 * head the shell mounts.
 */
const NamedScreens = ({ serverUrl }: { serverUrl: string }) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [named, setNamed] = useState<readonly StoreEntryView[]>([])
  const [openKey, setOpenKey] = useState<string>()
  const [frame, setFrame] = useState<Readonly<{ block: string; uri?: string; undrawn?: string }>>()
  // A refused act is stated, never swallowed (§14.10: the refusal
  // carries its own teaching — losing it silently hides the mend).
  const [actNote, setActNote] = useState<string>()

  useEffect(() => {
    let alive = true
    const read = async (): Promise<void> => {
      try {
        const page = await api.store("main")
        if (alive) setNamed(page.entries.filter((entry) => entry.key.startsWith("screen/")))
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

  const current = openKey === undefined ? undefined : named.find((entry) => entry.key === openKey)
  const currentBlock = current?.block

  // The name's target decides the frame road — DECIDED, never guessed
  // (§10.8): a blob descriptor loads through the frame door, a §11.10
  // manifest shape (json map first, block parts after) from its tree
  // origin, and anything else is stated as undrawable — a guessed tree
  // road once showed a raw manifest fault where a note belonged.
  useEffect(() => {
    if (currentBlock === undefined) {
      setFrame(undefined)
      return
    }
    let alive = true
    void (async () => {
      try {
        const envelope = await api.block(currentBlock)
        if (!alive) return
        if (envelope.type === "blob") {
          setFrame({ block: currentBlock, uri: api.screenUrl(currentBlock) })
          return
        }
        const parts = isObject(envelope.payload) && Array.isArray(envelope.payload["parts"]) ? envelope.payload["parts"] : undefined
        const first = parts?.[0]
        if (parts !== undefined && parts.length > 1 && isObject(first) && first["kind"] === "json") {
          setFrame({ block: currentBlock, uri: api.treeUrl(currentBlock, "index.html") })
          return
        }
        setFrame({ block: currentBlock, undrawn: `this name's target is a ${envelope.type} block, not a page — the glass draws html blobs and tree manifests` })
      } catch {
        if (alive) setFrame(undefined)
      }
    })()
    return () => {
      alive = false
    }
  }, [api, currentBlock])

  if (named.length === 0) return null
  return (
    <View style={styles.screens}>
      <Text style={styles.screensTitle}>SCREENS</Text>
      {named.map((entry) => (
        <View key={entry.key}>
          <Pressable style={styles.headRow} onPress={() => setOpenKey((open) => (open === entry.key ? undefined : entry.key))}>
            <Ionicons name="globe-outline" size={15} color={openKey === entry.key ? "#1d6ef2" : "#8a8f99"} />
            <Text style={styles.headName} numberOfLines={1}>
              {entry.key.slice("screen/".length)}
            </Text>
            <Ionicons name={openKey === entry.key ? "chevron-up-outline" : "chevron-down-outline"} size={14} color="#8a8f99" />
          </Pressable>
          {openKey === entry.key && frame !== undefined && frame.block === entry.block && frame.uri !== undefined && (
            <ScreenFrame
              uri={frame.uri}
              title={entry.key}
              onReport={(report) =>
                void api
                  .act("main", entry.block, report)
                  .then(() => setActNote(undefined))
                  .catch((cause: unknown) => setActNote(cause instanceof Error ? cause.message : String(cause)))
              }
            />
          )}
          {openKey === entry.key && actNote !== undefined && <Text style={styles.undrawn}>{actNote}</Text>}
          {openKey === entry.key && frame !== undefined && frame.block === entry.block && frame.undrawn !== undefined && (
            <Text style={styles.undrawn}>{frame.undrawn}</Text>
          )}
        </View>
      ))}
    </View>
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
  screens: { gap: 6, paddingTop: 10 },
  screensTitle: { fontSize: 11, fontWeight: "600", color: "#7d8595", letterSpacing: 1, paddingHorizontal: 2 },
  undrawn: { color: "#a13a2c", fontSize: 12, backgroundColor: "#fbeae7", borderRadius: 8, padding: 10 },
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
