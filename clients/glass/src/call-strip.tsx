import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useRef, useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"

import type { StreamEntry } from "./panes"
import { attachStream, streamSupported, type StreamClientHandle, type StreamClientView } from "./stream-client"
import { color } from "../../packages/ui/theme"

/**
 * THE CALL — an APPLICATION assembly (docs/LIVE.md §4), built whole
 * from the mechanism: a live head with a stream door, presented as a
 * floating mini panel over the feed. Every call word lives HERE and
 * only here — the machine below knows heads, streams and transcripts;
 * this panel decides that an unattached stream "rings", that
 * attaching is "answering", that detaching is "hanging up". A
 * different shell could dress the same mechanism as a 24/7 listener
 * and never ring at all.
 *
 * `autoJoin`: the user dialed from this shell — their own ask needs
 * no ring; the panel attaches the moment the stream appears.
 */

const ringtone = (): (() => void) => {
  if (typeof AudioContext === "undefined") return () => undefined
  const ctx = new AudioContext()
  void ctx.resume().catch(() => {})
  let stopped = false
  const chime = (): void => {
    if (stopped || ctx.state !== "running") return
    const t0 = ctx.currentTime
    for (const [freq, at, dur] of [
      [659.25, 0, 0.5],
      [880, 0.4, 0.75],
    ] as const) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = "sine"
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0, t0 + at)
      gain.gain.linearRampToValueAtTime(0.16, t0 + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(t0 + at)
      osc.stop(t0 + at + dur + 0.05)
    }
  }
  chime()
  const timer = setInterval(chime, 2000)
  return () => {
    stopped = true
    clearInterval(timer)
    void ctx.close().catch(() => {})
  }
}

const clock = (since: number | null): string => {
  if (since === null) return "0:00"
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000))
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s < 10 ? "0" : ""}${s}`
}

export const CallPanel = ({
  streams,
  autoJoin,
  onHangUp,
}: {
  streams: readonly StreamEntry[]
  /** The user dialed from this shell — attach without ringing. */
  autoJoin: boolean
  /** The user hung up: the panel detached; the shell asks the machine
   * to end the line (the head's closure is the machine's act). */
  onHangUp: (head: string) => void
}) => {
  const stream = streams[0]
  const [view, setView] = useState<StreamClientView | null>(null)
  const held = useRef<StreamClientHandle | null>(null)
  const [, tick] = useState(0)

  const answer = useCallback(() => {
    if (stream === undefined) return
    if (held.current !== null && held.current.view().status !== "closed") return
    held.current = attachStream(stream.url, setView)
  }, [stream])
  const hangUp = useCallback(() => {
    held.current?.detach()
    held.current = null
    setView(null)
    if (stream !== undefined) onHangUp(stream.head)
  }, [stream, onHangUp])
  const mute = useCallback(() => held.current?.mute(), [])

  const joined = view !== null && view.status !== "closed"

  // The user's own dial answers itself the moment the line appears.
  useEffect(() => {
    if (autoJoin && stream !== undefined && !joined) answer()
  }, [autoJoin, stream, joined, answer])

  // The ring: an unattached stream nobody asked for from this shell.
  const ringing = stream !== undefined && !stream.connected && !joined && !autoJoin
  useEffect(() => {
    if (!ringing || !streamSupported()) return
    return ringtone()
  }, [ringing])

  // The live clock repaints once a second while the line carries.
  useEffect(() => {
    if (view?.status !== "live") return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [view?.status])

  // The line vanished under us (the head closed) — release the wire.
  useEffect(() => {
    if (stream !== undefined) return
    held.current?.detach()
    held.current = null
    setView(null)
  }, [stream])
  useEffect(() => () => held.current?.detach(), [])

  if (stream === undefined || !streamSupported()) return null
  const live = view?.status === "live"
  const mic = view?.mic === true

  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <View style={[styles.panel, ringing ? styles.panelRinging : undefined]}>
        <View style={[styles.badge, live ? styles.badgeLive : undefined]}>
          <Ionicons name="call" size={14} color={color.onAccent} />
        </View>
        <View style={styles.words}>
          <Text style={styles.label} numberOfLines={1}>
            {stream.label}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {live ? `${clock(view?.since ?? null)}${mic ? "" : " · mic unavailable"}` : joined ? "connecting…" : ringing ? "incoming call" : "call"}
          </Text>
        </View>
        <View style={styles.actions}>
          {live && mic && (
            <Pressable
              role="button"
              accessibilityLabel={view?.muted === true ? "unmute" : "mute"}
              onPress={mute}
              hitSlop={8}
              style={[styles.round, styles.plain]}
            >
              <Ionicons name={view?.muted === true ? "mic-off" : "mic"} size={15} color={view?.muted === true ? color.accent : color.inkSecondary} />
            </Pressable>
          )}
          {!joined && (
            <Pressable role="button" accessibilityLabel="answer" onPress={answer} hitSlop={8} style={[styles.round, styles.pick]}>
              <Ionicons name="call" size={15} color={color.onAccent} />
            </Pressable>
          )}
          {/* THE HANG-UP STANDS ALWAYS: joined, ringing or half-open,
              the red control ends the line — a hang-up gated on the
              joined state once left an unanswerable line no glass
              could put down. */}
          <Pressable role="button" accessibilityLabel="hang up" onPress={hangUp} hitSlop={8} style={[styles.round, styles.hang]}>
            <Ionicons name="call" size={15} color={color.onAccent} style={styles.hangIcon} />
          </Pressable>
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", top: 52, left: 0, right: 0, alignItems: "center", zIndex: 30 },
  panel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 260,
    maxWidth: 380,
    borderRadius: 14,
    backgroundColor: color.panel,
    borderWidth: 1,
    borderColor: color.border,
    shadowColor: color.shadow,
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  panelRinging: { borderColor: color.accent },
  badge: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: color.inkFaint },
  badgeLive: { backgroundColor: color.ok },
  words: { flexShrink: 1, minWidth: 0 },
  label: { fontSize: 13, fontWeight: "600", color: color.ink },
  meta: { fontSize: 12, color: color.inkSecondary },
  actions: { flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" },
  round: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  plain: { backgroundColor: "transparent" },
  pick: { backgroundColor: color.ok },
  hang: { backgroundColor: color.danger },
  hangIcon: { transform: [{ rotate: "135deg" }] },
})
