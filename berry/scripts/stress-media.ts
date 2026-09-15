import assert from "node:assert/strict"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import WebSocket from "ws"
import OpusScript from "opusscript"
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket } from "werift"
import { parseJson } from "../utils/parse-json.cjs"

// A valid one-page uncompressed PDF with bounded padding in a comment.
export function stressPdf(): Buffer {
  const stream = `BT /F1 12 Tf 50 700 Td (Berry stress document) Tj ET\n%${"padding".repeat(18000)}\n`
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${stream.length} >>\nstream\n${stream}endstream`]
  let text = "%PDF-1.4\n"
  const offsets = [0]
  for (const [index, object] of objects.entries()) { offsets.push(text.length); text += `${index + 1} 0 obj\n${object}\nendobj\n` }
  const xref = text.length
  text += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(text)
}

// Workload clients, not an alternate machine/media implementation.
export class StressCall {
  readonly #wire: WebSocket
  readonly #client = new RTCPeerConnection({ iceServers: [], codecs: {
    audio: [new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 109 })], video: [],
  } })
  readonly #encoder = new OpusScript(48000, 1, OpusScript.Application.VOIP)
  readonly #decoder = new OpusScript(48000, 1, OpusScript.Application.VOIP)
  readonly #signal: AbortSignal
  #timer: ReturnType<typeof setInterval> | undefined
  #ready = false
  #error: Error | undefined
  #closing = false
  #received = 0
  #voiced = 0
  #lastPacket = 0
  readonly gaps: number[] = []

  constructor(url: string, id: string, signal: AbortSignal) {
    this.#signal = signal
    this.#wire = new WebSocket(url.replace("http", "ws") + "/call", { headers: { authorization: `Bearer ${id}` } })
    this.#wire.on("error", error => { this.#error = error })
    this.#wire.on("close", () => { if (!this.#closing) this.#error ??= new Error("call closed during workload") })
    this.#wire.on("message", bytes => {
      const message = parseJson(bytes.toString()) as { type?: string; signal?: { type?: string } & Record<string, unknown>; code?: unknown }
      if (message.type === "signal" && message.signal?.type === "answer") {
        void this.#client.setRemoteDescription(message.signal as unknown as { type: "answer"; sdp: string }).catch(error => { this.#error = error })
      }
      if (message.type === "ready") this.#ready = true
      if (message.type === "ended" && !this.#closing) this.#error = new Error(`call ended: ${message.code}`)
    })
    this.#client.onTrack.subscribe(track => track.onReceiveRtp.subscribe(packet => {
      try {
        const pcm = this.#decoder.decode(packet.payload)
        assert.equal(pcm.byteLength, 1920)
        if (pcm.some(byte => byte !== 0)) this.#voiced++
      }
      catch (error) { this.#error = error as Error }
      const now = performance.now()
      if (this.#lastPacket) this.gaps.push(now - this.#lastPacket)
      this.#lastPacket = now; this.#received++
    }))
  }

  async start(): Promise<void> {
    await once(this.#wire, "open", { signal: this.#signal })
    this.#wire.send(JSON.stringify({ type: "start", model: "voice" }))
    const microphone = new MediaStreamTrack({ kind: "audio" })
    const sender = this.#client.addTrack(microphone)
    await this.#client.setLocalDescription(await this.#client.createOffer())
    this.#wire.send(JSON.stringify({ type: "signal", signal: { type: "offer", sdp: this.#client.localDescription!.sdp } }))
    const until = performance.now() + 15000
    while (!this.#ready) {
      this.check(false)
      if (performance.now() > until) throw new Error("stress call setup timed out")
      await delay(20, undefined, { signal: this.#signal })
    }
    const pcm = Buffer.alloc(1920)
    for (let n = 0; n < 960; n++) pcm.writeInt16LE(Math.round(Math.sin(n * Math.PI / 48) * 10000), n * 2)
    const payload = this.#encoder.encode(pcm, 960)
    let sequence = 0
    this.#timer = setInterval(() => {
      if (this.#error) return
      try {
        microphone.writeRtp(new RtpPacket(new RtpHeader({ payloadType: 109, sequenceNumber: sequence & 65535, timestamp: (sequence * 960) >>> 0, ssrc: sender.ssrc }), payload))
        sequence++
      } catch (error) { this.#error = error as Error }
    }, 20)
    const receivedBy = performance.now() + 5000
    while (!this.#voiced) {
      this.check(false)
      if (performance.now() > receivedBy) throw new Error("stress call returned no audio")
      await delay(20, undefined, { signal: this.#signal })
    }
  }

  check(requireAudio = true): void {
    this.#signal.throwIfAborted()
    if (this.#error) throw this.#error
    if (requireAudio && (!this.#voiced || !this.#received || performance.now() - this.#lastPacket > 3000)) throw new Error("stress call audio stopped")
  }

  async close(): Promise<void> {
    this.#closing = true
    clearInterval(this.#timer)
    if (this.#wire.readyState === WebSocket.OPEN) {
      const closed = once(this.#wire, "close", { signal: AbortSignal.timeout(5000) }).catch(() => undefined)
      this.#wire.send(JSON.stringify({ type: "hangup" }))
      await closed
    }
    this.#wire.terminate()
    await this.#client.close()
    this.#encoder.delete(); this.#decoder.delete()
  }
}

export class StressBrowser {
  readonly #url: string
  readonly #id: string
  readonly #signal: AbortSignal
  readonly #site: string
  #wire: WebSocket | undefined
  #frames = 0
  #error: Error | undefined
  constructor(url: string, id: string, signal: AbortSignal, site: string) { this.#url = url; this.#id = id; this.#signal = signal; this.#site = site }
  async #request(path: string, body: unknown) {
    const response = await fetch(this.#url + path, { method: "POST", headers: { authorization: `Bearer ${this.#id}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: this.#signal })
    const value = parseJson(await response.text())
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(value)}`)
    return value
  }
  async start(): Promise<void> {
    const sessions = await this.#request("/browser/open", { id: "stress-browser", url: this.#site }) as { id: string; view?: string }[]
    const session = sessions.find((item: { id: string }) => item.id === "stress-browser")
    assert.ok(session?.view)
    const wire = this.#wire = new WebSocket(`${this.#url.replace("http", "ws")}/cast/${session.view}/view`, { headers: { authorization: `Bearer ${this.#id}` } })
    wire.on("error", error => { this.#error = error })
    wire.on("message", bytes => { if ((parseJson(bytes.toString()) as { event?: string }).event === "frame") this.#frames++ })
    await once(wire, "open", { signal: this.#signal })
    const deadline = performance.now() + 20000
    while (!this.#frames) {
      if (this.#error) throw this.#error
      if (performance.now() > deadline) throw new Error("stress browser returned no frames")
      await delay(20, undefined, { signal: this.#signal })
    }
  }
  check(): void {
    if (this.#error) throw this.#error
    assert.ok(this.#wire?.readyState === WebSocket.OPEN && this.#frames > 0)
    this.#wire.send(JSON.stringify({ action: "input", value: { kind: "mouse", type: "mouseMoved", x: 50, y: 20, buttons: 0 } }))
  }
  async close(): Promise<void> { this.#wire?.terminate(); await this.#request("/browser/close", { id: "stress-browser" }) }
}
