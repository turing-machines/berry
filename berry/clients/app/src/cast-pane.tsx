import { createElement, useEffect, useRef, useState } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"
import { parseJson } from "../../../utils/parse-json.cjs"
import { color } from "./theme.ts"

const CastFrame = ({ server, token }: Readonly<{ server: string; token: string }>) => {
  const container = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const [status, setStatus] = useState("Connecting…")
  useEffect(() => {
    const controller = new AbortController()
    const base = `${server}/cast/${token}`
    let pending = 0
    const post = (action: string, body: unknown): void => {
      if (pending >= 16) return
      pending += 1
      void fetch(`${base}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) }).then(async response => {
        if (!response.ok) throw new Error(`Cast ${action} failed: ${response.status}`)
        const answer = parseJson(await response.text()) as { accepted?: boolean }
        if (answer.accepted === false) setStatus("Input refused: the agent is operating")
      }).catch(error => { if (!controller.signal.aborted) setStatus(String(error)) }).finally(() => { pending -= 1 })
    }
    const wire = new WebSocket(`${base.replace(/^http/, "ws")}/view`)
    const element = container.current!
    const image = picture.current!
    let width = 0, height = 0
    const geometry = (): void => {
      width = Math.max(1, Math.min(4096, Math.floor(element.clientWidth)))
      height = Math.max(1, Math.min(4096, Math.floor(element.clientHeight)))
      post("geometry", { width, height })
    }
    const resize = new ResizeObserver(geometry)
    wire.onopen = () => { geometry(); resize.observe(element); setStatus("") }
    wire.onmessage = event => {
      const message = parseJson(String(event.data)) as { event: string; value: { seq: number; data: string; mediaType: string; width: number; height: number } }
      if (message.event === "end") { setStatus("Ended"); wire.close() }
      if (message.event !== "frame") return
      const frame = message.value
      if (frame.width !== width || frame.height !== height) return
      image.onload = () => requestAnimationFrame(() => { if (!controller.signal.aborted) post("ack", { seq: frame.seq }) })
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
      element.focus()
      const rect = element.getBoundingClientRect()
      const type = event.type === "pointerdown" ? "mousePressed" : event.type === "pointerup" ? "mouseReleased" : event.type === "wheel" ? "mouseWheel" : "mouseMoved"
      post("input", { kind: "mouse", type, x: event.clientX - rect.left, y: event.clientY - rect.top, button: ["left", "middle", "right"][event.button] ?? "none", buttons: event.buttons, modifiers: modifiers(event), ...(event instanceof WheelEvent ? { deltaX: event.deltaX, deltaY: event.deltaY } : {}) })
    }
    const key = (event: KeyboardEvent): void => {
      event.preventDefault()
      post("input", { kind: "key", type: event.type === "keydown" ? "keyDown" : "keyUp", key: event.key, code: event.code, text: event.key.length === 1 ? event.key : "", modifiers: modifiers(event) })
    }
    for (const name of ["pointerdown", "pointerup", "pointermove", "wheel"]) element.addEventListener(name, mouse as EventListener, { passive: false })
    element.addEventListener("keydown", key)
    element.addEventListener("keyup", key)
    return () => {
      controller.abort()
      resize.disconnect()
      wire.close()
      image.onload = null
      for (const name of ["pointerdown", "pointerup", "pointermove", "wheel"]) element.removeEventListener(name, mouse as EventListener)
      element.removeEventListener("keydown", key)
      element.removeEventListener("keyup", key)
    }
  }, [server, token])
  return <View style={styles.pane}>
    {status !== "" && <Text style={styles.status}>{status}</Text>}
    {createElement("div", { ref: container, tabIndex: 0, style: { flex: 1, minHeight: 0, overflow: "hidden", outline: 0 } }, createElement("img", { ref: picture, alt: "Application display", draggable: false, style: { display: "block" } }))}
  </View>
}

export const CastPane = (props: Readonly<{ server: string; token: string }>) => Platform.OS === "web" ? <CastFrame {...props} /> : <Text>Cast screens are available in Web and Desktop.</Text>
const styles = StyleSheet.create({ pane: { flex: 1, minHeight: 0, backgroundColor: color.surface }, status: { color: color.inkMuted, padding: 8 } })
