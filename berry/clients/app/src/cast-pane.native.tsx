import { useEffect, useMemo, useRef, useState } from "react"
import { Image, PanResponder, Pressable, Text, TextInput, View } from "react-native"
import { parseJson } from "../../../utils/parse-json.cjs"
import { clientEnvironment } from "./client-environment.native.ts"
import { color, themedStyles } from "./theme"
import { framePoint } from "./cast-geometry.ts"
import { useActive } from "./use-active.ts"

type Frame = { seq: number; width: number; height: number; data: string; mediaType: string }

/** Native touch input and pixels use the same Cast protocol as the web viewer. */
export function CastPane({ server, token }: { server: string; token: string }) {
  const active = useActive()
  const wire = useRef<WebSocket | undefined>(undefined)
  const size = useRef({ width: 0, height: 0 })
  const frameSize = useRef({ width: 0, height: 0 })
  const [frame, setFrame] = useState<Frame>()
  const [status, setStatus] = useState("Connecting…")
  const [revision, setRevision] = useState(0)
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState("")
  const post = (action: string, value: unknown) => {
    const socket = wire.current
    if (socket?.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > 65_536) { setStatus("Display connection is too slow. Reconnect to continue."); socket.close(); return }
    socket.send(JSON.stringify({ action, value }))
  }
  useEffect(() => {
    if (!active) return
    let alive = true, socket: WebSocket | undefined
    setStatus("Connecting…"); setFrame(undefined)
    void clientEnvironment.socket(`${server.replace(/^http/, "ws")}/cast/${token}/view`).then(connection => {
      socket = connection
      if (!alive) { connection.close(); return }
      wire.current = connection
      connection.onopen = () => { if (size.current.width && size.current.height) post("geometry", size.current); setStatus("") }
      connection.onmessage = event => {
        if (!alive) return
        try {
          const message = parseJson(String(event.data)) as { event: string; value: Frame }
          if (message.event === "frame") {
            const next = message.value
            frameSize.current = next
            setFrame(next)
          } else if (message.event === "refused") setStatus("The agent is operating this page. Try again shortly.")
          else if (message.event === "end") { setStatus("Browser ended"); connection.close() }
        } catch { setStatus("Invalid display response"); connection.close() }
      }
      connection.onerror = () => { if (alive) setStatus("Display connection failed") }
      connection.onclose = () => { if (alive) setStatus("Display disconnected") }
    }).catch(() => { if (alive) setStatus("Display connection failed") })
    return () => { alive = false; wire.current = undefined; socket?.close() }
  }, [server, token, revision, active])
  const gestures = useMemo(() => {
    let point: ReturnType<typeof framePoint>, previous = 0
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: event => { point = framePoint(size.current, frameSize.current, event.nativeEvent.locationX, event.nativeEvent.locationY); previous = 0 },
      onPanResponderMove: (_event, state) => {
        if (!point || Math.abs(state.dy) < 6) return
        const deltaY = (previous - state.dy) / point.scale
        previous = state.dy
        post("input", { kind: "mouse", type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY })
      },
      onPanResponderRelease: (_event, state) => {
        if (!point || Math.abs(state.dx) + Math.abs(state.dy) > 6) return
        for (const type of ["mousePressed", "mouseReleased"]) post("input", { kind: "mouse", type, x: point.x, y: point.y, button: "left", buttons: type === "mousePressed" ? 1 : 0 })
      },
    })
  }, [])
  const enter = () => {
    if (text) post("input", { kind: "key", type: "insertText", text: text.slice(0, 4096) })
    for (const type of ["keyDown", "keyUp"]) post("input", { kind: "key", type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 0 })
    setText("")
  }
  return <View style={styles.pane}>
    {status !== "" && <View style={styles.toolbar}><Text style={styles.note}>{status}</Text><Pressable onPress={() => setRevision(held => held + 1)}><Text style={styles.action}>Reconnect</Text></Pressable></View>}
    <View style={styles.viewport} {...gestures.panHandlers} onLayout={event => {
      const width = Math.max(1, Math.min(4096, Math.floor(event.nativeEvent.layout.width)))
      const height = Math.max(1, Math.min(4096, Math.floor(event.nativeEvent.layout.height)))
      if (width === size.current.width && height === size.current.height) return
      size.current = { width, height }
      post("geometry", size.current)
    }}>
      {frame && <Image source={{ uri: `data:${frame.mediaType};base64,${frame.data}` }} style={styles.image} resizeMode="contain" onLoad={() => post("ack", { seq: frame.seq })} accessibilityLabel="Browser page" />}
    </View>
    <View style={styles.toolbar}>
      <Pressable onPress={() => setTyping(held => !held)}><Text style={styles.action}>{typing ? "Hide keyboard" : "Type into page"}</Text></Pressable>
      <Text style={styles.note}>Tap to click · Swipe to scroll</Text>
    </View>
    {typing && <View style={styles.toolbar}>
      <TextInput accessibilityLabel="Browser text" placeholder="Text for the focused field" placeholderTextColor={color.inkMuted} style={styles.input} value={text} onChangeText={setText} maxLength={4096} onSubmitEditing={enter} returnKeyType="go" autoCapitalize="none" />
      <Pressable onPress={enter}><Text style={styles.action}>Enter</Text></Pressable>
    </View>}
  </View>
}

const styles = themedStyles(() => ({
  pane: { flex: 1, minHeight: 0, backgroundColor: color.surface },
  viewport: { flex: 1, minHeight: 0, position: "relative" },
  image: { position: "absolute", inset: 0, width: "100%", height: "100%" },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 12, padding: 10, borderTopWidth: 1, borderColor: color.border },
  action: { color: color.accent },
  note: { flex: 1, color: color.inkMuted, fontSize: 12 },
  input: { flex: 1, color: color.ink, padding: 8, borderWidth: 1, borderColor: color.border, borderRadius: 8 },
}))
