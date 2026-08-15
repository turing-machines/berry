import type { Bytes } from "../../core/codec.ts"
import { isJsonObject } from "../../core/json.ts"
import type { ProcessFrame } from "../../ports/computer.ts"
import { LineBridge } from "./line-bridge.ts"
import { utf8 } from "../../core/codec.ts"


/**
 * The file-framing bridge (§11.6/§11.7): one JSON line
 * `{"path", "mediaType"?, "text" | "base64"}` is one file unit naming
 * its own path and type — text carries UTF-8 content, base64 carries
 * bytes, the type defaults downstream to application/octet-stream and
 * is never sniffed. Any line that is not such an envelope stays an
 * ordinary line — the bridge is total and shares the one byte splitter
 * with newline framing (a second splitter died unwritten).
 */
export class FileBridge extends LineBridge {
  protected override lineFrame(stream: "stdout" | "stderr", bytes: Bytes): ProcessFrame {
    const frame = super.lineFrame(stream, bytes)
    if (frame.part.kind !== "text") return frame
    const envelope = readEnvelope(frame.part.text)
    if (envelope === undefined) return frame
    return { stream, part: envelope }
  }
}

const readEnvelope = (text: string): Extract<ProcessFrame["part"], { kind: "file" }> | undefined => {
  const trimmed = text.trim()
  if (!trimmed.startsWith("{")) return undefined
  let value: unknown
  try {
    value = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (!isJsonObject(value)) return undefined
  const path = value["path"]
  if (typeof path !== "string" || path.length === 0) return undefined
  const keys = Object.keys(value).sort().join(",")
  const mediaType = typeof value["mediaType"] === "string" ? value["mediaType"] : "application/octet-stream"
  if ((keys === "path,text" || keys === "mediaType,path,text") && typeof value["text"] === "string") {
    return { kind: "file", path, mediaType, bytes: utf8.encode(value["text"]) }
  }
  if ((keys === "base64,path" || keys === "base64,mediaType,path") && typeof value["base64"] === "string") {
    try {
      return { kind: "file", path, mediaType, bytes: Uint8Array.from(Buffer.from(value["base64"], "base64")) }
    } catch {
      return undefined // not a lawful envelope — the line stays a line
    }
  }
  return undefined
}
