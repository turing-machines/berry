import { Ionicons } from "@expo/vector-icons"
import { attachmentName } from "../../../utils/file-name.ts"
import { useCallback, useEffect, useRef, useState } from "react"
import { BackHandler, Platform, Pressable, Text, View } from "react-native"
import type { Slot } from "./browser-layer.tsx"
import { AttachmentActions, MediaSurface } from "./attachments.tsx"
import type { DockContent, MediaEntry } from "./presentation-types.ts"
import { InfoPane } from "./info-pane.tsx"
import { StatePanel } from "./state-panel.tsx"
import { ScreenPane } from "./screen-pane"
import { BrowserPane } from "./browser-pane.tsx"
import { ScreensPane } from "./screens-pane.tsx"
import { SessionPane } from "./session-pane.tsx"
import { RecordingPane } from "./recording-pane.tsx"
import { LiveMediaRow } from "./media-controls.tsx"
import { color, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

/** Where the dock shows the browser. On the web the pages are laid over this slot from the workspace's browser
 * layer, so that leaving the tab never unmounts them; the slot reports its place in the window and, on leaving,
 * that it is gone. */
const BrowserSlot = ({ container, onSlot }: Readonly<{ container: number; onSlot(slot: Slot | undefined): void }>) => {
  const ref = useRef<View>(null)
  const measure = useCallback(() => {
    const rect = (ref.current as unknown as { getBoundingClientRect?(): DOMRect } | null)?.getBoundingClientRect?.()
    if (rect !== undefined && rect.width > 0 && rect.height > 0) onSlot({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
  }, [onSlot])
  useEffect(() => { measure() }, [measure, container])
  useEffect(() => () => onSlot(undefined), [onSlot])
  return <View ref={ref} style={styles.slot} onLayout={measure} />
}

/** The dock's pages that the Berry card leads to; each keeps the way back to the card, the way a details page does. */
const FROM_INFO = new Set<DockContent["kind"]>(["state", "screens", "browser", "session", "recording", "screen"])

export const AuxDock = ({ content, machine, server, container, narrow = false, onClose, onContent, onMedia, onBrowserSlot }: Readonly<{
  content: DockContent
  machine: MachineHandle
  server: string
  /** The workspace's width: the browser slot measures itself again when it changes. */
  container: number
  onBrowserSlot(slot: Slot | undefined): void
  /** On a phone the pane is the whole screen and closes with a back arrow. */
  narrow?: boolean
  onClose(): void
  onContent(content: DockContent): void
  onMedia(entries: readonly MediaEntry[], index: number): void
}>) => {
  const label = content.kind === "state" ? "Machine details" : content.kind === "info" ? "Berry" : content.kind === "session" ? "Session" : content.kind === "recording" ? "Recording" : content.kind === "screen" || content.kind === "screens" ? "Screens" : content.kind === "browser" ? "Browser" : content.entries[content.index] ? attachmentName(content.entries[content.index]!) : "File"
  // A phone's page opened from the Berry card goes back to the card, and anything else goes back to the chat, by the
  // bar's arrow and by the system's back alike; the dock is mounted while it is open, so the memory ends with it.
  const [viaCard, setViaCard] = useState(false)
  const fromCard = useCallback((next: DockContent): void => { setViaCard(true); onContent(next) }, [onContent])
  const toCard = viaCard && content.kind !== "info"
  const back = useCallback((): void => {
    if (toCard) { setViaCard(false); onContent({ kind: "info", server }) } else onClose()
  }, [toCard, onContent, onClose, server])
  const observed = useRef<Readonly<{ key: string; open: boolean }> | undefined>(undefined)
  useEffect(() => {
    const selected = content.kind === "session" ? machine.sessions.find(session => session.sessid === content.sessid)
      : content.kind === "recording" ? machine.recordings.find(recording => recording.id.replace(/^sha256:/, "") === content.id.replace(/^sha256:/, "")) : undefined
    const key = `${server}/${machine.generation}/${content.kind}/${content.kind === "session" ? content.sessid : content.kind === "recording" ? content.id : ""}`
    const previous = observed.current
    const open = selected === undefined ? undefined : selected.status !== "terminal" && selected.status !== "closed"
    observed.current = open === undefined ? undefined : { key, open }
    // Only a witnessed ending leaves the screen. Opening an archive is a read,
    // and the completion of a different session cannot move this view.
    if (open !== false || previous?.key !== key || !previous.open) return
    setViaCard(false)
    if (selected?.caller !== undefined && selected.caller !== machine.sessions[0]?.sessid) onContent({ kind: "session", sessid: selected.caller, server })
    else onClose()
  }, [content, server, machine.generation, machine.sessions, machine.recordings, onContent, onClose])
  useEffect(() => {
    if (!narrow) return
    const held = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true })
    return () => held.remove()
  }, [narrow, back])
  const entry = content.kind === "media" ? content.entries[content.index] : undefined
  const actions = entry !== undefined && <AttachmentActions entry={entry} size={narrow ? 20 : 16} />
  // On a phone the dock is a screen of the app, the way a messenger shows a chat's details, and it is one frame
  // whatever it shows: the app's own ground from edge to edge, so that no band stands against the status bar, the
  // same room at the top for every page, and in that room a round way back, with the row of a call or a recording
  // beside it while one lasts, so that it can be ended from here. No bar of names, and no rule of its own per page:
  // a page that got a different top was a strip on some pages and none on others (2026-09-19).
  if (narrow) return (
    <View style={styles.phone}>
    {content.kind === "state" ? <StatePanel machine={machine} /> : content.kind === "info" ? <InfoPane machine={machine} server={content.server} onContent={fromCard} onMedia={onMedia} onChat={onClose} /> : content.kind === "session" ? <SessionPane key={`${content.server}/${content.sessid}`} server={content.server} sessid={content.sessid} onContent={onContent} /> : content.kind === "recording" ? <RecordingPane key={`${content.server}/${content.id}`} server={content.server} id={content.id} onContent={onContent} /> : content.kind === "screens" ? <ScreensPane server={content.server} head={machine.head} /> : content.kind === "browser" ? (Platform.OS === "web" ? <BrowserSlot container={container} onSlot={onBrowserSlot} /> : <BrowserPane server={content.server} />) : content.kind === "screen" ? <ScreenPane key={`${content.server}/${content.address}`} server={content.server} address={content.address} /> : (
      <MediaSurface entries={content.entries} index={content.index} onIndex={index => onContent({ ...content, index })} onClose={onClose} tone="panel" label="Dismiss media" />
    )}
      <Pressable role="button" accessibilityLabel={toCard ? "Back to Berry" : "Back to chat"} onPress={back} hitSlop={8} style={({ pressed }) => [styles.float, styles.back, pressed && { opacity: 0.7 }]}>
        <Ionicons name="chevron-back" size={22} color={color.ink} />
      </Pressable>
      <View style={[styles.float, styles.live]} pointerEvents="box-none">{actions}<LiveMediaRow /></View>
    </View>
  )
  return (
  <View style={styles.pane}>
    <View id="berry-dock-tabs" style={styles.tabs}>
      {FROM_INFO.has(content.kind) && <Pressable role="button" accessibilityLabel="Back to Berry" onPress={() => onContent({ kind: "info", server })} hitSlop={7} style={styles.close}>
        <Ionicons name="chevron-back" size={16} color={color.inkSecondary} />
      </Pressable>}
      <View style={styles.tab}>
        <Ionicons name={content.kind === "state" ? "options-outline" : content.kind === "info" ? "information-circle-outline" : content.kind === "recording" ? "recording-outline" : "document-outline"} size={13} color={color.inkSecondary} />
        <Text numberOfLines={1} style={styles.tabText}>{label}</Text>
      </View>
      {actions}
      <Pressable role="button" accessibilityLabel="Close side dock" onPress={onClose} hitSlop={7} style={styles.close}>
        <Ionicons name={narrow ? "chevron-back" : "chevron-forward"} size={16} color={color.inkSecondary} />
      </Pressable>
    </View>
    {content.kind === "state" ? <StatePanel machine={machine} /> : content.kind === "info" ? <InfoPane machine={machine} server={content.server} onContent={onContent} onMedia={onMedia} onChat={onClose} /> : content.kind === "session" ? <SessionPane key={`${content.server}/${content.sessid}`} server={content.server} sessid={content.sessid} onContent={onContent} /> : content.kind === "recording" ? <RecordingPane key={`${content.server}/${content.id}`} server={content.server} id={content.id} onContent={onContent} /> : content.kind === "screens" ? <ScreensPane server={content.server} head={machine.head} /> : content.kind === "browser" ? (Platform.OS === "web" ? <BrowserSlot container={container} onSlot={onBrowserSlot} /> : <BrowserPane server={content.server} />) : content.kind === "screen" ? <ScreenPane key={`${content.server}/${content.address}`} server={content.server} address={content.address} /> : (
      <MediaSurface entries={content.entries} index={content.index} onIndex={index => onContent({ ...content, index })} onClose={onClose} tone="panel" label="Dismiss media" />
    )}
  </View>
  )
}

const styles = themedStyles(() => ({
  pane: { flex: 1, backgroundColor: color.panel },
  tabs: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 7, paddingTop: 6, borderBottomWidth: 1, borderBottomColor: color.border },
  tab: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 1, borderBottomWidth: 0, borderColor: color.border, backgroundColor: color.surface, paddingHorizontal: 10, paddingVertical: 5 },
  tabText: { flex: 1, color: color.ink, fontSize: 11, fontWeight: "600" },
  close: { padding: 6 },
  // The room is the floating control's own height and no more: a phone's screen is short, and the page begins at once.
  phone: { flex: 1, backgroundColor: color.ground, paddingTop: 40 },
  float: { position: "absolute", top: 2, zIndex: 2 },
  back: { left: 10, width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: color.fill, boxShadow: `0 1px 3px ${color.shadowSoft}` },
  live: { right: 12, flexDirection: "row", alignItems: "center", gap: 4 },
  slot: { flex: 1, minHeight: 0 },
}))
