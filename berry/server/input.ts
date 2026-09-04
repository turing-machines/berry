import { isJsonObject, type Json } from "../processor/json.ts"
import { mediaType } from "../processor/media.ts"
import type { InputContent } from "../processor/processor.ts"
import type { WireInputPart } from "./wire.ts"

export const inputContent = (value: Json): InputContent => {
  if (!Array.isArray(value) || value.length === 0) throw new Error("input content is not a nonempty array")
  return value.map((held): InputContent[number] => {
    if (!isJsonObject(held)) throw new Error("input part is not an object")
    const part = held as WireInputPart
    if (part.kind === "text" && typeof part.text === "string" && Object.keys(held).length === 2) return { kind: "text", text: part.text }
    if (part.kind === "data" && typeof part.data === "string" && typeof part.mediaType === "string" && Object.keys(held).length === 3) {
      const decoded = Buffer.from(part.data, "base64")
      if (decoded.toString("base64") !== part.data) throw new Error("input data is not canonical base64")
      return { kind: "data", data: new Uint8Array(decoded), mediaType: mediaType(part.mediaType) }
    }
    throw new Error("input part is invalid")
  })
}
