import { Ionicons } from "@expo/vector-icons"
import { useMemo, useState } from "react"
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import type { AttachmentEntry } from "./attachments.tsx"
import { activityLabel } from "./activity.ts"
import { buildFeed, collapsedFeed } from "./feed.ts"
import { FeedRow } from "./rows.tsx"
import type { MachineHandle } from "./use-machine.ts"
import { color } from "./theme.ts"

/**
 * THE CONTEXT PANE — one context's thread beside the document (the era's
 * threads over the one chain; MVC: another view, the same truth): the
 * context's own stretch off the one attributed feed, a child's stretch
 * folded behind its handle (tapping descends — the call tree walks), the
 * live tail when this context holds the machine. The pane's composer
 * speaks TO this context: words to the current context are the
 * machine's own input, words to a standing image post as mail
 * (delivered at switch-in); a context with no standing image takes
 * nothing, and the pane says so.
 */
export const ContextPane = ({
  machine,
  holdKey,
  onContext,
  onOpen,
  onOpenRecord,
}: {
  machine: MachineHandle
  /** the context's attribution key: its spawn call's address, or "base" */
  holdKey: string
  /** descend into a child context's pane */
  onContext: (key: string, label: string) => void
  /** media taps: different content takes the slot (the dock's law) */
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
  /** Open the target of an inline address from this context. */
  onOpenRecord: (address: string) => void
}) => {
  const page = machine.page
  const busy = page?.busy === true
  const items = useMemo(
    () => (page === undefined ? [] : collapsedFeed(buildFeed(page), holdKey, page.processes, page.busy)),
    [page, holdKey],
  )
  const row = page?.processes.find((held) => (held.spawn ?? "base") === holdKey)
  const currentKey = page?.processes[0]?.spawn ?? "base"
  const live = holdKey === currentKey
  const tail = live ? activityLabel(machine.activity, machine.currentModel) : undefined

  const [draft, setDraft] = useState("")
  const [posting, setPosting] = useState(false)
  const speak = async (): Promise<void> => {
    const text = draft.trim()
    if (text === "" || row === undefined || posting) return
    setPosting(true)
    try {
      // to the current context: the machine's own input; to a standing
      // image: the operator's post — delivered at switch-in
      if (row.state === "current") {
        if (await machine.send(text)) setDraft("")
      } else if (row.image !== undefined) {
        await machine.api.post(row.image, text)
        setDraft("")
      }
    } catch {
      // the draft stands; the next page states the table's truth
    } finally {
      setPosting(false)
    }
  }

  return (
    <View style={styles.pane}>
      <ScrollView style={styles.feed} contentContainerStyle={styles.inner}>
        {items.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>Nothing ran under this context yet.</Text>
          </View>
        ) : (
          items.map((item) => (
            <FeedRow key={item.id} item={item} blob={machine.api.payloadUrl} descriptors={machine.descriptors} onOpen={onOpen} onContext={onContext} onOpenRecord={onOpenRecord} />
          ))
        )}
        {tail !== undefined && (
          <FeedRow
            item={{ kind: "chip", id: "activity", context: holdKey, label: tail, busy: machine.activity.kind !== "fault" || machine.activity.backoffMs !== undefined }}
            blob={machine.api.payloadUrl}
            descriptors={machine.descriptors}
            onOpen={onOpen}
          />
        )}
      </ScrollView>
      {row === undefined ? (
        <Text style={styles.note}>no standing image — this context takes no words</Text>
      ) : (
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder={row.state === "current" ? "write to the machine" : row.state === "running" ? "write to the running context" : "post mail — delivers at switch-in"}
            placeholderTextColor={color.inkMuted}
            onSubmitEditing={() => void speak()}
            returnKeyType="send"
          />
          <Pressable
            role="button"
            accessibilityLabel={row.state === "current" ? "send" : "post mail"}
            onPress={() => void speak()}
            disabled={draft.trim() === "" || posting}
            hitSlop={8}
          >
            <Ionicons name={row.state === "current" ? "arrow-up-circle" : "mail-outline"} size={22} color={draft.trim() === "" ? color.inkMuted : color.accent} />
          </Pressable>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  feed: { flex: 1 },
  inner: { padding: 12, gap: 10 },
  empty: { alignItems: "center", paddingVertical: 32 },
  emptyText: { color: color.inkMuted, fontSize: 13 },
  note: { color: color.inkMuted, fontSize: 11, textAlign: "center", paddingVertical: 10 },
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: color.border,
  },
  input: { flex: 1, fontSize: 13, color: color.ink, paddingVertical: 6 },
})
