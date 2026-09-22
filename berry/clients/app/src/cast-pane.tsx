import { createElement, useEffect, useRef, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { parseJson } from "../../../utils/parse-json.cjs"
import { color, themedStyles } from "./theme"
import { framePoint } from "./cast-geometry.ts"

const CastFrame = ({ server, token }: Readonly<{ server: string; token: string }>) => {
  const container = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const [status, setStatus] = useState("Connecting…")
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const base = `${server}/cast/${token}`
    const wire = new WebSocket(`${base.replace(/^http/, "ws")}/view`)
    const post = (action: string, body: unknown): void => {
      if (wire.readyState !== WebSocket.OPEN) return
      if (wire.bufferedAmount > 65_536) { setStatus("Display connection is too slow; reconnect"); wire.close(); return }
      wire.send(JSON.stringify({ action, value: body }))
    }
    const element = container.current!
    const image = picture.current!
    let width = 0, height = 0
    let frameSize = { width: 0, height: 0 }
    const geometry = (): void => {
      const nextWidth = Math.max(1, Math.min(4096, Math.floor(element.clientWidth)))
      const nextHeight = Math.max(1, Math.min(4096, Math.floor(element.clientHeight)))
      if (nextWidth === width && nextHeight === height) return
      width = nextWidth
      height = nextHeight
      post("geometry", { width, height })
    }
    const resize = new ResizeObserver(geometry)
    wire.onopen = () => { geometry(); resize.observe(element); setStatus("") }
    wire.onmessage = event => {
      const message = parseJson(String(event.data)) as { event: string; value: { seq: number; data: string; mediaType: string; width: number; height: number } }
      if (message.event === "refused") setStatus("Input refused: the agent is operating")
      if (message.event === "end") { setStatus("Ended"); wire.close() }
      if (message.event !== "frame") return
      const frame = message.value
      frameSize = frame
      // The picture is shown only once a frame stands in it: an image element with a name and no source is drawn by
      // the browser as its broken-image sign, which is what a cast whose browser never started showed (2026-09-22).
      image.onload = () => { image.style.display = "block"; requestAnimationFrame(() => { if (!controller.signal.aborted) post("ack", { seq: frame.seq }) }) }
      image.src = `data:${frame.mediaType};base64,${frame.data}`
    }
    wire.onerror = () => setStatus("Cast connection failed")
    wire.onclose = () => { if (!controller.signal.aborted) setStatus("Disconnected") }
    const modifiers = (event: MouseEvent | KeyboardEvent): number => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0)
    let moved = 0
    const mouse = (event: MouseEvent): void => {
      if (event.type === "pointermove") {
        const now = performance.now()
        if (now - moved < 33) return
        moved = now
      }
      if (event.type !== "pointermove") event.preventDefault()
      if (event.type === "pointerdown") element.focus()
      const rect = element.getBoundingClientRect()
      const point = framePoint({ width: rect.width, height: rect.height }, frameSize, event.clientX - rect.left, event.clientY - rect.top)
      if (!point) return
      const type = event.type === "pointerdown" ? "mousePressed" : event.type === "pointerup" ? "mouseReleased" : event.type === "wheel" ? "mouseWheel" : "mouseMoved"
      post("input", { kind: "mouse", type, x: point.x, y: point.y, button: ["left", "middle", "right"][event.button] ?? "none", buttons: event.buttons, modifiers: modifiers(event), ...(event instanceof WheelEvent ? { deltaX: event.deltaX / point.scale, deltaY: event.deltaY / point.scale } : {}) })
    }
    const key = (event: KeyboardEvent): void => {
      if (event.isComposing || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v")) return
      event.preventDefault()
      post("input", { kind: "key", type: event.type === "keydown" ? "keyDown" : "keyUp", key: event.key, code: event.code, text: event.key.length === 1 ? event.key : "", modifiers: modifiers(event), windowsVirtualKeyCode: event.keyCode })
    }
    const paste = (event: ClipboardEvent): void => {
      event.preventDefault()
      const text = event.clipboardData?.getData("text/plain")
      if (text && text.length <= 4096) post("input", { kind: "key", type: "insertText", text })
    }
    const compose = (event: CompositionEvent): void => { if (event.data.length <= 4096) post("input", { kind: "key", type: "insertText", text: event.data }) }
    for (const name of ["pointerdown", "pointerup", "pointermove", "wheel"]) element.addEventListener(name, mouse as EventListener, { passive: false })
    element.addEventListener("keydown", key)
    element.addEventListener("keyup", key)
    element.addEventListener("paste", paste)
    element.addEventListener("compositionend", compose)
    return () => {
      controller.abort()
      resize.disconnect()
      wire.close()
      image.onload = null
      for (const name of ["pointerdown", "pointerup", "pointermove", "wheel"]) element.removeEventListener(name, mouse as EventListener)
      element.removeEventListener("keydown", key)
      element.removeEventListener("keyup", key)
      element.removeEventListener("paste", paste)
      element.removeEventListener("compositionend", compose)
    }
  }, [server, token, revision])
  return <View style={styles.pane}>
    {status !== "" && <Text style={styles.status}>{status}</Text>}
    {["Disconnected", "Cast connection failed"].includes(status) && <Pressable onPress={() => { setStatus("Connecting…"); setRevision(value => value + 1) }}><Text style={styles.status}>Reconnect display</Text></Pressable>}
    {createElement("div", { ref: container, tabIndex: 0, style: { flex: 1, minWidth: 0, minHeight: 0, position: "relative", overflow: "hidden", outline: 0 } }, createElement("img", { ref: picture, alt: "Application display", draggable: false, style: { display: "none", position: "absolute", left: 0, top: 0, width: "100%", height: "100%", objectFit: "contain" } }))}
  </View>
}

export const CastPane = (props: Readonly<{ server: string; token: string }>) => Platform.OS === "web" ? <CastFrame {...props} /> : <Text>Cast screens are available in Web and Desktop.</Text>
const styles = themedStyles(() => ({ pane: { flex: 1, minHeight: 0, backgroundColor: color.surface }, status: { color: color.inkMuted, padding: 8 } }))
