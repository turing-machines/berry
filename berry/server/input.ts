import { isJsonObject, type Json } from "../utils/json.ts"
import { mediaType } from "../utils/media.ts"
import { fileName } from "../utils/file-name.ts"
import { decodeBase64 } from "../utils/base64.ts"
import type { InputContent } from "../processor/processor.ts"
import type { WireInputPart } from "./wire.ts"

export const inputContent = (value: Json): InputContent => {
  if (!Array.isArray(value) || value.length === 0) throw new Error("input content is not a nonempty array")
  return value.map((held): InputContent[number] => {
    if (!isJsonObject(held)) throw new Error("input part is not an object")
    const part = held as WireInputPart
    if (part.kind === "text" && typeof part.text === "string" && Object.keys(held).length === 2) return { kind: "text", text: part.text }
    if (part.kind === "data" && typeof part.data === "string" && typeof part.mediaType === "string" && (Object.keys(held).length === 3 || (Object.keys(held).length === 4 && typeof part.name === "string"))) {
      return { kind: "data", data: decodeBase64(part.data), mediaType: mediaType(part.mediaType), ...(part.name === undefined ? {} : { name: fileName(part.name) }) }
    }
    throw new Error("input part is invalid")
  })
}
