import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import type { AttachmentEntry } from "./attachments.tsx"
import { activityLabel } from "./activity.ts"
import { AddressLink } from "./address-link.tsx"
import { FaultError } from "./api.ts"
import { buildFeed, collapsedFeed } from "./feed.ts"
import { FeedRow } from "./rows.tsx"
import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

/**
 * THE FRAME PANE — one activation's thread beside the document (the
 * debugger's stack frame; MVC: another view, the same truth): the frame's
 * declaration (the record its call named as `system`) and its argument
 * (the call's `input`) at the top, then the frame's own stretch off the
 * one attributed feed, a child's stretch folded behind its call card
 * (tapping descends — the call tree walks, the dock's history walks
 * back), the live tail when this frame holds the machine. The pane's
 * composer speaks to the machine only while this frame is current; a
 * suspended or returned frame reads, nothing more.
 */
export const FramePane = ({
  machine,
  frame,
  onFrame,
  onOpen,
  onOpenRecord,
}: {
  machine: MachineHandle
  /** the frame's key: its call record's address, or "base" for the top */
  frame: string
  /** descend into a child frame's pane */
  onFrame: (key: string, label: string) => void
  /** media taps: different content takes the slot (the dock's law) */
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
  /** Open the target of an inline address from this frame. */
  onOpenRecord: (address: string) => void
}) => {
  const page = machine.page
  const busy = page?.busy === true
  const items = useMemo(() => (page === undefined ? [] : collapsedFeed(buildFeed(page), frame, page.frames, page.busy)), [page, frame])
  const row = page?.frames.find((held) => (held.frame ?? "base") === frame)
  const live = row?.state === "current"
  const tail = live ? activityLabel(machine.activity, machine.currentModel) : undefined
  // the frame's call record off the page: its `system` and `input` operands are the pane's head
  const call = useMemo(() => {
    const block = page?.trace.find((held) => held.id === frame)
    const body = block?.body
    if (body === undefined || body.kind !== "output") return undefined
    const use = body.completion.calls?.[0] ?? body.completion.call
    if (use === undefined || use.tool !== "call") return undefined
    const args = use.args as { system?: unknown; input?: unknown }
    return { system: typeof args.system === "string" ? args.system : undefined, input: typeof args.input === "string" ? args.input : undefined }
  }, [page, frame])
  // the declaration's first line as the frame's title — the record behind the `system` address, read once
  const [title, setTitle] = useState<string>()
  useEffect(() => {
    setTitle(undefined)
    const system = row?.system
    if (system === undefined) return
    let stale = false
    machine.api
      .closure(system)
      .then((records) => {
        if (stale) return
        const root = records[records.length - 1]
        const text = root === undefined || root.body.kind === "bytes" ? "" : (root.body.kind === "output" ? root.body.completion.content : root.body.content).map((part) => (part.kind === "text" ? part.text : "")).join("")
        const line = text.split("\n").find((held) => held.trim() !== "")?.trim()
        if (line !== undefined) setTitle(line.length > 80 ? `${line.slice(0, 77)}…` : line)
      })
      .catch((error: unknown) => {
        if (!stale && !(error instanceof FaultError)) setTitle(undefined)
      })
    return () => {
      stale = true
    }
  }, [machine.api, row?.system])

  const [draft, setDraft] = useState("")
  const [posting, setPosting] = useState(false)
  const speak = async (): Promise<void> => {
    const text = draft.trim()
    if (text === "" || !live || posting) return
    setPosting(true)
    try {
      if (await machine.send(text)) setDraft("")
    } catch {
      // the draft stands; the next page states the truth
    } finally {
      setPosting(false)
    }
  }

  return (
    <View style={styles.pane}>
      <ScrollView style={styles.feed} contentContainerStyle={styles.inner}>
        {row !== undefined && (
          <View style={styles.head}>
            <Text style={styles.headLine}>
              <Text style={styles.headKey}>{row.state}</Text>
              {row.system === undefined ? (
                <Text style={styles.headValue}> · the top frame</Text>
              ) : (
                <>
                  <Text style={styles.headValue}> · declaration </Text>
                  <AddressLink address={row.system} onOpen={onOpenRecord} />
                  {title === undefined ? null : <Text style={styles.headValue}> — {title}</Text>}
                </>
              )}
            </Text>
            {call?.input === undefined ? null : (
              <Text style={styles.argument} numberOfLines={6}>
                {call.input}
              </Text>
            )}
          </View>
        )}
        {items.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>Nothing ran under this frame yet.</Text>
          </View>
        ) : (
          items.map((item) => (
            <FeedRow key={item.id} item={item} blob={machine.api.payloadUrl} descriptors={machine.descriptors} onOpen={onOpen} onFrame={onFrame} onOpenRecord={onOpenRecord} />
          ))
        )}
        {tail !== undefined && <FeedRow item={{ kind: "chip", id: "activity", context: frame, label: tail, busy: true }} blob={machine.api.payloadUrl} descriptors={machine.descriptors} onOpen={onOpen} />}
      </ScrollView>
      {!live ? (
        <Text style={styles.note}>{row === undefined ? "no such frame on this page" : `${row.state} — this frame takes no words`}</Text>
      ) : (
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="write to the machine"
            placeholderTextColor={color.inkMuted}
            onSubmitEditing={() => void speak()}
            returnKeyType="send"
          />
          <Pressable role="button" accessibilityLabel="send" onPress={() => void speak()} disabled={draft.trim() === "" || posting} hitSlop={8}>
            <Ionicons name="arrow-up-circle" size={22} color={draft.trim() === "" ? color.inkMuted : color.accent} />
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
  head: { gap: 4, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: color.border },
  headLine: { fontSize: 12, color: color.inkSecondary },
  headKey: { fontSize: 11, fontWeight: "600", color: color.inkSection, textTransform: "uppercase", letterSpacing: 0.5 },
  headValue: { fontSize: 12, color: color.inkSecondary },
  argument: { fontSize: 12, fontFamily: font.mono, color: color.inkSecondary, lineHeight: 17 },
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
